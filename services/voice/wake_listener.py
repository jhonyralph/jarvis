"""
Machine-side wake word for Jarvis — 100% local, native, zero phone battery.

Listens on the machine mic for the bare Portuguese trigger "Jarvis", using local VAD plus Hub STT
to validate it. After the trigger, the following utterance opens a GPT Realtime turn; the Realtime
tool bridge routes tasks through the Hub and the returned audio is played on the machine speakers.
The older Hub voice delivery remains an outage fallback. Detection is suppressed while speaking.

Run:  python wake_listener.py         (Hub must be running on ws://127.0.0.1:4577)
Env:  JARVIS_HUB_WS, JARVIS_VOICE_TOKEN (dedicated remote-listener token),
      JARVIS_WAKE_SESSION(=voice), OPENAI_API_KEY/JARVIS_OPENAI_API_KEY,
      JARVIS_REALTIME(=1), JARVIS_REALTIME_MODEL, JARVIS_REALTIME_VOICE,
      JARVIS_REALTIME_TIMEOUT, JARVIS_REALTIME_TOOL_TIMEOUT, JARVIS_WAKE_LANG(=pt),
      JARVIS_WAKE_VAD(=0.5), JARVIS_WAKE_CUSTOM_VERIFY_TIMEOUT(=4),
      JARVIS_WAKE_DEVICE (trecho do nome ou indice do microfone; vazio = padrao do Windows),
      JARVIS_WAKE_SILENT_SECS(=10), JARVIS_WAKE_VAD(=0.5), JARVIS_WAKE_VERIFY(=1|shadow|0),
      JARVIS_WAKE_VERIFY_TIMEOUT(=1.5), JARVIS_WAKE_KEEP_CLIPS_DAYS(=14),
      JARVIS_PC_COMMANDS(=1; 0 desliga volume/midia/travar/abrir programa por voz).
      O launcher (scripts/start-wake.ps1) le ~/.jarvis/hub.env.
"""
from __future__ import annotations

import base64
import io
import json
import os
import queue
import re
import sys
import tempfile
import threading
import time
import traceback
import unicodedata
import wave
import socket
from collections import deque

# OpenBLAS (numpy/scipy) reserva um buffer POR NUCLEO ao ser importado: ~750 MB de memoria
# comprometida por copia numa CPU de 28 threads, sem uso nenhum - o trabalho pesado aqui roda no
# ONNX/CTranslate2, com threads proprias. Memoria comprometida e o que esgota e derruba a maquina
# (CAP-01). Medido em 2026-10-28: 1638 -> 158 MB (e a validacao local de Jarvis de 2,4 para 1,0 ms por quadro). Tem de vir ANTES de importar numpy.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
import sounddevice as sd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from delivery import DeliveryJournal, clean_processing_audio  # noqa: E402
import desktop_reader  # noqa: E402
import pc_commands  # noqa: E402

HUB_WS = os.environ.get("JARVIS_HUB_WS", "ws://127.0.0.1:4577")
VOICE_DEVICE_ID = os.environ.get("JARVIS_VOICE_DEVICE_ID", "").strip() or f"desktop:{socket.gethostname()}"
VOICE_DEVICE_LABEL = os.environ.get("JARVIS_VOICE_DEVICE_LABEL", "").strip() or socket.gethostname()
VOICE_AUTH_TOKEN = os.environ.get("JARVIS_VOICE_TOKEN", "").strip()

# O listener de computador usa VAD + STT para comparar a frase configurada. O modelo id continua
# existindo como chave de compatibilidade para clientes antigos; no modo custom_stt a frase é o dado
# efetivamente usado pelo detector.
_WAKE_MODEL_CATALOG = {"jarvis": "Jarvis"}
_WAKE_MODEL_ALIASES = {"jarvis": "jarvis", "hey_jarvis": "jarvis"}
_WAKE_MODE_CATALOG = {"custom_stt"}


def _valid_wake_model(value: object, fallback: str = "") -> str:
    key = str(value or "").strip().lower()
    return _WAKE_MODEL_ALIASES.get(key, fallback)


def _valid_wake_mode(value: object, fallback: str = "custom_stt") -> str:
    key = str(value or "").strip().lower()
    if key == "model":  # migration from the previous Hey Jarvis ONNX setting
        return "custom_stt"
    return key if key in _WAKE_MODE_CATALOG else fallback if fallback in _WAKE_MODE_CATALOG else "custom_stt"


def _normalize_wake_phrase(value: object) -> str:
    return "Jarvis"


