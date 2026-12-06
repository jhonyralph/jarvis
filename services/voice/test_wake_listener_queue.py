"""Listener na fila de fala do Hub (VOZ-01 F1, passo 5): "terminei", interrupcao e janela de resposta.

Roda sem microfone e sem alto-falante (som, captura e Hub sao falsos):
    python -m unittest services/voice/test_wake_listener_queue.py
Precisa das dependencias do listener instaladas (numpy, sounddevice, faster-whisper); sem elas, pula.
"""
from __future__ import annotations

import base64
import io
import json
import os
import sys
import threading
import unittest
import tempfile
from unittest.mock import patch
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import numpy as np
    import wake_listener as wl
except Exception as e:  # noqa: BLE001 - maquina sem as dependencias de voz
    wl = None
    _skip = str(e)


def _wav_b64(ms=50):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(np.zeros(16 * ms, dtype=np.int16).tobytes())
    return base64.b64encode(buf.getvalue()).decode("ascii")


class FakeSocket:
    def __init__(self):
        self.sent = []

    def send(self, raw):
        self.sent.append(json.loads(raw))


class FakeHub:
    """O `ws` que o main() passa adiante: um objeto com `.ws`."""

    def __init__(self):
        self.ws = FakeSocket()


class FakeSound:
    def __init__(self, on_play=None):
        self.played = 0
        self.stopped = 0
        self.on_play = on_play

    def play(self, *_a, **_k):
        self.played += 1
        if self.on_play:
            self.on_play()

    def wait(self):
        pass

    def stop(self):
        self.stopped += 1


