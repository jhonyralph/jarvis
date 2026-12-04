"""Small synchronous Realtime API client used after the local wake trigger.

The listener deliberately opens this connection only after the local Portuguese
detector has accepted the bare word ``Jarvis``.  The module has no microphone
or speaker side effects; it receives one PCM16 turn and returns the model audio
so the caller can keep device selection and interruption policy local.
"""
from __future__ import annotations

import base64
import json
import os
import time
from dataclasses import dataclass
from typing import Any, Callable

import numpy as np


MODEL = os.environ.get("JARVIS_REALTIME_MODEL", "gpt-realtime-2.1")
VOICE = os.environ.get("JARVIS_REALTIME_VOICE", "marin")
INPUT_RATE = 24_000
MAX_EVENT_AUDIO_BYTES = 9_600
DEFAULT_TIMEOUT = max(15.0, float(os.environ.get("JARVIS_REALTIME_TIMEOUT", "75")))

INSTRUCTIONS = (
    "Você é o Jarvis. Converse em português do Brasil, seja direto e útil. "
    "Para qualquer pedido, pergunta, consulta ou ação do usuário, use a ferramenta "
    "jarvis_request e aguarde o resultado. Não invente que uma tarefa foi executada; "
    "o resultado da ferramenta é a fonte de verdade."
)

TOOL = {
    "type": "function",
    "name": "jarvis_request",
    "description": "Encaminha o pedido do usuário ao coordenador de tarefas do Jarvis.",
    "parameters": {
        "type": "object",
        "properties": {"text": {"type": "string", "description": "Pedido completo do usuário."}},
        "required": ["text"],
    },
}


class RealtimeError(RuntimeError):
    """A transport or model error that can safely trigger the local fallback."""


@dataclass(frozen=True)
class RealtimeResult:
    audio: np.ndarray
    text: str
    input_text: str = ""


def api_key() -> str:
    return (os.environ.get("OPENAI_API_KEY") or os.environ.get("JARVIS_OPENAI_API_KEY") or "").strip()


def configured() -> bool:
    return bool(api_key()) and os.environ.get("JARVIS_REALTIME", "1").strip().lower() not in {"0", "false", "off", "no"}


def resample_pcm16(pcm: np.ndarray, source_rate: int, target_rate: int = INPUT_RATE) -> np.ndarray:
    """Convert mono PCM16 without adding a scipy dependency to the voice core."""
    source = np.asarray(pcm, dtype=np.int16).reshape(-1)
    if source_rate == target_rate or source.size < 2:
        return source.copy()
    count = max(1, int(round(source.size * target_rate / source_rate)))
    positions = np.linspace(0.0, 1.0, source.size, dtype=np.float64)
    target_positions = np.linspace(0.0, 1.0, count, dtype=np.float64)
    converted = np.interp(target_positions, positions, source.astype(np.float64))
    return np.clip(np.rint(converted), -32768, 32767).astype(np.int16)


def _json_send(ws: Any, event: dict[str, Any]) -> None:
    try:
        ws.send(json.dumps(event, ensure_ascii=False, separators=(",", ":")))
    except Exception as error:  # noqa: BLE001 - normalize transport errors at the boundary
        raise RealtimeError(f"falha ao enviar evento Realtime: {error}") from error


def _connect(ws_factory: Callable[..., Any] | None = None, timeout: float = DEFAULT_TIMEOUT) -> Any:
    factory = ws_factory
    if factory is None:
        try:
            import websocket
        except ImportError as error:  # pragma: no cover - requirements install check
            raise RealtimeError("websocket-client não está instalado") from error
        factory = websocket.create_connection
    headers = [
        f"Authorization: Bearer {api_key()}",
        "OpenAI-Safety-Identifier: jarvis-local-listener",
    ]
    try:
        return factory(
            f"wss://api.openai.com/v1/realtime?model={MODEL}",
            header=headers,
            timeout=min(10.0, timeout),
        )
    except Exception as error:  # noqa: BLE001
        raise RealtimeError(f"não consegui abrir a sessão Realtime: {error}") from error


def _recv(ws: Any, deadline: float) -> dict[str, Any] | None:
    """Receive one JSON event, tolerating short socket timeouts while waiting."""
    while time.monotonic() < deadline:
        try:
            raw = ws.recv()
        except Exception as error:  # websocket-client exposes timeout classes dynamically
            name = type(error).__name__.lower()
            if "timeout" in name or "timedout" in name:
                continue
            raise RealtimeError(f"falha ao receber evento Realtime: {error}") from error
        if raw in (None, ""):
            raise RealtimeError("a sessão Realtime foi encerrada antes da resposta")
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", errors="replace")
        try:
            event = json.loads(raw)
        except (TypeError, ValueError) as error:
            raise RealtimeError("o Realtime retornou um evento inválido") from error
        if isinstance(event, dict):
            return event
    raise RealtimeError("tempo esgotado aguardando a sessão Realtime")


def _error_message(event: dict[str, Any]) -> str:
    error = event.get("error")
    if isinstance(error, dict):
        return str(error.get("message") or error.get("code") or "erro Realtime")
    return str(error or "erro Realtime")


def _tool_text(arguments: str) -> str:
    try:
        data = json.loads(arguments or "{}")
    except (TypeError, ValueError):
        return ""
    if not isinstance(data, dict):
        return ""
    text = data.get("text")
    return str(text).strip()[:20_000] if isinstance(text, str) else ""