def _persisted_wake_config() -> dict:
    path = os.path.join(os.environ.get("JARVIS_HOME") or os.path.expanduser("~"), ".jarvis", "voice-cfg.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _persisted_wake_model() -> str:
    return _valid_wake_model(_persisted_wake_config().get("wakeModel"), "")


def _persisted_wake_mode() -> str:
    return _valid_wake_mode(_persisted_wake_config().get("wakeMode"), "")


def _persisted_wake_phrase() -> str:
    return _normalize_wake_phrase(_persisted_wake_config().get("wakePhrase"))


def _wake_token() -> str:
    """Segredo por boot que prova que quem fala e um processo DESTA maquina.

    Estar em 127.0.0.1 nao prova nada: o Hub costuma ficar atras de `tailscale serve`, que disca
    loopback em nome de qualquer par do tailnet, e uma pagina web aberta aqui tambem alcanca
    ws://127.0.0.1:4577 (WebSocket nao tem CORS). O Hub grava o segredo em ~/.jarvis/wake-token a
    cada boot; so um processo local le esse arquivo. Sem ele o Hub trata estas mensagens como
    qualquer outra e exige login — o listener nao tem dispositivo pareado, entao seria silencio.
    """
    value = os.environ.get("JARVIS_WAKE_TOKEN", "").strip()
    if value:
        return value
    path = os.path.join(os.environ.get("JARVIS_HOME") or os.path.expanduser("~"), ".jarvis", "wake-token")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError as e:
        print(f"[wake] sem token local ({path}): {e} — o Hub vai recusar a injecao de voz", flush=True)
        return ""
SESSION = os.environ.get("JARVIS_WAKE_SESSION", "voice")
# JARVIS_WAKE_MODEL é historicamente sobrecarregado: também pode ser o modelo do agente no Hub.
# Só tratamos o valor como wake word se ele for um nome conhecido; a preferência da UI vive no arquivo
# persistido e sobrevive ao restart do supervisor.
_FIXED_WAKE_MODEL = _valid_wake_model(os.environ.get("JARVIS_WAKE_MODEL"), "")
WAKE_NAME = "jarvis"
WAKE_FILE = None  # custom_stt does not require a separate ONNX wake-word model.
_ENV_WAKE_MODE = _valid_wake_mode(os.environ.get("JARVIS_WAKE_MODE"), "")
_ENV_WAKE_PHRASE = _normalize_wake_phrase(os.environ.get("JARVIS_WAKE_PHRASE"))
WAKE_MODE = _ENV_WAKE_MODE or _persisted_wake_mode() or "custom_stt"
WAKE_PHRASE = _ENV_WAKE_PHRASE or _persisted_wake_phrase() or "Jarvis"
THRESHOLD = float(os.environ.get("JARVIS_WAKE_THRESHOLD", "0.5"))
LANG = os.environ.get("JARVIS_WAKE_LANG", "pt")
GATE = os.environ.get("JARVIS_WAKE_GATE", "0") == "1"  # reject utterances from unknown voices
SR = 16000
FRAME = 1280  # 80 ms @ 16 kHz — openWakeWord's expected frame

# Qual microfone ouvir. Vazio = o padrao do Windows (como sempre foi). Em 2026-10-26 o padrao era o
# headset G933 com o microfone MUDO: abria sem erro, entregava silencio digital, o listener dizia
# "microfone: ok" e nenhum "Jarvis" foi ouvido em 15 h — enquanto a webcam captava o ambiente.
FIXED_DEVICE = os.environ.get("JARVIS_WAKE_DEVICE", "").strip()
DEVICE = FIXED_DEVICE
# Silencio DIGITAL: |amostra| <= 2 em int16. Microfone vivo sempre tem ruido de fundo (a webcam
# mediu pico ~2900 numa sala quieta; o G933 mudo, pico 1). Nao e "sala silenciosa", e microfone morto.
SILENT_PEAK = 2
SILENT_SECS = float(os.environ.get("JARVIS_WAKE_SILENT_SECS", "10"))
# Abrir o microfone pode ficar SEM RESPOSTA: em 2026-10-26/27, 4 de 9 processos novos ficaram >20 s
# parados no waveInOpen, e o registro de 27/10 08:32 mostrou o motivo provavel — o antivirus (Kaspersky)
# segura a abertura enquanto pergunta ao dono se este app pode usar o microfone. Driver travado de
# verdade continua possivel. Travado ali o listener nunca escutaria e o launcher nao o relancaria (o
# processo nao morre). Com prazo: avisa o Hub e sai — o launcher (start-wake.ps1) relanca em 3 s.
# 120 s (nao 20) da tempo de a pessoa ler e responder a pergunta: com prazo curto, cada relance
# abria uma pergunta NOVA, em ciclo.
OPEN_TIMEOUT = float(os.environ.get("JARVIS_WAKE_OPEN_TIMEOUT", "120"))
# Sinal sonoro do "Jarvis" (2026-10-27): antes a deteccao era muda — das 3 de 27/10 so 1 virou
# conversa, e o dono nao tinha como saber se tinha sido ouvido. Dois tons subindo = "estou ouvindo";
# descendo = "entendi, processando"; um tom grave = "nao ouvi nada".
CHIME = os.environ.get("JARVIS_WAKE_CHIME", "1") != "0"
# Fim da fala (2026-10-27): quem decide e o HUB, como no app (VOZ-00 DEC-01 C+D) — detector de voz
# mais a transcricao parcial: frase que soa completa encerra rapido, frase que termina em "e",
# "porque", virgula espera mais. Assim um pedido de 5 s, de 30 s ou de 5 min termina sozinho. Antes
# 0,7 s de pausa cortava no meio da frase e 12 s cortavam pedido longo.
# END_SILENCE e so a RESERVA, para quando o Hub nao acompanha a gravacao (versao antiga, falha).
# MAX_UTTERANCE e teto de seguranca (TV ligada nao grava para sempre), nao o fim normal da fala.
END_SILENCE = max(0.4, float(os.environ.get("JARVIS_WAKE_END_SILENCE", "1.5")))
MAX_UTTERANCE = max(5.0, float(os.environ.get("JARVIS_WAKE_MAX_SECS", "600")))
# Quanto esperar o Hub aceitar a gravacao antes de decidir aqui mesmo.
STREAM_READY_SECS = 2.0
# Pedaco mandado ao Hub: 3 quadros de 80 ms = 240 ms (o Hub aceita ate ~1,5 s por pedaco).
STREAM_CHUNK_FRAMES = 3
# Limite de entrega (base64): acima dele, pedir uma fala menor; nao trocar por texto sem ACK.
# O Hub recusa mensagem maior que JARVIS_MAX_PAYLOAD_MB (20 MB por padrao).
MAX_AUDIO_B64 = 18 * 1024 * 1024
# Continua ouvindo (2026-10-27): o pedido vai para a IA no fim normal da fala (ate 3,5 s de pausa), mas
# o microfone NAO volta para o "Jarvis" — segue aberto e o que o dono falar em seguida (depois de um
# gole d'agua, uma tosse, mais um detalhe) vai para a mesma sessao como continuacao, que o Hub junta ao
# pedido em andamento. Para de ouvir quando ninguem fala (aviso do Hub "sem fala", ~6 s), quando a
# resposta comeca a tocar (o microfone ouviria a propria voz do Jarvis) ou no limite de continuacoes.
FOLLOW_UP = os.environ.get("JARVIS_WAKE_FOLLOW_UP", "1") != "0"
MAX_FOLLOW_UPS = 20
# Fila de fala do Hub (VOZ-01 F1, passo 5). Este listener toca o que o Hub manda, avisa quando terminou
# (tts_played) e, quando o Hub abre a JANELA DE RESPOSTA de uma sessao (voice_window), escuta sem um
# novo "Jarvis" por WINDOW_SECS: o que o dono disser vai para a sessao que acabou de falar. Sem fala,
# avisa (tts_window_closed) e a fila segue para a proxima sessao. JARVIS_WAKE_WINDOW=0 volta ao jeito
# antigo (o Hub segura a vez por tempo e so um novo "Jarvis" responde).
WINDOW = os.environ.get("JARVIS_WAKE_WINDOW", "1") != "0"
WINDOW_SECS = max(3.0, float(os.environ.get("JARVIS_WAKE_WINDOW_SECS", "8")))
# Janela que chegou enquanto o microfone estava ocupado (outra captura): vale ate este atraso.
WINDOW_STALE_SECS = 3.0
# "Jarvis" no meio da fala do Jarvis interrompe a fala e ouve (RN-O7). O microfone tambem ouve a
# propria voz do Jarvis pelo alto-falante, entao enquanto ele fala o limiar e mais alto.
BARGE_IN = os.environ.get("JARVIS_WAKE_BARGE_IN", "1") != "0"
BARGE_THRESHOLD = float(os.environ.get("JARVIS_WAKE_BARGE_THRESHOLD", str(max(THRESHOLD, 0.7))))
# Disparos falsos (2026-12-02): em nov/2026, 45 de 61 "Jarvis" vieram sem ninguem falar depois do
# bipe — som ambiente no microfone da webcam, 13 deles entre 5 h e 7 h — e a nota do detector era a mesma
# nos acertos e nos erros (mediana 0,84 x 0,86), entao subir o limiar nao resolvia. Camadas de seguranca
# e Siri fazem: (1) o detector so aceita o disparo se o detector de voz (Silero, embutido no
# VAD local tambem ouvir voz humana; (2) antes do bipe, os ~2 s em volta do disparo vao ao Hub, que
# transcreve SEM glossario, e o bipe so toca se ouvir "Jarvis" — sem resposta a tempo, aceita (nao perder
# um chamado de verdade porque o Hub demorou); (3) cada disparo fica guardado aqui por alguns dias, com o
# veredito e se a pessoa falou depois, para calibrar as camadas com dado real.
VAD_THRESHOLD = float(os.environ.get("JARVIS_WAKE_VAD", "0.5"))
_verify_env = os.environ.get("JARVIS_WAKE_VERIFY", "1").strip().lower()
VERIFY = "off" if _verify_env in ("0", "off", "no") else "shadow" if _verify_env == "shadow" else "enforce"
VERIFY_TIMEOUT = max(0.3, float(os.environ.get("JARVIS_WAKE_VERIFY_TIMEOUT", "1.5")))
CUSTOM_VERIFY_TIMEOUT = max(1.0, float(os.environ.get("JARVIS_WAKE_CUSTOM_VERIFY_TIMEOUT", "4")))
CUSTOM_END_SILENCE = max(0.35, float(os.environ.get("JARVIS_WAKE_CUSTOM_END_SILENCE", "0.65")))
CUSTOM_MAX_SECS = max(1.5, float(os.environ.get("JARVIS_WAKE_CUSTOM_MAX_SECS", "5")))
CUSTOM_COOLDOWN_SECS = max(0.3, float(os.environ.get("JARVIS_WAKE_CUSTOM_COOLDOWN", "1.0")))
PREROLL_SECS = 2.0
PREROLL_FRAMES = int(PREROLL_SECS * SR / FRAME)
CLIP_DAYS = float(os.environ.get("JARVIS_WAKE_KEEP_CLIPS_DAYS", "14"))
CLIP_MAX_FILES = 2000  # teto de seguranca (~2 s de audio = ~64 KB por disparo; 2000 = ~130 MB)
CLIP_DIR = os.path.join(os.environ.get("JARVIS_HOME") or os.path.expanduser("~"), ".jarvis", "wake-clips")
# Como o Whisper escreve "Jarvis" em pt-BR: "Jarvis", "Javis", "Jervis", "Djarvis", "Charvis", "Jarbas",
# "Jar vis". Prefixo restrito de proposito: "Paris", "garis", "jardim" e "Travis" NAO passam.
_WAKE_WORD_RX = re.compile(r"^(dj|j|g|ch|x|y|h)?[aeiy]h?r?[vbw][iey]+[sz]?$")
def wake_phrase(model: str | None = None, mode: str | None = None, phrase: str | None = None) -> str:
    resolved_mode = _valid_wake_mode(mode or WAKE_MODE, WAKE_MODE)
    if resolved_mode == "custom_stt":
        return _normalize_wake_phrase(phrase) or WAKE_PHRASE or "Jarvis"
    resolved_model = _valid_wake_model(model or WAKE_NAME, WAKE_NAME)
    return _WAKE_MODEL_CATALOG.get(resolved_model, WAKE_PHRASE or "Jarvis")


def _speech_tokens(text: str) -> list[str]:
    norm = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode("ascii").lower()
    return re.findall(r"[a-z0-9]+", norm)


def heard_custom_phrase(text: str, phrase: str) -> bool:
    """Aceita a frase no início da transcrição, com pontuação/acentos variáveis."""
    expected = _speech_tokens(phrase)
    heard = _speech_tokens(text)
    if expected == ["jarvis"]:
        return bool(heard and _is_jarvis_token(heard[0]))
    return bool(expected and len(heard) >= len(expected) and heard[:len(expected)] == expected)


def _is_jarvis_token(token: str) -> bool:
    """Variações comuns do STT pt-BR para a pronúncia de “Jarvis”."""
    return token in {"jarvis", "javis", "jervis", "djarvis", "charvis", "jarves"}


def custom_phrase_has_command(text: str, phrase: str) -> bool:
    """Diz se a mesma fala já contém algo depois do gatilho (ex.: 'Maria abra a agenda')."""
    expected = _speech_tokens(phrase)
    heard = _speech_tokens(text)
    if expected == ["jarvis"]:
        return bool(heard and _is_jarvis_token(heard[0]) and len(heard) > 1)
    return bool(expected and len(heard) > len(expected) and heard[:len(expected)] == expected)


def heard_wake_word(text: str, model: str | None = None, phrase: str | None = None, mode: str | None = None) -> bool:
    """O texto transcrito do trecho do disparo contém a palavra configurada?"""
    return heard_custom_phrase(text, wake_phrase(model, mode, phrase))


# Entradas que NAO sao microfone: loopback do som do PC (o Jarvis se acordaria com um video dizendo
# "Jarvis") e os "mapeadores" virtuais do Windows. Nunca viram reserva automatica.
_NOT_A_MIC = ("mapeador", "mapper", "driver de captura", "primary sound capture", "mixagem", "stereo mix",
              "loopback", "what u hear", "o que voce ouve")

state = {"armed": False, "hubEnabled": False, "speaking": False}
# Microfone como o Hub o enxerga (wake_status). "error" carrega a mensagem do PortAudio.
mic = {"status": "unknown", "error": None, "device": None}
# Dispositivo aberto agora (indice do PortAudio; None = padrao do Windows) e o nome dele.
current = {"idx": None, "name": None}
_ws_holder = {"ws": None}
_delivery = None  # initialized by main, never writes files merely by importing this module
_output = {"status": "unknown", "error": None}
_client_timings = {}
_devices = []
_device_change = False
_wake_model_change = None
_output_device = None
# Falas recebidas do Hub ({audio, qid, rid, ...}), tocadas em ordem pela thread `player`.
_play_q: "queue.Queue[dict]" = queue.Queue()
# O que esta tocando agora; `cut` = interrompida (barge-in ou tts_stop) -> nao avisa "terminei".
_play = {"qid": None, "rid": None, "cut": False}
# Respostas interrompidas: trechos delas que ainda chegarem nao tocam (o Hub so precisa do "terminei").
_stopped_rids: "list[str]" = []
# Janela de resposta pedida pelo Hub, aguardando o microfone ({runnerId, sessionId, at}).
_window = {"pending": None, "lock": threading.Lock()}
# Respostas de pedidos encaminhados pelo tool `jarvis_request` da sessão Realtime.
# A thread que mantém o WebSocket do Hub só sinaliza; a captura aguarda fora dela.
_realtime_replies: dict[str, dict] = {}
_realtime_replies_lock = threading.Lock()
# Áudio produzido pela sessão Realtime e entregue à fila única de TTS do Hub. O listener espera o
# `tts_played` correspondente antes de abrir uma continuação; assim o Realtime não cria uma segunda
# fila local nem deixa a captura disputar o alto-falante central.
_realtime_audio_replies: dict[str, dict] = {}
_voice_lease = {"leaseId": None, "epoch": None, "state": "none", "lastRenewAt": 0.0, "expiresAt": 0.0}
_voice_lease_lock = threading.Lock()


def _lease_snapshot() -> dict:
    with _voice_lease_lock:
        return dict(_voice_lease)


def _set_lease(lease_id=None, epoch=None, lease_state="none", expires_at=None) -> None:
    with _voice_lease_lock:
        _voice_lease.update(
            leaseId=lease_id,
            epoch=epoch,
            state=lease_state,
            lastRenewAt=time.time() if lease_id else 0.0,
            expiresAt=float(expires_at or 0.0) if lease_id else 0.0,
        )
    state["armed"] = bool(lease_id and lease_state == "active" and state.get("hubEnabled"))


def _lease_is_expired(now=None) -> bool:
    current = _lease_snapshot()
    expires_at = float(current.get("expiresAt") or 0.0)
    return bool(current.get("leaseId") and expires_at > 0 and (time.time() if now is None else now) >= expires_at)


def _expire_local_lease_if_needed() -> bool:
    if not _lease_is_expired():
        return False
    current = _lease_snapshot()
    print("[wake] lease expirado localmente; desarmando captura", flush=True)
    _set_lease()
    wake_log(_ws_holder.get("ws"), "lease_expired_local", leaseId=current.get("leaseId"), epoch=current.get("epoch"))
    send_status()
    return True


def send_status():
    """Reporta o estado do microfone ao Hub (aparece nos ajustes). Silencioso se desconectado."""
    ws = _ws_holder["ws"]
    if not ws:
        return
    _hub_send(ws, {"t": "wake_status", "mic": mic["status"], "error": mic["error"], "device": mic["device"],
                   "wakeModel": WAKE_NAME, "wakeMode": WAKE_MODE, "wakePhrase": wake_phrase(), "wakeRestarting": bool(_wake_model_change),
                   "output": _output, "devices": _devices, "delivery": _delivery.status() if _delivery else {}})


def set_mic(status: str, error: str | None = None, device: str | None = None):
    changed = (status, error) != (mic["status"], mic["error"])
    mic.update(status=status, error=error, device=device)
    if changed:  # so loga TRANSICOES: o log antigo repetia o mesmo traceback ~900 vezes
        print(f"[wake] microfone: {status}" + (f" ({device})" if device else "") + (f" — {error}" if error else ""), flush=True)
        send_status()


# ----------------------------- Comandos do PC -------------------------------
# Volume/midia/travar/abrir programa: o Hub manda o verbo, este processo (sessao interativa) executa.
_pc_backend = pc_commands.make_backend() if os.environ.get("JARVIS_PC_COMMANDS", "1").strip() != "0" else None


def _run_pc_command(ws, m) -> None:
    ok, text = pc_commands.run(_pc_backend, str(m.get("action") or ""), m.get("value"), str(m.get("app") or ""))
    _hub_send(ws, {"t": "pc_command_result", "id": m.get("id"), "ok": ok, "text": text})


# Leitura da tela: um pedido por vez, em processo proprio (desktop_reader.py). O Hub so pede com o
# interruptor do dono ligado, e so ao listener da maquina dele.
_desktop_lock = threading.Lock()


def _run_desktop_request(ws, m) -> None:
    with _desktop_lock:
        result = desktop_reader.ask({"op": str(m.get("op") or ""), "window": str(m.get("window") or "")[:200]})
    _hub_send(ws, {"t": "desktop_result", "id": m.get("id"), **result})


# ----------------------------- Hub WebSocket -------------------------------
def start_ws():
    import websocket  # websocket-client

    def send_hello(ws):
        ws.send(json.dumps({"t": "wake_hello", "deviceId": VOICE_DEVICE_ID, "label": VOICE_DEVICE_LABEL,
                            "kind": "desktop", "capabilities": {"wake": True, "capture": True,
                            "foregroundOnly": False, "realtimeClient": True},
                            **({} if VOICE_AUTH_TOKEN else {"wakeToken": _wake_token()})}))
        if WINDOW:
            _hub_send(ws, {"t": "speech_caps", "queue": 1, **({} if VOICE_AUTH_TOKEN else {"wakeToken": _wake_token()})})
        _hub_send(ws, {"t": "pc_caps", "commands": 1 if _pc_backend is not None else 0, "desktop": desktop_reader.ready() or "ok"})

    def on_open(ws):
        _ws_holder["ws"] = ws
        _set_lease()
        state["hubEnabled"] = False
        if VOICE_AUTH_TOKEN:
            ws.send(json.dumps({"t": "voice_auth", "token": VOICE_AUTH_TOKEN,
                                "deviceId": VOICE_DEVICE_ID, "label": VOICE_DEVICE_LABEL}))
            print("[wake] conectado ao Hub; autenticando o token dedicado do listener", flush=True)
        else:
            send_hello(ws)
            print("[wake] conectado ao Hub; aguardando registro do listener", flush=True)
            send_status()

    def on_message(ws, raw):
        global DEVICE, _device_change, _output_device, _wake_model_change
        try:
            m = json.loads(raw)
        except Exception:
            return
        t = m.get("t")
        if t == "voice_auth_ok":
            send_hello(ws)
            print("[wake] dedicated listener authenticated", flush=True)
            send_status()
        elif t == "voice_auth_error":
            print("[wake] listener authentication failed: " + str(m.get("error") or "erro desconhecido"), flush=True)
            state["hubEnabled"] = False
            state["armed"] = False
            try:
                ws.close()
            except Exception:
                pass
        elif t == "voice_ownership_state":
            print(f"[wake] listener registrado no Hub: {VOICE_DEVICE_ID}", flush=True)
            send_status()
        elif t == "tts" and m.get("audio"):
            # Fila + thread propria: tocar aqui (sd.wait) bloqueava a thread do WebSocket — sem ping,
            # sem receber nada — durante toda a fala.
            _play_q.put(m)
        elif t == "tts" and m.get("qid"):
            _ack_played(m["qid"], "skipped", flow_id=m.get("flowId"), rid=m.get("rid"))  # marcador de fim, nao prova reproducao
        elif t in ("voice_ack", "voice_failed"):
            if _delivery:
                _delivery.received(m)
            if t == "voice_failed":
                print("[wake] fala nao concluida: " + str(m.get("message") or "erro de voz"), flush=True)
                if m.get("flowId"):
                    wake_log(ws, "error", flowId=m.get("flowId"), runnerId=_flow.get("runnerId") or _voice_target.get("runnerId"), sessionId=_flow.get("sessionId") or _voice_target.get("sessionId") or SESSION,
                             errorCode=str(m.get("errorCode") or "dispatch_rejected"), reason="despacho recusado")
            else:
                print("[wake] fala confirmada pelo Hub: " + str(m.get("vtid")), flush=True)
            send_status()
        elif t == "conversation_reply":
            request_id = str(m.get("requestId") or "")
            if request_id:
                with _realtime_replies_lock:
                    pending = _realtime_replies.get(request_id)
                    if pending is not None:
                        pending["message"] = m
                        pending["event"].set()
        elif t == "realtime_audio_ack":
            audio_id = str(m.get("audioId") or m.get("requestId") or "")
            if audio_id:
                with _realtime_replies_lock:
                    pending = _realtime_audio_replies.get(audio_id)
                    if pending is not None:
                        pending["ack"] = m
                        if m.get("accepted") is not True:
                            pending["event"].set()
        elif t == "wake_retry_delivery" and _delivery:
            _delivery.retry_failed()
            _delivery.flush(lambda item: _hub_send(run, item))
            send_status()
        elif t == "voice_cfg" and _delivery:
            cfg = m.get("cfg") or {}
            _delivery.configure(cfg.get("audio") or {})
            selected_runner = cfg.get("runnerId")
            _voice_target["runnerId"] = selected_runner.strip() if isinstance(selected_runner, str) and selected_runner.strip() else None
            selected_session = cfg.get("sessionId")
            _voice_target["sessionId"] = selected_session.strip() if isinstance(selected_session, str) and selected_session.strip() else SESSION
            _voice_target["policy"] = str(cfg.get("targetPolicy") or "selected_runner_only")
            requested_model = _valid_wake_model(cfg.get("wakeModel"), WAKE_NAME) or WAKE_NAME
            requested_mode = _valid_wake_mode(cfg.get("wakeMode"), WAKE_MODE)
            requested_phrase = _normalize_wake_phrase(cfg.get("wakePhrase")) or "Jarvis"
            if requested_mode and requested_mode != WAKE_MODE and not _FIXED_WAKE_MODEL and not WAKE_FILE:
                _wake_model_change = {"mode": requested_mode, "model": requested_model or WAKE_NAME, "phrase": requested_phrase}
            elif requested_mode == "custom_stt" and requested_phrase != WAKE_PHRASE and not _FIXED_WAKE_MODEL and not WAKE_FILE:
                _wake_model_change = {"mode": requested_mode, "model": requested_model or WAKE_NAME, "phrase": requested_phrase}
            elif requested_mode == "model" and requested_model and requested_model != WAKE_NAME and not _FIXED_WAKE_MODEL and not WAKE_FILE:
                _wake_model_change = {"mode": requested_mode, "model": requested_model, "phrase": requested_phrase}
            if _wake_model_change:
                next_phrase = wake_phrase(_wake_model_change.get("model"), _wake_model_change.get("mode"), _wake_model_change.get("phrase"))
                print(f"[wake] aplicando novo comando: {next_phrase}; reiniciando listener", flush=True)
                send_status()
            devices = cfg.get("devices")
            if isinstance(devices, dict):
                chosen = str(devices.get("input") or "")
                # A seleção enviada pela UI é uma preferência recuperável; somente a variável
                # de ambiente é uma fixação rígida que impede a reserva automática.
                if not FIXED_DEVICE and chosen != DEVICE:
                    DEVICE = chosen
                    _device_change = True  # applied between captures, never while writing a clip
                raw_output = str(devices.get("output") or "").strip()
                _output_device = int(raw_output) if raw_output.isdigit() else (raw_output or None)
        elif t == "voice_lease_offer":
            lease = m.get("lease") or {}
            lease_id = str(lease.get("leaseId") or "")
            epoch = lease.get("epoch")
            expires_at_ms = lease.get("expiresAt")
            expires_at = float(expires_at_ms) / 1000.0 if isinstance(expires_at_ms, (int, float)) and float(expires_at_ms) > 0 else 0.0
            if lease_id and isinstance(epoch, int) and epoch >= 0 and expires_at > time.time() and str(lease.get("deviceId") or "") == VOICE_DEVICE_ID and str(lease.get("state") or "") == "active":
                _set_lease(lease_id, epoch, "active", expires_at)
                _hub_send(ws, {"t": "voice_lease_ack", "leaseId": lease_id, "epoch": epoch, "state": "active"})
                send_status()
        elif t == "voice_lease_revoke":
            lease_id = str(m.get("leaseId") or "")
            epoch = m.get("epoch")
            current = _lease_snapshot()
            if lease_id and isinstance(epoch, int) and current.get("leaseId") == lease_id and current.get("epoch") == epoch:
                state["armed"] = False
                _hub_send(ws, {"t": "voice_lease_ack", "leaseId": lease_id, "epoch": epoch, "state": "draining"})
                _set_lease()
                send_status()
        elif t == "voice_error":
            # A lease timeout/epoch rejection is a fencing event, not a transient microphone error.
            # Clear the local lease immediately; otherwise this process would keep capturing and
            # retrying frames that the Hub must reject while a failover listener is already active.
            code = str(m.get("errorCode") or "")
            if code in {"voice_lease_expired", "voice_transfer_in_progress"} and _lease_snapshot().get("leaseId"):
                _set_lease()
                send_status()
            else:
                print("[wake] Hub rejeitou o listener: " + str(m.get("message") or code or "erro desconhecido"), flush=True)
                state["hubEnabled"] = False
                state["armed"] = False
                try:
                    ws.close()
                except Exception:
                    pass
        elif t == "voice_window":
            if state.get("conversationEnded"):
                _hub_send(run, {"t": "tts_window_closed", "runnerId": m.get("runnerId"), "sessionId": m.get("sessionId")})
                return
            with _window["lock"]:
                _window["pending"] = {"runnerId": m.get("runnerId") or "", "sessionId": m.get("sessionId") or "", "at": time.time()}
        elif t == "pc_command" and m.get("id"):
            # Em thread propria: listar os programas leva ~1 s e o WebSocket nao pode parar por isso.
            threading.Thread(target=_run_pc_command, args=(ws, m), daemon=True).start()
        elif t == "desktop_request" and m.get("id"):
            threading.Thread(target=_run_desktop_request, args=(ws, m), daemon=True).start()
        elif t == "tts_stop":
            stop_playback()
            if m.get("off"):
                with _window["lock"]:
                    _window["pending"] = None
        elif t == "conversation_stopped":
            stop_playback()
            if m.get("ended"):
                state["conversationEnded"] = True
                with _window["lock"]:
                    _window["pending"] = None
        elif t == "unauth":
            print("[wake] listener rejeitado pelo Hub: " + str(m.get("reason") or "autenticacao necessaria"), flush=True)
            state["hubEnabled"] = False
            state["armed"] = False
            _set_lease()
            _stream_event(m)
            try:
                ws.close()
            except Exception:
                pass
        elif t in ("voice_stream_ready", "voice_endpoint", "voice_stream_failed"):
            _stream_event(m)
        elif t == "wake_verify_result":
            _verify_event(m)
        elif t == "wake_state":
            state["hubEnabled"] = bool(m.get("enabled", False))
            current = _lease_snapshot()
            armed = bool(current.get("leaseId") and current.get("state") == "active" and state["hubEnabled"])
            if armed != state["armed"]:
                print(f"[wake] armed={armed}", flush=True)
            state["armed"] = armed

    def on_close(ws, *_):
        _ws_holder["ws"] = None
        _set_lease()
        state["hubEnabled"] = False
        state["armed"] = False
        print("[wake] conexao com o Hub encerrada; reconectando", flush=True)

    def run():
        while True:
            try:
                ws = websocket.WebSocketApp(HUB_WS, on_open=on_open, on_message=on_message, on_close=on_close)
                run.ws = ws
                ws.run_forever(ping_interval=20)
            except Exception as e:
                print("[wake] ws error:", e, flush=True)
            _ws_holder["ws"] = None
            time.sleep(2)  # reconnect

    def player():
        while True:
            play_one(_play_q.get())

    def retry_delivery():
        while True:
            _expire_local_lease_if_needed()
            current = _lease_snapshot()
            if current.get("leaseId") and current.get("state") == "active":
                _hub_send(run, {"t": "voice_lease_renew", "leaseId": current["leaseId"], "epoch": current["epoch"]})
            if _delivery:
                try:
                    _delivery.flush(lambda message: _hub_send(run, message))
                except Exception as e:
                    print("[wake] erro na entrega: " + str(e), flush=True)
                send_status()
            time.sleep(5)

    run.ws = None
    threading.Thread(target=run, daemon=True).start()
    threading.Thread(target=player, daemon=True).start()
    threading.Thread(target=retry_delivery, daemon=True).start()
    return run


def _input_devices():
    """Entradas no MESMO host API do microfone padrao (MME no Windows), sem loopback/mapeadores.
    Misturar host APIs ia parar no WDM-KS, que nao suporta a leitura bloqueante usada aqui."""
    default = sd.query_devices(kind="input")
    out = []
    for i, d in enumerate(sd.query_devices()):
        name = str(d.get("name") or "")
        if d["max_input_channels"] > 0 and d["hostapi"] == default["hostapi"] and not any(x in name.lower() for x in _NOT_A_MIC):
            out.append((i, name))
    return default, out


def _device_catalog():
    """Lista apenas os dispositivos que o listener consegue abrir no host API do microfone.

    PortAudio devolve a mesma placa várias vezes (MME, DirectSound, WASAPI e WDM-KS). O
    listener abre entradas bloqueantes no host API do microfone padrão; anunciar as outras
    variantes fazia a configuração mostrar duplicatas que pareciam selecionáveis, mas falhavam
    ao trocar o stream.
    """
    default, input_devices = _input_devices()
    hostapi = default["hostapi"]
    input_names = {name for _, name in input_devices}
    catalog = {}
    for index, device in enumerate(sd.query_devices()):
        name = str(device.get("name") or "").strip()
        if not name or device["hostapi"] != hostapi or any(x in name.lower() for x in _NOT_A_MIC):
            continue
        has_input = device["max_input_channels"] > 0 and name in input_names
        has_output = device["max_output_channels"] > 0
        if not (has_input or has_output):
            continue
        # Keep the concrete PortAudio index. Windows host APIs may truncate
        # or duplicate display names, making name-based output selection ambiguous.
        item = catalog.setdefault(name, {"id": str(index), "name": name[:120], "input": False, "output": False})
        item["input"] = item["input"] or has_input
        item["output"] = item["output"] or has_output
    return list(catalog.values())[:100]


def pick_device():
    """(indice, nome) do microfone a abrir: o fixado em JARVIS_WAKE_DEVICE, senao o padrao (None)."""
    default, devs = _input_devices()
    if not DEVICE:
        return None, str(default.get("name") or "")
    if DEVICE.isdigit():
        d = sd.query_devices(int(DEVICE))
        if d["max_input_channels"] <= 0:
            raise RuntimeError(f"JARVIS_WAKE_DEVICE={DEVICE} nao e um microfone ({d.get('name')})")
        return int(DEVICE), str(d.get("name") or "")
    for i, name in devs:
        if DEVICE.lower() in name.lower():
            return i, name
    raise RuntimeError(f"microfone '{DEVICE}' (JARVIS_WAKE_DEVICE) nao encontrado entre: " + ", ".join(n for _, n in devs))


def _peak(block) -> int:
    pcm = block[:, 0] if getattr(block, "ndim", 1) > 1 else block
    return int(np.abs(pcm.astype(np.int32)).max()) if pcm.size else 0


def find_live_device(exclude_idx, exclude_name):
    """Outro microfone COM SINAL (meio segundo de amostra cada), ou None. So para a reserva automatica."""
    try:
        _, devs = _input_devices()
    except Exception:
        return None
    for i, name in devs:
        if i == exclude_idx or (exclude_idx is None and name == exclude_name):
            continue
        try:
            with sd.InputStream(device=i, samplerate=SR, channels=1, dtype="int16", blocksize=FRAME) as s:
                peak = max(_peak(s.read(FRAME)[0]) for _ in range(6))
            if peak > SILENT_PEAK:
                return i, name
        except Exception:
            continue
    return None


def _open_stream(idx):
    """So abre e inicia o stream; nao mexe em `current` (pode rodar na thread da reserva)."""
    dev = sd.query_devices(idx) if idx is not None else sd.query_devices(kind="input")
    # Com o servico "Audio do Windows" parado, MME/DirectSound/WASAPI somem e o PortAudio cai
    # no WDM-KS, que nao suporta leitura bloqueante (visto em 2026-10-07). Diz isso claramente.
    if sd.query_hostapis(dev["hostapi"])["name"] == "Windows WDM-KS":
        raise RuntimeError("nenhum microfone pelo Windows Audio (servico 'Audio do Windows' parado?)")
    stream = sd.InputStream(device=idx, samplerate=SR, channels=1, dtype="int16", blocksize=FRAME)
    stream.start()
    return stream, str(dev.get("name") or "")


def _open(idx, name):
    stream, dev_name = _open_stream(idx)
    current.update(idx=idx, name=name or dev_name or None)
    return stream


def open_mic():
    """Abre o microfone escolhido (pick_device). Em falha NAO derruba o processo: reporta ao Hub e
    tenta de novo com backoff ate 60 s. De 25/09 a 28/09 o listener morreu ~900 vezes em "Error opening
    InputStream [MME error 11]", relancado pelo launcher a cada 3 s, sem ninguem saber pela UI."""
    delay = 2.0
    while True:
        try:
            idx, name = pick_device()
            box = {}

            def opener():
                try:
                    box["opened"] = _open_stream(idx)
                except Exception as e:  # noqa: BLE001 — devolvido ao laco abaixo
                    box["error"] = e

            th = threading.Thread(target=opener, name="wake-open", daemon=True)
            th.start()
            th.join(OPEN_TIMEOUT)
            if th.is_alive():
                set_mic("error", error=f"o microfone nao respondeu em {OPEN_TIMEOUT:.0f} s (permissao do antivirus pendente? driver travado?); reiniciando o listener", device=name or None)
                time.sleep(1.0)  # da tempo do wake_status chegar ao Hub
                os._exit(3)
            if "error" in box:
                raise box["error"]
            stream, dev_name = box["opened"]
            current.update(idx=idx, name=name or dev_name or None)
            set_mic("ok", device=current["name"])
            return stream
        except Exception as e:
            set_mic("error", error=str(e).splitlines()[0][:300])
            time.sleep(delay)
            delay = min(delay * 2, 60.0)
            try:  # o PortAudio guarda a lista de dispositivos do inicio: reinicia para enxergar o atual
                sd._terminate()
                sd._initialize()
            except Exception:
                pass


# Reserva automatica NUMA THREAD. Abrir microfone pelo PortAudio pode travar dentro do driver: em
# 2026-10-26 o waveInOpen da webcam ficou >20 s preso em 2 de 3 tentativas. No laco principal isso
# trocaria um listener surdo por um listener CONGELADO. Aqui o laco segue lendo o microfone mudo e so
# troca quando a reserva estiver aberta; se o driver travar, so esta thread fica presa.
_switch = {"thread": None, "result": None, "lock": threading.Lock()}


def report_silence():
    hint = "mudo, desligado ou haste do microfone levantada?"
    if FIXED_DEVICE:
        hint += f" (fixado em JARVIS_WAKE_DEVICE={FIXED_DEVICE})"
    else:
        hint += " Procurando outro microfone com sinal..."
    set_mic("silent", error=f"sem som ha {SILENT_SECS:.0f} s: {hint}", device=current["name"])


def start_fallback():
    """Procura e abre outro microfone com sinal, fora do laco principal. Nunca com microfone fixado."""
    th = _switch["thread"]
    if FIXED_DEVICE or (th is not None and th.is_alive()):
        return
    exclude_idx, exclude_name = current["idx"], current["name"]

    def work():
        alt = find_live_device(exclude_idx, exclude_name)
        new = None
        if alt:
            try:
                new, _ = _open_stream(alt[0])
            except Exception:
                new = None
        if new is None:
            # so reclama se nada mudou enquanto procurava (o original pode ter voltado a ter som)
            if mic["status"] == "silent" and current["idx"] == exclude_idx and current["name"] == exclude_name:
                set_mic("silent", error=f"sem som ha {SILENT_SECS:.0f} s: mudo, desligado ou haste do microfone "
                                        "levantada? Nenhum outro microfone com sinal.", device=exclude_name)
            return
        with _switch["lock"]:
            _switch["result"] = (alt, new)

    th = threading.Thread(target=work, name="wake-fallback", daemon=True)
    _switch["thread"] = th
    th.start()


def take_fallback():
    """Reserva aberta e pronta para assumir (ou None)."""
    with _switch["lock"]:
        r, _switch["result"] = _switch["result"], None
    return r


def _ack_played(qid, status="completed", error=None, flow_id=None, rid=None):
    """Avisa o Hub que a fala `qid` terminou (so falas da fila trazem qid)."""
    if rid:
        with _realtime_replies_lock:
            pending = _realtime_audio_replies.get(rid)
            if pending is not None:
                pending["status"] = status
                pending["error"] = error
                pending["event"].set()
    if qid and _ws_holder["ws"]:
        _hub_send(_ws_holder["ws"], {"t": "tts_played", "qid": qid, "status": status, "error": error,
                                     "flowId": flow_id, "rid": rid})


def play_one(m):
    """Toca uma fala do Hub e avisa "terminei" - salvo se foi interrompida."""
    qid, rid = m.get("qid"), m.get("rid")
    if rid and rid in _stopped_rids:
        _ack_played(qid, "skipped", flow_id=m.get("flowId"), rid=rid)
        return
    _play.update(qid=qid, rid=rid, cut=False)
    def started():
        _output.update(status="playing", error=None)
        if _ws_holder["ws"]:
            try:
                _hub_send(_ws_holder["ws"], {"t": "tts_started", "qid": qid, "vtid": m.get("vtid"),
                                              "flowId": m.get("flowId"), "rid": rid})
                timing = _client_timings.pop(m.get("vtid"), None)
                if timing:
                    _hub_send(_ws_holder["ws"], {"t": "voice_client", "vtid": m["vtid"], "recMs": timing["recMs"],
                                                 "encodeMs": timing.get("encodeMs", 0),
                                                 "stopToFirstAudioMs": round((time.time() - timing["stopAt"]) * 1000)})
            except Exception:
                pass
    error = None
    try:
        play_wav_b64(m["audio"], started)
    except Exception as e:
        error = str(e)[:300]
        _output.update(status="error", error=error)
        print("[wake] falha na saida de audio: " + error, flush=True)
    cut = _play["cut"]
    _play.update(qid=None, rid=None, cut=False)
    if not cut:
        _ack_played(qid, "error" if error else "completed", error, m.get("flowId"), rid)
    if not error:
        _output.update(status="idle", error=None)
    send_status()


def stop_playback():
    """Para a fala atual e descarta as pendentes. O resto da resposta interrompida nao toca (I-3)."""
    if _play["qid"] or _play["rid"] or state["speaking"]:
        _play["cut"] = True
    if _play["rid"]:
        _stopped_rids.append(_play["rid"])
        del _stopped_rids[:-20]
    while True:
        try:
            m = _play_q.get_nowait()
        except queue.Empty:
            break
        if m.get("rid"):
            _stopped_rids.append(m["rid"])
            del _stopped_rids[:-20]
    try:
        sd.stop()
    except Exception:
        pass


def take_window():
    with _window["lock"]:
        w, _window["pending"] = _window["pending"], None
    return w


def close_window(ws, w, reason):
    """Janela de resposta fechada sem fala: a fila do Hub segue para a proxima sessao."""
    _hub_send(ws, {"t": "tts_window_closed", "runnerId": w.get("runnerId") or "", "sessionId": w.get("sessionId") or ""})
    wake_log(ws, "window_end", reason=reason)


def play_wav_b64(b64: str, on_started=None):
    try:
        data = base64.b64decode(b64)
        with wave.open(io.BytesIO(data), "rb") as w:
            sr = w.getframerate()
            pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
        state["speaking"] = True
        sd.play(pcm, sr, **({"device": _output_device} if _output_device is not None else {}))
        if on_started:
            on_started()
        sd.wait()
    finally:
        time.sleep(0.4)  # refractory: let the tail fade before re-arming detection
        state["speaking"] = False


def play_realtime_pcm(pcm: np.ndarray, ws=None):
    """Play the Realtime PCM16/24 kHz response through the configured output device."""
    if pcm is None or np.asarray(pcm).size == 0:
        return
    try:
        state["speaking"] = True
        _output.update(status="playing", error=None)
        send_status()
        sd.play(np.asarray(pcm, dtype=np.int16), 24_000, **({"device": _output_device} if _output_device is not None else {}))
        sd.wait()
    except Exception as error:
        _output.update(status="error", error=str(error)[:300])
        raise
    finally:
        time.sleep(0.4)
        state["speaking"] = False
        if _output.get("status") == "playing":
            _output.update(status="idle", error=None)
        send_status()


# ----------------------------- utterance capture ---------------------------
def _tone(freqs, ms=110, sr=24000, vol=0.22):
    parts = []
    for f in freqs:
        n = int(sr * ms / 1000)
        wave_ = np.sin(2 * np.pi * f * np.arange(n) / sr)
        fade = max(1, int(sr * 0.012))
        env = np.ones(n)
        env[:fade] = np.linspace(0, 1, fade)
        env[-fade:] = np.linspace(1, 0, fade)
        parts.append(wave_ * env)
    return (np.concatenate(parts) * vol * 32767).astype(np.int16), sr


CHIME_LISTEN = _tone([660, 880])
CHIME_GOT = _tone([880, 660])
CHIME_MISS = _tone([330], ms=180)
# Janela de resposta aberta (pode responder sem repetir "Jarvis"): um tom curto e baixo.
CHIME_WINDOW = _tone([660], ms=90, vol=0.12)


def chime(sound, stream=None):
    """Toca o sinal e espera terminar. Com `stream`, descarta o que o microfone gravou enquanto o
    sinal tocava — senao o proprio bip entraria no comeco da fala capturada."""
    if not CHIME:
        return
    try:
        pcm, sr = sound
        sd.play(pcm, sr)
        sd.wait()
        if stream is not None:
            n = stream.read_available
            if n > 0:
                stream.read(n)
    except Exception as e:
        print("[wake] chime error:", e, flush=True)


# Gravacao acompanhada pelo Hub (uma por vez: o listener so captura uma fala de cada vez).
_rec = {"id": None, "ready": threading.Event(), "end": threading.Event(), "failed": threading.Event(), "spoke": True, "reason": ""}


def _stream_event(m):
    sid = _rec["id"]
    if not sid or m.get("streamId") not in (None, sid):
        return
    t = m.get("t")
    if t == "voice_stream_ready":
        _rec["readyAt"] = time.time()
        _rec["ready"].set()
    elif t == "voice_endpoint":
        _rec["spoke"] = bool(m.get("spoke", True))
        _rec["reason"] = str(m.get("reason") or "")
        _rec["end"].set()
    else:  # voice_stream_failed, ou "unauth" de um Hub que ainda nao aceita gravacao do listener
        _rec["failed"].set()


def _hub_send(ws, obj) -> bool:
    transport = getattr(ws, "ws", None) or (ws if hasattr(ws, "send") else None)
    if not transport:
        return False
    try:
        payload = dict(obj)
        current = _lease_snapshot()
        if current.get("leaseId") and current.get("state") in ("active", "draining"):
            payload.setdefault("leaseId", current["leaseId"])
            payload.setdefault("epoch", current["epoch"])
        if not VOICE_AUTH_TOKEN:
            payload["wakeToken"] = _wake_token()
        transport.send(json.dumps(payload))
        return True
    except Exception:
        return False


def _realtime_hub_call(ws, text: str) -> dict:
    """Route a Realtime tool call through the existing Jarvis conversation coordinator."""
    request_id = "rt_" + os.urandom(12).hex()
    pending = {"event": threading.Event(), "message": None}
    with _realtime_replies_lock:
        _realtime_replies[request_id] = pending
    try:
        sent = _hub_send(
            ws,
            {
                "t": "realtime_tool_call",
                "requestId": request_id,
                "callId": "call_" + os.urandom(10).hex(),
                "text": text,
                "sessionId": _flow.get("sessionId") or _voice_target.get("sessionId") or SESSION,
                "runnerId": _flow.get("runnerId") or _voice_target.get("runnerId"),
                "flowId": _flow.get("id"),
                "voiceMode": "realtime",
            },
        )
        if not sent:
            return {"text": "O Hub está desconectado; não consegui encaminhar o pedido.", "error": True}
        if not pending["event"].wait(max(10.0, float(os.environ.get("JARVIS_REALTIME_TOOL_TIMEOUT", "90")))):
            return {"text": "O Jarvis demorou demais para concluir o pedido.", "error": True}
        message = pending.get("message") or {}
        return {
            "text": str(message.get("text") or "Não recebi uma resposta do Jarvis.")[:20_000],
            "error": bool(message.get("error")),
        }
    finally:
        with _realtime_replies_lock:
            _realtime_replies.pop(request_id, None)


# Monitoramento do fluxo (2026-10-27): cada "Jarvis" ganha um id (`flow`) e cada etapa vira um
# `wake_event` para o Hub, que grava no log estruturado (evento `wake_flow`) — junto dos eventos do
# proprio Hub sobre a mesma fala (fim de fala, juncao, fila de fala, `voice_turn`). Nunca o texto falado.
_flow = {"id": None, "runnerId": None, "sessionId": SESSION}
# A seleção vem do Hub por `voice_cfg`; ela não é inferida pelo listener e não cai para `local`.
# O valor é copiado para cada flow no primeiro evento do wake, para uma troca de seleção durante a
# captura não mover silenciosamente a mesma fala para outro Runner.
_voice_target = {"runnerId": None, "sessionId": SESSION, "policy": "selected_runner_only"}
# Como terminou a ultima captura (preenchido por capture_with_hub).
_last_capture = {}


def new_flow_id(runner_id=None, session_id=None):
    _flow.update(id="wf" + os.urandom(6).hex(), runnerId=runner_id if runner_id is not None else _voice_target.get("runnerId"), sessionId=session_id or _voice_target.get("sessionId") or SESSION)
    return _flow["id"]


def clear_flow():
    _flow.update(id=None, runnerId=None, sessionId=SESSION)


def wake_log(ws, phase, **fields):
    explicit_flow = fields.pop("flowId", None)
    explicit_runner = fields.pop("runnerId", None)
    explicit_session = fields.pop("sessionId", None)
    flow_id = explicit_flow or _flow.get("id")
    runner_id = explicit_runner or _flow.get("runnerId")
    session_id = explicit_session or _flow.get("sessionId") or SESSION
    if flow_id == _flow.get("id") and flow_id and runner_id is None and phase in ("verify", "capturing", "window"):
        _flow["runnerId"] = _voice_target.get("runnerId")
        _flow["sessionId"] = _voice_target.get("sessionId") or SESSION
        runner_id = _flow.get("runnerId")
        session_id = _flow.get("sessionId") or SESSION
    _hub_send(ws, {"t": "wake_event", "phase": phase, "flow": flow_id, "flowId": flow_id,
                   "runnerId": runner_id, "sessionId": session_id, **fields})


def capture_with_hub(stream, ws, follow_up=False, no_speech_secs=6.0):
    """Grava mandando o audio ao Hub, que decide o fim da fala. Sem resposta do Hub em
    STREAM_READY_SECS (ou se ele falhar no meio), segue decidindo aqui pela pausa (END_SILENCE).
    Devolve (pcm, hub_ok, spoke): hub_ok = o Hub acompanhou a gravacao (e aceita o audio)."""
    sid = "wk" + os.urandom(8).hex()
    _rec.update(id=sid, spoke=True, reason="")
    for e in (_rec["ready"], _rec["end"], _rec["failed"]):
        e.clear()
    hub = _hub_send(ws, {"t": "voice_stream_open", "streamId": sid})
    t0 = time.time()
    frames, pending = [], []
    silent, spoke = 0, False
    end_frames = int(END_SILENCE * SR / FRAME)
    max_frames = int(MAX_UTTERANCE * SR / FRAME)
    no_speech_frames = int(no_speech_secs * SR / FRAME)
    interrupted = False
    for i in range(max_frames):
        if _expire_local_lease_if_needed() or not state.get("armed"):
            interrupted = True
            break
        block, _ = stream.read(FRAME)
        if follow_up and (state["speaking"] or state.get("conversationEnded")):
            # A resposta comecou a tocar: o que entrasse daqui em diante seria a voz do proprio Jarvis.
            interrupted = True
            break
        pcm = (block[:, 0] if block.ndim > 1 else block).copy()
        frames.append(pcm)
        if int(np.abs(pcm.astype(np.int32)).mean()) > 220:
            spoke, silent = True, 0
        elif spoke:
            silent += 1
        if hub:
            if _rec["failed"].is_set() or (not _rec["ready"].is_set() and time.time() - t0 > STREAM_READY_SECS):
                hub = False
                print("[wake] Hub nao acompanhou a gravacao -> fim da fala pela pausa", flush=True)
            else:
                pending.append(pcm)
                while _rec["ready"].is_set() and len(pending) >= STREAM_CHUNK_FRAMES:
                    part, pending = pending[:STREAM_CHUNK_FRAMES], pending[STREAM_CHUNK_FRAMES:]
                    _hub_send(ws, {"t": "voice_stream_chunk", "streamId": sid, "pcm": base64.b64encode(np.concatenate(part).tobytes()).decode("ascii")})
                if _rec["end"].is_set():
                    break
                continue
        if spoke and silent > end_frames:
            break
        if not spoke and i >= no_speech_frames:
            break
    _hub_send(ws, {"t": "voice_stream_close", "streamId": sid})
    hub_ok = _rec["ready"].is_set() and not _rec["failed"].is_set()
    by_hub_end = hub_ok and _rec["end"].is_set()
    if interrupted:
        end = "resposta_tocou"
    elif by_hub_end:
        end = _rec["reason"] or "hub"
        print(f"[wake] fim da fala pelo Hub ({end})", flush=True)
    elif len(frames) >= max_frames:
        end = "teto"
        print(f"[wake] teto de {MAX_UTTERANCE:.0f} s atingido", flush=True)
    elif spoke:
        end = "pausa_local"
    else:
        end = "sem_fala_local"
    _rec["id"] = None
    pcm_all = np.concatenate(frames) if frames else np.zeros(0, dtype=np.int16)
    if interrupted and not (by_hub_end and _rec["spoke"]):
        result_spoke = False
    else:
        result_spoke = _rec["spoke"] if by_hub_end else spoke
    _last_capture.clear()
    _last_capture.update(streamId=sid, end=end, stopAt=time.time(), recMs=round(pcm_all.size / SR * 1000))
    wake_log(ws, "capture", streamId=sid, followUp=follow_up, secs=round(pcm_all.size / SR, 1), end=end,
             hubOk=hub_ok, hubFailed=_rec["failed"].is_set(), spoke=bool(result_spoke),
             readyMs=int((_rec["readyAt"] - t0) * 1000) if _rec["ready"].is_set() and _rec.get("readyAt") else None)
    return pcm_all, hub_ok, result_spoke


def send_utterance(ws, pcm, hub_ok):
    """Registra para entrega; so o ACK do Hub confirma recebimento. Sem fallback sem identidade."""
    wav_path = pcm_to_wav(pcm)
    try:
        if GATE and identify_speaker(wav_path) is None:
            wake_log(ws, "rejected", reason="voz_nao_reconhecida")
            return False
        # Realtime é o caminho primário depois que o detector local já ouviu
        # "Jarvis". O áudio nunca é aberto para a nuvem antes deste ponto.
        # Sem chave/configuração ou se o transporte falhar, o contrato legado
        # de entrega ao Hub continua disponível como fallback operacional.
        realtime_configured = False
        try:
            from realtime import complete_turn, configured

            realtime_configured = bool(configured())
            if realtime_configured:
                wake_log(ws, "realtime_connect", configured=True, mode="realtime")
                realtime_started = time.time()
                result = complete_turn(pcm, tool_handler=lambda text: _realtime_hub_call(ws, text))
                wake_log(
                    ws,
                    "realtime_done",
                    inputChars=len(result.input_text),
                    outputChars=len(result.text),
                    audioMs=round(result.audio.size / 24_000 * 1000),
                    elapsedMs=round((time.time() - realtime_started) * 1000),
                    mode="realtime",
                )
                if result.audio.size:
                    # The command has already been executed when complete_turn returns. The response
                    # therefore goes back through the Hub's single TTS queue; playing it directly in
                    # this process would create a second queue and would bypass the selected device,
                    # barge-in and tts_played accounting.
                    audio_id = "ra" + os.urandom(10).hex()
                    pending_audio = {"event": threading.Event(), "ack": None, "status": None, "error": None}
                    with _realtime_replies_lock:
                        _realtime_audio_replies[audio_id] = pending_audio
                    try:
                        audio = pcm_wav_b64(result.audio)
                        sent = _hub_send(ws, {
                            "t": "realtime_audio",
                            "requestId": audio_id,
                            "audioId": audio_id,
                            "audio": audio,
                            "text": str(result.text or "")[:20_000],
                            "flowId": _flow.get("id"),
                            "runnerId": _flow.get("runnerId") or _voice_target.get("runnerId"),
                            "sessionId": _flow.get("sessionId") or _voice_target.get("sessionId") or SESSION,
                            "voiceMode": "realtime",
                        })
                        if not sent:
                            raise RuntimeError("Hub desconectado antes de enfileirar a resposta Realtime")
                        timeout = max(10.0, float(os.environ.get("JARVIS_REALTIME_AUDIO_TIMEOUT", "90")))
                        if not pending_audio["event"].wait(timeout):
                            raise RuntimeError("a fila central de TTS não confirmou a reprodução")
                        ack = pending_audio.get("ack") or {}
                        if ack.get("accepted") is not True:
                            error_code = str(ack.get("errorCode") or "tts_unavailable")
                            reason = str(ack.get("message") or "o Hub recusou o áudio Realtime")
                            wake_log(ws, "error", configured=True, errorCode=error_code, mode="realtime", reason=reason)
                            send_status()
                            return False
                        if pending_audio.get("status") != "completed":
                            wake_log(ws, "error", configured=True, errorCode="tts_unavailable", mode="realtime",
                                     reason=str(pending_audio.get("error") or "a fila central não reproduziu o áudio Realtime"))
                            send_status()
                            return False
                    except Exception as error:  # noqa: BLE001 - terminal TTS failure
                        print(f"[wake] Realtime respondeu, mas a fila central de áudio falhou: {error}", flush=True)
                        wake_log(ws, "error", configured=True, errorCode="tts_unavailable", mode="realtime",
                                 reason="fila central de TTS indisponível")
                        send_status()
                        return False
                    finally:
                        with _realtime_replies_lock:
                            _realtime_audio_replies.pop(audio_id, None)
                else:
                    wake_log(ws, "error", configured=True, errorCode="tts_unavailable", mode="realtime",
                             reason="Realtime retornou sem áudio")
                    send_status()
                    return False
                wake_log(ws, "done", mode="realtime", reason="resposta Realtime reproduzida")
                print("[wake] resposta Realtime concluída", flush=True)
                send_status()
                return True
            wake_log(ws, "realtime_fallback", configured=False, errorCode="realtime_not_configured", mode="local", reason="configuração ausente")
        except Exception as error:  # noqa: BLE001 - local fallback is intentional
            message = str(error).lower()
            error_code = "realtime_protocol" if any(token in message for token in ("protocol", "json", "evento inválido", "evento invalido", "session.updated")) else "realtime_network"
            print(f"[wake] Realtime indisponível; usando entrega local do Hub: {error}", flush=True)
            wake_log(ws, "realtime_fallback", configured=realtime_configured, errorCode=error_code, mode="local", reason="transporte Realtime indisponível")
        # Falha do acompanhamento/VAD nao implica que o endpoint de audio esteja indisponivel.
        # Enviar texto local sem ACK contornava o contrato de entrega e o portao do Hub.
        audio = flac_b64(pcm)
        if len(audio) > MAX_AUDIO_B64:
            raise RuntimeError("gravacao excede o limite de envio; divida o pedido em falas menores")
        message = {"t": "voice", "audio": audio, "ext": "flac", "speak": True, "sessionId": _flow.get("sessionId") or _voice_target.get("sessionId") or SESSION,
                   "runnerId": _flow.get("runnerId") or _voice_target.get("runnerId"), "flowId": _flow.get("id"), "voiceMode": "local",
                   "handsFree": False, "conversation": True, "vtid": _last_capture.get("streamId") or "wk" + os.urandom(8).hex(),
                   "endpointReason": _last_capture.get("end")}
        if _delivery is None:
            raise RuntimeError("fila de entrega nao inicializada")
        _delivery.put(message)
        _client_timings[message["vtid"]] = {"recMs": _last_capture.get("recMs", 0), "stopAt": _last_capture.get("stopAt", time.time()),
                                           "encodeMs": round((time.time() - _last_capture.get("stopAt", time.time())) * 1000)}
        while len(_client_timings) > 100:
            _client_timings.pop(next(iter(_client_timings)))
        _delivery.flush(lambda item: _hub_send(ws, item))
        print("[wake] fala registrada; aguardando confirmacao do Hub", flush=True)
        send_status()
        return True
    except Exception as e:
        print("[wake] fala nao enviada: " + str(e), flush=True)
        wake_log(ws, "send_failed", reason=str(e)[:200])
        chime(CHIME_MISS)
        return False
    finally:
        try:
            os.unlink(wav_path)
        except OSError:
            pass


def flac_b64(pcm: np.ndarray) -> str:
    import soundfile as sf

    buf = io.BytesIO()
    sf.write(buf, pcm, SR, format="FLAC", subtype="PCM_16")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def pcm_wav_b64(pcm: np.ndarray) -> str:
    """Codifica a resposta PCM do Realtime para a mesma carga WAV usada pela fila central."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24_000)
        w.writeframes(np.asarray(pcm, dtype=np.int16).tobytes())
    return base64.b64encode(buf.getvalue()).decode("ascii")


def pcm_to_wav(pcm: np.ndarray) -> str:
    path = os.path.join(tempfile.gettempdir(), f"jarvis_wake_{os.getpid()}_{os.urandom(8).hex()}.wav")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    return path


def identify_speaker(wav_path: str):
    """Best-effort local speaker id; returns the enrolled name (or None). Never raises.

    Cheap when no one is enrolled (voiceprints.identify short-circuits before loading
    torch), so this is zero-overhead until the user enrolls a voice.
    """
    try:
        from voiceprints import identify
        return identify(wav_path).get("name")
    except Exception as e:
        print("[wake] speaker-id skipped:", e, flush=True)
        return None


# ----------------------------- disparos: confirmacao + registro -------------------------
_verify = {"id": None, "event": threading.Event(), "result": None}


def _verify_event(m):
    if m.get("id") and m.get("id") == _verify["id"]:
        _verify["result"] = m
        _verify["event"].set()


def wav_b64(pcm: np.ndarray) -> str:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.astype(np.int16).tobytes())
    return base64.b64encode(buf.getvalue()).decode("ascii")


def verify_wake(stream, ws, clip: np.ndarray, force: bool = False):
    """Confirma o trecho pelo STT local do Hub.

    No modo custom_stt esta chamada e o proprio detector: por isso ignora VERIFY=off e usa um prazo
    maior para o modelo local. No modo rapido preserva o comportamento configurado anteriormente.
    """
    custom = WAKE_MODE == "custom_stt"
    if VERIFY == "off" and not force and not custom:
        return "desligado", "", 0
    vid = "wv" + os.urandom(6).hex()
    _verify.update(id=vid, result=None)
    _verify["event"].clear()
    t0 = time.time()
    if not _hub_send(ws, {"t": "wake_verify", "id": vid, "audio": wav_b64(clip)}):
        _verify["id"] = None
        return "sem_hub", "", 0
    deadline = t0 + (CUSTOM_VERIFY_TIMEOUT if custom or force else VERIFY_TIMEOUT)
    while not _verify["event"].is_set() and time.time() < deadline:
        if _expire_local_lease_if_needed() or not state.get("armed"):
            _verify["id"] = None
            return "desarmado", "", int((time.time() - t0) * 1000)
        try:
            stream.read(FRAME)  # o microfone segue fluindo; o que entra antes do bipe nao e o pedido
        except Exception:
            break
    _verify["id"] = None
    ms = int((time.time() - t0) * 1000)
    result = _verify["result"]
    if result is None:
        return "sem_resposta", "", ms
    if result.get("error"):
        return "erro", "", ms
    text = str(result.get("text") or "")
    return ("aceito" if heard_wake_word(text, WAKE_NAME, WAKE_PHRASE, WAKE_MODE) else "recusado"), text, ms


def custom_vad_score(vad, frame: np.ndarray) -> float:
    """Silero VAD para o modo de frase livre; energia e apenas um fallback de driver/modelo."""
    try:
        return float(vad.predict(frame, frame_size=640))
    except Exception:
        return 1.0 if _peak(frame) > 220 else 0.0


def reset_custom_vad(vad) -> None:
    if vad is None:
        return
    try:
        vad.reset_states()
        vad.prediction_buffer.clear()
    except Exception:
        pass


def save_clip(clip: np.ndarray, meta: dict):
    """3a camada: guarda o trecho do disparo + o que se sabe dele. So nesta maquina; some em CLIP_DAYS."""
    if CLIP_DAYS <= 0:
        return None
    try:
        folder = os.path.join(CLIP_DIR, time.strftime("%Y%m%d"))
        os.makedirs(folder, exist_ok=True)
        base = os.path.join(folder, time.strftime("%H%M%S") + "_" + (meta.get("flow") or os.urandom(4).hex()))
        with wave.open(base + ".wav", "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(SR)
            w.writeframes(clip.astype(np.int16).tobytes())
        with open(base + ".json", "w", encoding="utf-8") as fh:
            json.dump(meta, fh, ensure_ascii=False)
        return base
    except Exception as e:  # noqa: BLE001 - registro e acessorio; nunca derruba a escuta
        print("[wake] nao consegui guardar o disparo: " + str(e), flush=True)
        return None


def update_clip(base, **fields):
    if not base:
        return
    try:
        with open(base + ".json", "r", encoding="utf-8") as fh:
            meta = json.load(fh)
        meta.update(fields)
        with open(base + ".json", "w", encoding="utf-8") as fh:
            json.dump(meta, fh, ensure_ascii=False)
    except Exception as e:  # noqa: BLE001
        print("[wake] nao consegui atualizar o disparo: " + str(e), flush=True)


def prune_clips(now: float | None = None):
    """Apaga pastas de dia mais velhas que CLIP_DAYS e, se passar do teto, os disparos mais antigos."""
    if not os.path.isdir(CLIP_DIR):
        return
    now = time.time() if now is None else now
    try:
        days = sorted(d for d in os.listdir(CLIP_DIR) if re.fullmatch(r"\d{8}", d))
        for d in days:
            try:
                age = now - time.mktime(time.strptime(d, "%Y%m%d"))
            except ValueError:
                continue
            if CLIP_DAYS <= 0 or age > (CLIP_DAYS + 1) * 86400:
                for name in os.listdir(os.path.join(CLIP_DIR, d)):
                    os.unlink(os.path.join(CLIP_DIR, d, name))
                os.rmdir(os.path.join(CLIP_DIR, d))
        files = sorted(
            os.path.join(CLIP_DIR, d, n)
            for d in os.listdir(CLIP_DIR) if os.path.isdir(os.path.join(CLIP_DIR, d))
            for n in os.listdir(os.path.join(CLIP_DIR, d)) if n.endswith(".wav")
        )
        for wav_path in files[: max(0, len(files) - CLIP_MAX_FILES)]:
            for path in (wav_path, wav_path[:-4] + ".json"):
                try:
                    os.unlink(path)
                except OSError:
                    pass
    except Exception as e:  # noqa: BLE001
        print("[wake] limpeza dos disparos falhou: " + str(e), flush=True)


# ----------------------------- main loop -----------------------------------
_cycle_err = {"sig": None, "count": 0, "at": 0.0}
_MEMORY_ERROR_LIMIT = 3
_MEMORY_ERROR_WINDOW = 30.0


def report_cycle_error(e: BaseException):
    """Antes: `print(f"...: {e}")` — com excecao de mensagem vazia saiam MILHARES de linhas
    "erro no ciclo de deteccao (seguindo): " sem nada depois (wake.log, 19-20/10). Agora: tipo,
    mensagem e onde; a mesma falha repetida vira um resumo por minuto."""
    tb = traceback.extract_tb(e.__traceback__)
    where = f"{os.path.basename(tb[-1].filename)}:{tb[-1].lineno} em {tb[-1].name}" if tb else "?"
    sig = (type(e).__name__, str(e).strip()[:200] or "(sem mensagem)", where)
    now = time.time()
    if isinstance(e, MemoryError):
        # MemoryError dentro do espectrograma deixa o estado interno do openWakeWord
        # inconsistente. Continuar no mesmo processo preserva a UI como "ouvindo",
        # mas nenhum quadro volta a ser detectado; o supervisor consegue recuperar
        # isso com um processo limpo.
        if _cycle_err["sig"] == sig and now - _cycle_err["at"] <= _MEMORY_ERROR_WINDOW:
            _cycle_err["count"] += 1
        else:
            _cycle_err.update(sig=sig, count=1, at=now)
        if _cycle_err["count"] == 1:
            print(f"[wake] erro no detector (seguindo por enquanto): {sig[0]}: {sig[1]} [{sig[2]}]", flush=True)
        if _cycle_err["count"] >= _MEMORY_ERROR_LIMIT:
            print(f"[wake] detector sem memória {_cycle_err['count']}x em {int(_MEMORY_ERROR_WINDOW)} s; reiniciando o listener", flush=True)
            try:
                set_mic("error", error="detector de wake word sem memória; reiniciando o listener", device=current["name"])
            except Exception:
                pass
            raise SystemExit(5)
        return
    if sig != _cycle_err["sig"]:
        if _cycle_err["count"]:
            print(f"[wake] (o erro anterior repetiu mais {_cycle_err['count']}x)", flush=True)
        _cycle_err.update(sig=sig, count=0, at=now)
        print(f"[wake] erro no ciclo de deteccao (seguindo): {sig[0]}: {sig[1]} [{sig[2]}]", flush=True)
        return
    _cycle_err["count"] += 1
    if now - _cycle_err["at"] >= 60:
        print(f"[wake] mesmo erro mais {_cycle_err['count']}x no ultimo minuto: {sig[0]}: {sig[1]} [{sig[2]}]", flush=True)
        _cycle_err.update(count=0, at=now)


def follow_ups(stream, ws, hub_ok):
    """Continua ouvindo depois de um pedido: o que vier logo depois vai como continuacao dele."""
    follow, stop = 0, "desligado" if not FOLLOW_UP else ("hub_sem_gravacao" if not hub_ok else "")
    while not stop:
        if follow >= MAX_FOLLOW_UPS:
            stop = "limite"
        elif state["speaking"]:
            stop = "resposta_tocou"
        elif not state["armed"]:
            stop = "desarmado"
        elif state.get("conversationEnded"):
            stop = "conversa_encerrada"
        if stop:
            break
        pcm, hub_ok, spoke = capture_with_hub(stream, ws, follow_up=True)
        if not spoke or pcm.size < SR // 2:
            # ninguem falou (ou a resposta comecou a tocar): volta a esperar o "Jarvis"
            stop = "resposta_tocou" if _last_capture.get("end") == "resposta_tocou" else "silencio"
            break
        chime(CHIME_GOT, stream)
        print(f"[wake] continuacao {follow + 1}", flush=True)
        if not send_utterance(ws, pcm, hub_ok):
            stop = "recusada"
            break
        follow += 1
        if not hub_ok:
            stop = "hub_sem_gravacao"
    wake_log(ws, "follow_end", follows=follow, reason=stop)


def listen_and_send(stream, ws):
    """Depois do "Jarvis": sinal, grava, manda ao Realtime e segue ouvindo continuacoes."""
    state["conversationEnded"] = False
    chime(CHIME_LISTEN, stream)
    pcm, hub_ok, spoke = capture_with_hub(stream, ws)
    if not state.get("armed"):
        wake_log(ws, "capture_cancelled", reason="desarmado")
        return False
    if not spoke or pcm.size < SR // 2:  # ninguem falou / < 0.5 s -> ruido
        chime(CHIME_MISS)
        wake_log(ws, "miss", secs=round(pcm.size / SR, 1))
        return False
    chime(CHIME_GOT, stream)
    if not send_utterance(ws, pcm, hub_ok):
        return True
    follow_ups(stream, ws, hub_ok)
    return True


def run_window(stream, ws, w):
    """Janela de resposta: escuta sem repetir "Jarvis"; a fala vai para a sessao que acabou de falar (o Hub
    sabe qual e: a que tem a vez). Sem fala, fecha a janela e a fila segue."""
    new_flow_id(w.get("runnerId") or None, w.get("sessionId") or SESSION)
    wake_log(ws, "window", reason="aberta")
    chime(CHIME_WINDOW, stream)
    pcm, hub_ok, spoke = capture_with_hub(stream, ws, follow_up=True, no_speech_secs=WINDOW_SECS)
    if not state.get("armed"):
        close_window(ws, w, "desarmado")
        return
    end = _last_capture.get("end") or ""
    if not spoke or pcm.size < SR // 2:
        if end == "resposta_tocou":
            # Outra fala da mesma sessao comecou a tocar: a janela dela abre de novo depois.
            wake_log(ws, "window_end", reason="resposta_tocou")
        else:
            close_window(ws, w, "silencio")
        return
    chime(CHIME_GOT, stream)
    if send_utterance(ws, pcm, hub_ok):
        follow_ups(stream, ws, hub_ok)
    else:
        close_window(ws, w, "recusada")


def main():
    global _delivery, _devices, _device_change, _wake_model_change
    from openwakeword.model import Model

    clean_processing_audio(tempfile.gettempdir())
    _delivery = DeliveryJournal(os.path.join(os.environ.get("JARVIS_HOME") or os.path.expanduser("~"), ".jarvis", "voice-listener-delivery.json"))
    try:
        _devices = _device_catalog()
    except Exception as error:
        print("[wake] nao consegui listar dispositivos: " + str(error), flush=True)

    model = None
    custom_vad = None
    key = None
    if WAKE_MODE == "custom_stt":
        from openwakeword import VAD
        custom_vad = VAD()
        print(f"[wake] listening for custom phrase '{wake_phrase()}' (STT local, vad {VAD_THRESHOLD or '0.5'}, "
              f"confirmacao {CUSTOM_VERIFY_TIMEOUT:g}s) — say '{wake_phrase()}'", flush=True)
    else:
        kwargs = {"inference_framework": "onnx"}
        if VAD_THRESHOLD > 0:
            kwargs["vad_threshold"] = VAD_THRESHOLD  # 1a camada: so dispara com voz humana (Silero)
        model = Model(wakeword_models=[WAKE_FILE] if WAKE_FILE else [WAKE_NAME], **kwargs)
        key = next(iter(model.models.keys()))
        print(f"[wake] listening for '{key}' ({wake_phrase()} ; threshold {THRESHOLD}, vad {VAD_THRESHOLD or 'off'}, confirmacao {VERIFY}, "
              f"disparos guardados {CLIP_DAYS:g} dias) — say '{wake_phrase()}'", flush=True)
    prune_clips()
    last_prune = time.time()
    preroll = deque(maxlen=PREROLL_FRAMES)
    custom_segment = []
    custom_silence = 0
    custom_speech_frames = 0
    custom_cooldown_until = 0.0

    ws = start_ws()
    stream = open_mic()
    silent_limit = max(1, int(SILENT_SECS * SR / FRAME))
    reprobe = int(60 * SR / FRAME)  # sem saida, tenta achar microfone com sinal de novo a cada minuto
    dead = 0
    try:
        while True:
            if _wake_model_change:
                # O supervisor do listener relê ~/.jarvis/voice-cfg.json ao relançar. Sair aqui evita
                # manter dois detectores ONNX vivos e deixa a troca de modelo atômica para o usuário.
                requested = _wake_model_change
                _wake_model_change = None
                print(f"[wake] reiniciando para '{wake_phrase(requested.get('model'), requested.get('mode'), requested.get('phrase'))}'", flush=True)
                raise SystemExit(0)
            if _device_change:
                _device_change = False
                stream.close()
                stream = open_mic()
                custom_segment.clear()
                custom_silence = 0
                custom_speech_frames = 0
                reset_custom_vad(custom_vad)
            try:
                block, _ = stream.read(FRAME)
            except Exception as e:  # microfone sumiu (fone desconectado, troca de dispositivo padrao)
                set_mic("error", error=f"leitura do microfone falhou: {str(e).splitlines()[0][:200]}")
                try:
                    stream.close()
                except Exception:
                    pass
                stream = open_mic()
                dead = 0
                continue
            frame = block[:, 0] if block.ndim > 1 else block
            preroll.append(frame.copy())
            if time.time() - last_prune > 6 * 3600:
                prune_clips()
                last_prune = time.time()
            # Reserva aberta na thread de busca: assume se o atual continua mudo; senao, descarta.
            ready = take_fallback()
            if ready is not None:
                (alt_idx, alt_name), new = ready
                if mic["status"] == "silent":
                    old_name = current["name"]
                    try:
                        stream.close()
                    except Exception:
                        pass
                    stream = new
                    current.update(idx=alt_idx, name=alt_name)
                    set_mic("ok", device=f"{alt_name} (reserva: {old_name} sem som)"[:120])
                    dead = 0
                    continue
                try:
                    new.close()
                except Exception:
                    pass
            # Microfone que abre mas entrega silencio digital: antes passava por "ok" para sempre.
            if _peak(frame) <= SILENT_PEAK:
                dead += 1
                if dead == silent_limit or (dead > silent_limit and (dead - silent_limit) % reprobe == 0):
                    report_silence()
                    start_fallback()
            else:
                if mic["status"] == "silent":
                    set_mic("ok", device=current["name"])
                dead = 0
            if not state["armed"]:
                custom_segment.clear()
                custom_silence = 0
                custom_speech_frames = 0
                reset_custom_vad(custom_vad)
                w = take_window()
                if w:
                    close_window(ws, w, "desarmado")  # sem microfone: a fila nao pode ficar esperando
                continue
            # Um erro num ciclo (transcricao, rede, speaker-id) nao pode derrubar o listener inteiro.
            try:
                if not state["speaking"]:
                    w = take_window()
                    if w:
                        if time.time() - w["at"] > WINDOW_STALE_SECS:
                            close_window(ws, w, "atrasada")
                        else:
                            run_window(stream, ws, w)
                            clear_flow()
                            if model is not None:
                                model.reset()
                            reset_custom_vad(custom_vad)
                        continue
                elif not BARGE_IN:
                    continue
                if WAKE_MODE == "custom_stt":
                    # Frase livre não tem um ONNX universal. O VAD fecha pequenos trechos de fala;
                    # somente esses trechos passam pelo STT local para comparar a frase configurada.
                    if state["speaking"]:
                        custom_segment.clear()
                        custom_silence = 0
                        custom_speech_frames = 0
                        reset_custom_vad(custom_vad)
                        continue
                    vad_score = custom_vad_score(custom_vad, frame)
                    voiced = vad_score >= (VAD_THRESHOLD if VAD_THRESHOLD > 0 else 0.5)
                    if custom_segment or voiced:
                        custom_segment.append(frame.copy())
                        if voiced:
                            custom_silence = 0
                            custom_speech_frames += 1
                        else:
                            custom_silence += 1
                        segment_secs = len(custom_segment) * FRAME / SR
                        ended = custom_silence >= int(CUSTOM_END_SILENCE * SR / FRAME) or segment_secs >= CUSTOM_MAX_SECS
                        if ended and custom_speech_frames * FRAME / SR >= 0.25:
                            clip = np.concatenate(custom_segment)
                            new_flow_id()
                            verdict, heard, verify_ms = verify_wake(stream, ws, clip, force=True)
                            clip_base = save_clip(clip, {
                                "flow": _flow["id"], "at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                                "device": current.get("name") or "", "mode": WAKE_MODE,
                                "phrase": WAKE_PHRASE, "verify": "custom_stt", "verdict": verdict,
                                "heard": heard, "verifyMs": verify_ms,
                            })
                            wake_log(ws, "verify", reason=verdict, sttMs=verify_ms, chars=len(heard), mode=WAKE_MODE)
                            if verdict == "aceito":
                                print(f"[wake] custom phrase detected ({verify_ms} ms) -> capturing", flush=True)
                                chime(CHIME_GOT if custom_phrase_has_command(heard, WAKE_PHRASE) else CHIME_LISTEN, stream)
                                if custom_phrase_has_command(heard, WAKE_PHRASE):
                                    spoke_after = send_utterance(ws, clip, False)
                                    if spoke_after:
                                        follow_ups(stream, ws, False)
                                else:
                                    spoke_after = listen_and_send(stream, ws)
                                update_clip(clip_base, spokeAfter=bool(spoke_after))
                            else:
                                print(f"[wake] custom phrase recusada (score VAD {vad_score:.2f}): {heard or verdict}", flush=True)
                            custom_cooldown_until = time.time() + CUSTOM_COOLDOWN_SECS
                            custom_segment.clear()
                            custom_silence = 0
                            custom_speech_frames = 0
                            reset_custom_vad(custom_vad)
                            clear_flow()
                        continue
                    if time.time() < custom_cooldown_until:
                        continue
                    continue
                scores = model.predict(frame)
                score = scores.get(key, 0.0)
                barge = state["speaking"]
                if score < (BARGE_THRESHOLD if barge else THRESHOLD):
                    continue
                new_flow_id()
                if barge:
                    # "Jarvis" no meio da fala: cala ja e avisa o Hub, que segura a vez da sessao
                    # que falava; o que o dono disser vai para ela (RN-O7).
                    print(f"[wake] barge-in (score {score:.2f}) -> parando a fala", flush=True)
                    stop_playback()
                    _hub_send(ws, {"t": "wake_barge_in"})
                    wake_log(ws, "barge_in", score=round(float(score), 3))
                    deadline = time.time() + 2.0
                    while state["speaking"] and time.time() < deadline:
                        time.sleep(0.05)
                    n = stream.read_available
                    if n > 0:
                        stream.read(n)  # o que entrou enquanto a fala parava e a voz do proprio Jarvis
                    clip_base = None
                else:
                    clip = np.concatenate(list(preroll)) if preroll else frame.copy()
                    verdict, heard, verify_ms = verify_wake(stream, ws, clip)
                    clip_base = save_clip(clip, {
                        "flow": _flow["id"], "at": time.strftime("%Y-%m-%dT%H:%M:%S"), "score": round(float(score), 3),
                        "device": current.get("name") or "", "vad": VAD_THRESHOLD, "verify": VERIFY,
                        "verdict": verdict, "heard": heard, "verifyMs": verify_ms,
                    })
                    wake_log(ws, "verify", reason=verdict, sttMs=verify_ms, chars=len(heard), score=round(float(score), 3))
                    if verdict == "recusado" and VERIFY == "enforce":
                        # Disparo sem "Jarvis" no trecho: cancela calado, sem bipe (como a Alexa).
                        print(f"[wake] disparo descartado (score {score:.2f}): nao ouvi 'Jarvis'", flush=True)
                        preroll.clear()
                        if model is not None:
                            model.reset()
                        reset_custom_vad(custom_vad)
                        clear_flow()
                        continue
                    print(f"[wake] detected (score {score:.2f}, confirmacao {verdict}) -> capturing", flush=True)
                wake_log(ws, "capturing", score=round(float(score), 3), device=(current.get("name") or "")[:60])
                if model is not None:
                    model.reset()
                reset_custom_vad(custom_vad)
                spoke_after = listen_and_send(stream, ws)
                update_clip(clip_base, spokeAfter=bool(spoke_after))
                preroll.clear()
                clear_flow()
                if model is not None:
                    model.reset()
                reset_custom_vad(custom_vad)
            except Exception as e:
                report_cycle_error(e)
                # Um MemoryError no meio de model.predict (visto no wake.log, em
                # _streaming_melspectrogram) deixa o buffer de espectrograma sem os quadros que
                # falharam: o detector passa a ver audio "emendado". Limpa o estado e recomeca do zero.
                try:
                    if model is not None:
                        model.reset()
                    reset_custom_vad(custom_vad)
                except Exception:
                    pass
    except KeyboardInterrupt:
        pass
    finally:
        try:
            stream.stop()
            stream.close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