@unittest.skipIf(wl is None, "dependencias do listener ausentes")
class ListenerQueueTest(unittest.TestCase):
    def setUp(self):
        self.socket = FakeSocket()
        wl._ws_holder["ws"] = self.socket
        wl._stopped_rids.clear()
        wl._realtime_audio_replies.clear()
        wl._play.update(qid=None, rid=None, cut=False)
        wl._window["pending"] = None
        while not wl._play_q.empty():
            wl._play_q.get_nowait()
        self.sound = FakeSound()
        self._orig = {k: getattr(wl, k) for k in ("sd", "time", "chime", "capture_with_hub", "send_utterance", "follow_ups")}
        wl.sd = self.sound
        wl.chime = lambda *a, **k: None

        class _T:  # sem a pausa de 0,4 s depois de tocar
            time = staticmethod(__import__("time").time)

            @staticmethod
            def sleep(_s):
                pass

        wl.time = _T

    def tearDown(self):
        for k, v in self._orig.items():
            setattr(wl, k, v)
        wl._ws_holder["ws"] = None

    def acks(self):
        return [m["qid"] for m in self.socket.sent if m["t"] == "tts_played"]

    def test_avisa_terminei_ao_acabar_de_tocar(self):
        wl.play_one({"audio": _wav_b64(), "qid": "q1", "rid": "r1"})
        self.assertEqual(self.sound.played, 1)
        self.assertEqual(self.acks(), ["q1"])
        self.assertFalse(wl.state["speaking"])
        self.assertEqual([m["t"] for m in self.socket.sent], ["tts_started", "tts_played", "wake_status"])

    def test_saida_indisponivel_libera_fila_sem_sucesso_falso(self):
        def broken():
            raise RuntimeError("output unavailable")
        self.sound.on_play = broken
        wl.play_one({"audio": _wav_b64(), "qid": "q1", "rid": "r1"})
        receipts = [m for m in self.socket.sent if m["t"] == "tts_played"]
        self.assertEqual(receipts[0]["status"], "error")
        self.assertFalse([m for m in self.socket.sent if m["t"] == "tts_started"])
        self.assertFalse(wl.state["speaking"])
        self.sound.on_play = None
        wl.play_one({"audio": _wav_b64(), "qid": "q2", "rid": "r2"})
        self.assertEqual([m for m in self.socket.sent if m["t"] == "tts_played"][-1]["status"], "completed")

    def test_fala_interrompida_nao_avisa_e_o_resto_dela_nao_toca(self):
        # A interrupcao chega enquanto a fala toca (barge-in ou tts_stop do Hub).
        self.sound.on_play = wl.stop_playback
        wl.play_one({"audio": _wav_b64(), "qid": "q1", "rid": "r1"})
        self.assertEqual(self.acks(), [], "interrompida: o Hub ja seguiu, nao precisa do terminei")
        self.sound.on_play = None
        # Proximo trecho da MESMA resposta: nao toca, mas libera a fila do Hub.
        wl.play_one({"audio": _wav_b64(), "qid": "q2", "rid": "r1"})
        self.assertEqual(self.sound.played, 1)
        self.assertEqual(self.acks(), ["q2"])
        # Outra resposta toca normalmente.
        wl.play_one({"audio": _wav_b64(), "qid": "q3", "rid": "r2"})
        self.assertEqual(self.sound.played, 2)
        self.assertEqual(self.acks(), ["q2", "q3"])

    def test_parar_descarta_as_falas_pendentes(self):
        wl._play_q.put({"audio": _wav_b64(), "qid": "q9", "rid": "r9"})
        wl.stop_playback()
        self.assertTrue(wl._play_q.empty())
        self.assertIn("r9", wl._stopped_rids)
        self.assertEqual(self.sound.stopped, 1)

    def test_encerrar_conversa_nao_reabre_captura(self):
        prior = dict(wl.state)
        try:
            wl.state.update(conversationEnded=True, speaking=False, armed=True)
            with patch.object(wl, "FOLLOW_UP", True), patch.object(wl, "capture_with_hub", side_effect=AssertionError("capture reopened")):
                self._orig["follow_ups"](object(), FakeHub(), True)
        finally:
            wl.state.clear()
            wl.state.update(prior)

    def test_lease_expirada_localmente_desarma_o_listener(self):
        prior_state = dict(wl.state)
        prior_lease = wl._lease_snapshot()
        try:
            wl.state.update(armed=True, hubEnabled=True)
            wl._set_lease("lease-expirada", 7, "active", __import__("time").time() - 1)
            self.assertTrue(wl._expire_local_lease_if_needed())
            self.assertIsNone(wl._lease_snapshot()["leaseId"])
            self.assertFalse(wl.state["armed"])
            self.assertFalse(wl._expire_local_lease_if_needed())
        finally:
            with wl._voice_lease_lock:
                wl._voice_lease.update(prior_lease)
            wl.state.clear()
            wl.state.update(prior_state)

    def test_captura_para_no_primeiro_frame_depois_do_fencing(self):
        class Stream:
            def __init__(self):
                self.reads = 0

            def read(self, _frames):
                self.reads += 1
                return np.zeros((wl.FRAME, 1), dtype=np.int16), None

        stream = Stream()
        with patch.object(wl, "_expire_local_lease_if_needed", return_value=True), patch.object(wl, "_hub_send", return_value=True):
            pcm, hub_ok, spoke = wl.capture_with_hub(stream, FakeHub())
        self.assertEqual(stream.reads, 0)
        self.assertEqual(pcm.size, 0)
        self.assertFalse(hub_ok)
        self.assertFalse(spoke)

    def test_captura_offline_fica_no_journal_e_temporario_e_removido(self):
        from delivery import DeliveryJournal
        with tempfile.TemporaryDirectory(prefix="jarvis-capture-test-") as directory:
            journal = DeliveryJournal(os.path.join(directory, "journal.json"))
            journal.configure({"mode": "until_done", "days": 7, "deviceMb": 50})
            path = os.path.join(directory, "capture.wav")
            with open(path, "wb") as f:
                f.write(b"test")
            # Este caso valida deliberadamente o journal legado quando o Realtime está desligado
            # ou indisponível; não deve depender de uma chave OPENAI_API_KEY herdada do ambiente.
            with patch.dict(os.environ, {"JARVIS_REALTIME": "0"}), patch.object(wl, "_delivery", journal), patch.object(wl, "GATE", False), patch.object(wl, "pcm_to_wav", return_value=path), patch.object(wl, "flac_b64", return_value="YWJj"), patch.object(wl, "_hub_send", return_value=False):
                self.assertTrue(self._orig["send_utterance"](FakeHub(), np.ones(wl.SR, dtype=np.int16), False))
            self.assertFalse(os.path.exists(path))
            self.assertEqual(journal.status()["pending"], 1)
            sent = []
            journal.flush(lambda msg: sent.append(msg) or True)
            self.assertEqual(sent[0]["t"], "voice")
            self.assertTrue(sent[0]["conversation"])
            self.assertTrue(sent[0]["vtid"])

    def test_audio_realtime_usa_a_fila_central_e_falha_nao_reenvia_o_pedido(self):
        import types
        from delivery import DeliveryJournal

        class Result:
            input_text = "pedido já executado"
            text = "resposta pronta"
            audio = np.ones(24_000, dtype=np.int16)

        realtime = types.SimpleNamespace(
            configured=lambda: True,
            complete_turn=lambda *_a, **_k: Result(),
        )
        hub = FakeHub()
        with tempfile.TemporaryDirectory(prefix="jarvis-realtime-output-test-") as directory:
            journal = DeliveryJournal(os.path.join(directory, "journal.json"))
            journal.configure({"mode": "until_done", "days": 7, "deviceMb": 50})
            path = os.path.join(directory, "capture.wav")
            with open(path, "wb") as f:
                f.write(b"test")
            flow_id = wl.new_flow_id("pc2", "voice")
            try:
                central_audio = []
                sent = []

                def reject_central_audio(_ws, message):
                    sent.append(message)
                    if message.get("t") == "realtime_audio":
                        central_audio.append(message)
                        with wl._realtime_replies_lock:
                            pending = wl._realtime_audio_replies[message["audioId"]]
                            pending["ack"] = {"accepted": True}
                            pending["status"] = "error"
                            pending["error"] = "speaker offline"
                            pending["event"].set()
                    return True

                with patch.dict(sys.modules, {"realtime": realtime}), patch.object(wl, "_delivery", journal), patch.object(wl, "GATE", False), patch.object(wl, "pcm_to_wav", return_value=path), patch.object(wl, "_hub_send", side_effect=reject_central_audio), patch.object(wl, "play_realtime_pcm", side_effect=AssertionError("Realtime nao pode tocar fora da fila do Hub")), patch.object(wl, "send_status"):
                    self.assertFalse(self._orig["send_utterance"](hub, np.ones(wl.SR, dtype=np.int16), True))
            finally:
                wl.clear_flow()
            self.assertFalse(os.path.exists(path))
            self.assertEqual(journal.status()["pending"], 0)
            self.assertFalse([m for m in hub.ws.sent if m["t"] == "voice"], "o mesmo pedido não pode cair no fallback após execução Realtime")
            self.assertTrue(central_audio, "o áudio Realtime deve entrar na fila central")
            errors = [m for m in sent if m["t"] == "wake_event" and m["phase"] == "error"]
            self.assertEqual(errors[-1]["errorCode"], "tts_unavailable")
            self.assertEqual(errors[-1]["flowId"], flow_id)

    def test_audio_realtime_recebe_confirmacao_da_fila_ao_terminar(self):
        pending = {"event": threading.Event(), "status": None, "error": None}
        wl._realtime_audio_replies["ra-central"] = pending
        wl.play_one({"audio": _wav_b64(), "qid": "q-central", "rid": "ra-central"})
        self.assertEqual(pending["status"], "completed")
        self.assertTrue(pending["event"].is_set())

    def _window(self, capture):
        hub = FakeHub()
        sent = []
        wl.capture_with_hub = capture
        wl.send_utterance = lambda ws, pcm, ok: sent.append(pcm.size) or True
        wl.follow_ups = lambda *a, **k: sent.append("follow")
        prior_state = dict(wl.state)
        try:
            wl.state["armed"] = True
            wl.run_window(object(), hub, {"runnerId": "pc2", "sessionId": "s1", "at": 0})
        finally:
            wl.state.clear()
            wl.state.update(prior_state)
        return hub.ws.sent, sent

    def test_janela_sem_fala_avisa_o_hub_com_a_sessao(self):
        def capture(stream, ws, follow_up=False, no_speech_secs=6.0):
            self.assertEqual(no_speech_secs, wl.WINDOW_SECS)
            wl._last_capture.update(end="sem_fala_local")
            return np.zeros(0, dtype=np.int16), True, False
        frames, sent = self._window(capture)
        closed = [m for m in frames if m["t"] == "tts_window_closed"]
        self.assertEqual(closed, [{"t": "tts_window_closed", "runnerId": "pc2", "sessionId": "s1", "wakeToken": closed[0]["wakeToken"]}])
        self.assertEqual(sent, [])

    def test_janela_com_fala_manda_a_fala_e_segue_ouvindo(self):
        def capture(stream, ws, follow_up=False, no_speech_secs=6.0):
            wl._last_capture.update(end="pausa_neutra")
            return np.ones(wl.SR, dtype=np.int16), True, True
        frames, sent = self._window(capture)
        self.assertEqual(sent, [wl.SR, "follow"])
        self.assertFalse([m for m in frames if m["t"] == "tts_window_closed"], "falou: a janela nao fecha vazia")

    def test_janela_cortada_por_nova_fala_da_sessao_nao_fecha(self):
        def capture(stream, ws, follow_up=False, no_speech_secs=6.0):
            wl._last_capture.update(end="resposta_tocou")
            return np.zeros(0, dtype=np.int16), True, False
        frames, _ = self._window(capture)
        self.assertFalse([m for m in frames if m["t"] == "tts_window_closed"], "a fila ja esta tocando de novo")


if __name__ == "__main__":
    unittest.main()
