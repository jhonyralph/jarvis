"""Fila do serviço de transcrição (V0, 2026-12-02): transcrição final na frente das gravações,
pedaços de áudio pendentes analisados de uma vez e parcial só sobre o fim da gravação.

Roda sem modelo e sem GPU (modelo e detector de voz são falsos):
    python -m unittest services/voice/test_whisper_service_queue.py
Precisa das dependências do serviço instaladas (numpy, faster-whisper); sem elas, pula.
"""
from __future__ import annotations

import base64
import json
import os
import queue
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import numpy as np
    import whisper_service as ws
except Exception as e:  # noqa: BLE001 - máquina sem as dependências de voz
    ws = None
    _skip = str(e)


def _pcm(ms: int) -> str:
    """Áudio PCM int16 16 kHz em base64 (valor constante: o detector é falso, o conteúdo não importa)."""
    return base64.b64encode((np.ones(16 * ms, dtype=np.int16) * 1000).tobytes()).decode("ascii")


class _Seg:
    def __init__(self, text):
        self.text, self.start, self.end, self.avg_logprob = text, 0.0, 1.0, -0.2


class _Info:
    language, duration, duration_after_vad = "pt", 2.0, 1.5


class _Model:
    """Modelo falso: registra cada chamada (tamanho do áudio e argumentos)."""
    def __init__(self):
        self.calls = []

    def transcribe(self, audio, **kw):
        self.calls.append({"samples": len(audio) if not isinstance(audio, str) else None, **kw})
        return iter([_Seg("ok")]), _Info()


def _speech_vad(chunk):
    """Detector falso: tudo é fala."""
    return np.ones(len(chunk) // ws._VAD_WINDOW, dtype=np.float32)


@unittest.skipIf(ws is None, "dependências do serviço ausentes" if ws is None else "")
class WhisperQueueTest(unittest.TestCase):
    def setUp(self):
        ws._streams.clear()
        self.out = []
        self._p = [patch.object(ws, "_emit", side_effect=self.out.append), patch.object(ws, "_vad", return_value=_speech_vad)]
        for p in self._p:
            p.start()

    def tearDown(self):
        for p in self._p:
            p.stop()
        ws._streams.clear()

    def test_final_transcription_jumps_ahead_of_recordings(self):
        backlog = [
            {"op": "stream_open", "sid": "s1"}, {"op": "stream_audio", "sid": "s1", "pcm": _pcm(240)},
            {"id": 7, "path": "x.flac"}, {"op": "stream_audio", "sid": "s1", "pcm": _pcm(240)},
        ]
        kind, items = ws._next_batch(backlog)
        self.assertEqual((kind, items[0]["id"]), ("transcribe", 7))
        kind, items = ws._next_batch(backlog)
        self.assertEqual(kind, "streams")
        self.assertEqual([r["op"] for r in items], ["stream_open", "stream_audio", "stream_audio"])
        self.assertEqual(backlog, [])

    def test_pending_chunks_are_analysed_once(self):
        model = _Model()
        ops = [{"op": "stream_open", "sid": "s1"}] + [{"op": "stream_audio", "sid": "s1", "pcm": _pcm(240)} for _ in range(10)]
        ws._handle_streams(model, ops)
        vads = [o for o in self.out if o.get("event") == "vad"]
        self.assertEqual(len(vads), 1, "dez pedaços pendentes = uma análise")
        self.assertEqual(vads[0]["durMs"], 2400)
        self.assertLessEqual(len(model.calls), 1, "no máximo uma parcial por lote")

    def test_speech_is_counted_even_when_the_backlog_exceeds_the_silence_window(self):
        ops = [{"op": "stream_open", "sid": "s1"}] + [{"op": "stream_audio", "sid": "s1", "pcm": _pcm(1000)} for _ in range(12)]
        ws._handle_streams(_Model(), ops)
        vad = [o for o in self.out if o.get("event") == "vad"][-1]
        self.assertGreaterEqual(vad["speechMs"], 11900, "12 s de fala acumulada não podem virar 8 s")

    def test_recording_closed_in_the_same_batch_is_not_analysed(self):
        model = _Model()
        ws._handle_streams(model, [{"op": "stream_open", "sid": "s1"}, {"op": "stream_audio", "sid": "s1", "pcm": _pcm(2000)}, {"op": "stream_close", "sid": "s1"}])
        self.assertEqual(self.out, [])
        self.assertEqual(model.calls, [])

    def test_partial_transcribes_only_the_tail_in_a_single_pass(self):
        model = _Model()
        st = ws._Stream("s1", "pt", [], None)
        st.buf = np.zeros(16000 * 60, dtype=np.float32)
        ws._stream_partial(model, st, True)
        self.assertEqual(model.calls[0]["samples"], ws._PARTIAL_WINDOW)
        self.assertEqual(model.calls[0]["temperature"], 0.0)
        self.assertEqual(st.partial_at, 16000 * 60)

    def test_serve_answers_the_final_transcription_before_the_recording_backlog(self):
        model = _Model()
        q: "queue.Queue" = queue.Queue()
        lines = [{"op": "stream_open", "sid": "s1"}] + [{"op": "stream_audio", "sid": "s1", "pcm": _pcm(240)} for _ in range(20)]
        lines += [{"id": 1, "path": "x.flac", "lang": "pt"}]
        for line in lines:
            q.put(json.dumps(line))
        q.put("{nao e json")
        q.put(None)
        ws._serve_queue(model, q)
        first = self.out[0]
        self.assertEqual((first.get("id"), first.get("text")), (1, "ok"))
        self.assertEqual(first["audioMs"], 2000)
        self.assertEqual(model.calls[0]["temperature"], 0.0)
        self.assertTrue(model.calls[0]["vad_filter"])
        self.assertEqual(len([o for o in self.out if o.get("event") == "vad"]), 1)
        self.assertTrue(any(o.get("id") is None and "invalida" in str(o.get("error")) for o in self.out))


if __name__ == "__main__":
    unittest.main()