def _tool_result(value: Any) -> str:
    if isinstance(value, str):
        return json.dumps({"text": value}, ensure_ascii=False, separators=(",", ":"))
    if isinstance(value, dict):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return json.dumps({"text": str(value)}, ensure_ascii=False, separators=(",", ":"))


def complete_turn(
    pcm: np.ndarray,
    *,
    source_rate: int = 16_000,
    tool_handler: Callable[[str], Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    ws_factory: Callable[..., Any] | None = None,
) -> RealtimeResult:
    """Send one already-captured turn and collect the final speech response.

    The session uses manual turn boundaries: the listener decides when the user
    stopped, commits the buffer, and requests one response.  If the model calls
    ``jarvis_request``, the callback is executed locally and its result is fed
    back before the final spoken answer is collected.
    """
    if not configured():
        raise RealtimeError("OPENAI_API_KEY não está configurada para o Realtime")
    audio = resample_pcm16(pcm, source_rate)
    if audio.size == 0:
        raise RealtimeError("não há áudio para enviar ao Realtime")

    ws = _connect(ws_factory=ws_factory, timeout=timeout)
    deadline = time.monotonic() + timeout
    audio_out = bytearray()
    output_text: list[str] = []
    input_text: list[str] = []
    tool_rounds = 0
    try:
        # The GA interface sends session.created first. Configure only after it,
        # then wait for session.updated before appending audio.
        while True:
            event = _recv(ws, deadline)
            if event is None:
                continue
            kind = event.get("type")
            if kind == "error":
                raise RealtimeError(_error_message(event))
            if kind == "session.created":
                _json_send(
                    ws,
                    {
                        "type": "session.update",
                        "session": {
                            "type": "realtime",
                            "instructions": INSTRUCTIONS,
                            "output_modalities": ["audio"],
                            "audio": {
                                "input": {
                                    "format": {"type": "audio/pcm", "rate": INPUT_RATE},
                                    "turn_detection": None,
                                },
                                "output": {
                                    "format": {"type": "audio/pcm", "rate": INPUT_RATE},
                                    "voice": VOICE,
                                },
                            },
                            "tools": [TOOL],
                            "tool_choice": "auto",
                        },
                    },
                )
            elif kind == "session.updated":
                break

        raw_audio = audio.tobytes()
        for start in range(0, len(raw_audio), MAX_EVENT_AUDIO_BYTES):
            chunk = raw_audio[start : start + MAX_EVENT_AUDIO_BYTES]
            _json_send(
                ws,
                {"type": "input_audio_buffer.append", "audio": base64.b64encode(chunk).decode("ascii")},
            )
        _json_send(ws, {"type": "input_audio_buffer.commit"})
        _json_send(ws, {"type": "response.create", "response": {"output_modalities": ["audio"]}})

        while True:
            event = _recv(ws, deadline)
            if event is None:
                continue
            kind = event.get("type")
            if kind == "error":
                raise RealtimeError(_error_message(event))
            if kind == "response.output_audio.delta" and isinstance(event.get("delta"), str):
                audio_out.extend(base64.b64decode(event["delta"]))
            elif kind == "response.output_audio_transcript.delta":
                output_text.append(str(event.get("delta") or ""))
            elif kind == "response.output_text.delta":
                output_text.append(str(event.get("delta") or ""))
            elif kind == "conversation.item.input_audio_transcription.delta":
                input_text.append(str(event.get("delta") or ""))
            elif kind == "response.done":
                response = event.get("response") if isinstance(event.get("response"), dict) else {}
                outputs = response.get("output") if isinstance(response.get("output"), list) else []
                calls = [item for item in outputs if isinstance(item, dict) and item.get("type") == "function_call"]
                if calls:
                    if tool_handler is None:
                        raise RealtimeError("o Realtime pediu uma ferramenta, mas o Hub não está conectado")
                    if tool_rounds >= 4:
                        raise RealtimeError("a conversa Realtime excedeu o limite de chamadas de ferramenta")
                    tool_rounds += 1
                    for call in calls:
                        call_id = str(call.get("call_id") or "")
                        name = str(call.get("name") or "")
                        text = _tool_text(str(call.get("arguments") or "")) if name == "jarvis_request" else ""
                        if not call_id or not text:
                            result = {"text": "Não consegui entender o pedido de voz.", "error": True}
                        else:
                            try:
                                result = tool_handler(text)
                            except Exception as error:  # noqa: BLE001 - return failure to the model
                                result = {"text": f"Falha ao executar no Jarvis: {error}", "error": True}
                        _json_send(
                            ws,
                            {
                                "type": "conversation.item.create",
                                "item": {
                                    "type": "function_call_output",
                                    "call_id": call_id,
                                    "output": _tool_result(result),
                                },
                            },
                        )
                    _json_send(ws, {"type": "response.create", "response": {"output_modalities": ["audio"]}})
                    continue
                break
            elif kind == "response.cancelled":
                break

        if not audio_out and not "".join(output_text).strip():
            raise RealtimeError("o Realtime encerrou sem áudio ou texto")
        return RealtimeResult(
            audio=np.frombuffer(bytes(audio_out), dtype=np.int16).copy(),
            text="".join(output_text).strip(),
            input_text="".join(input_text).strip(),
        )
    finally:
        try:
            ws.close()
        except Exception:
            pass
