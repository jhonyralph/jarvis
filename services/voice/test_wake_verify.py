"""Camadas contra disparo falso do gatilho "Jarvis": confirmacao pelo Hub e registro dos disparos.

Roda sem microfone e sem Hub (o socket e o microfone sao falsos):
    python -m unittest services/voice/test_wake_verify.py
Precisa das dependencias do listener (numpy, sounddevice); sem elas, pula.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import numpy as np
    import wake_listener as wl
except Exception as e:  # noqa: BLE001 - maquina sem as dependencias de voz
    wl = None
    _skip = str(e)


class FakeSocket:
    def __init__(self, reply=None, fail=False):
        self.sent = []
        self.reply = reply  # funcao(msg) -> dict de resposta (ou None = Hub calado)
        self.fail = fail

    def send(self, raw):
        if self.fail:
            raise OSError("socket fechado")
        msg = json.loads(raw)
        self.sent.append(msg)
        if self.reply and msg.get("t") == "wake_verify":
            answer = self.reply(msg)
            if answer is not None:
                # Como o WebSocket real: a resposta chega por OUTRA thread, um pouco depois.
                threading.Timer(0.02, wl._verify_event, args=({"t": "wake_verify_result", "id": msg["id"], **answer},)).start()


class FakeHub:
    def __init__(self, sock):
        self.ws = sock


class FakeStream:
    def __init__(self):
        self.reads = 0

    def read(self, n):
        self.reads += 1
        time.sleep(0.005)
        return np.zeros((n, 1), dtype=np.int16), False


@unittest.skipIf(wl is None, "dependencias do listener ausentes")
class HeardWakeWordTest(unittest.TestCase):
    def test_aceita_como_o_whisper_escreve_jarvis(self):
        for text in ["Jarvis", "Jarvis.", "Javis", "Jervis", "Djarvis", "Charvis", "Jarves", "JARVIS!"]:
            with self.subTest(text=text):
                self.assertTrue(wl.heard_wake_word(text, mode="custom_stt", phrase="Jarvis"))

    def test_recusa_ruido_e_palavras_parecidas(self):
        for text in ["", "Obrigado.", "Legendas pela comunidade Amara.org", "Paris", "os garis passaram",
                     "no jardim", "Travis Scott", "Oi Gabi", "aviso importante", "hey", "música",
                     "Javé é o nome de Deus", "Já vê, é o nome de Deus", "Hey Jarvis", "Hey, Jarvis", "José",
                     "Maria", "Leo", "Alexa, apaga a luz"]:
            with self.subTest(text=text):
                self.assertFalse(wl.heard_wake_word(text, mode="custom_stt", phrase="Jarvis"))

    def test_frase_antiga_e_normalizada_para_o_gatilho_canonico(self):
        original = (wl.WAKE_MODE, wl.WAKE_PHRASE)
        try:
            wl.WAKE_MODE, wl.WAKE_PHRASE = "custom_stt", "José"
            self.assertEqual(wl.wake_phrase(mode="custom_stt", phrase="José"), "Jarvis")
            self.assertTrue(wl.heard_wake_word("Jarvis, abra a agenda", mode="custom_stt", phrase="José"))
            self.assertFalse(wl.heard_wake_word("José, abra a agenda", mode="custom_stt", phrase="José"))
            self.assertFalse(wl.heard_wake_word("Maria, abra a agenda", mode="custom_stt", phrase="José"))
        finally:
            wl.WAKE_MODE, wl.WAKE_PHRASE = original

    def test_jarvis_sem_hey_pode_ter_comando_na_mesma_fala(self):
        self.assertTrue(wl.heard_custom_phrase("Jarvis abra meus trabalhos", "Jarvis"))
        self.assertFalse(wl.heard_custom_phrase("Hey Jarvis abra meus trabalhos", "Jarvis"))
        self.assertTrue(wl.custom_phrase_has_command("Jarvis, abra meus trabalhos", "Jarvis"))
        self.assertFalse(wl.custom_phrase_has_command("Jarvis", "Jarvis"))


@unittest.skipIf(wl is None, "dependencias do listener ausentes")
class VerifyWakeTest(unittest.TestCase):
    def setUp(self):
        self._orig = {k: getattr(wl, k) for k in ("VERIFY", "VERIFY_TIMEOUT", "CUSTOM_VERIFY_TIMEOUT", "WAKE_MODE", "WAKE_PHRASE")}
        self._orig_state = {k: wl.state.get(k) for k in ("armed", "hubEnabled")}
        wl.VERIFY = "enforce"
        wl.VERIFY_TIMEOUT = 0.5
        wl.CUSTOM_VERIFY_TIMEOUT = 0.5
        wl.WAKE_MODE, wl.WAKE_PHRASE = "custom_stt", "Jarvis"
        wl.state["armed"] = True
        wl.state["hubEnabled"] = True
        self.clip = np.zeros(wl.SR, dtype=np.int16)

    def tearDown(self):
        for k, v in self._orig.items():
            setattr(wl, k, v)
        wl.state.update(self._orig_state)

    def test_jarvis_confirma_mesmo_com_verify_desligado(self):
        wl.WAKE_MODE, wl.WAKE_PHRASE = "custom_stt", "Jarvis"
        wl.VERIFY = "off"
        sock = FakeSocket(reply=lambda m: {"text": "Jarvis"})
        verdict, text, _ = wl.verify_wake(FakeStream(), FakeHub(sock), self.clip)
        self.assertEqual((verdict, text), ("aceito", "Jarvis"))
        self.assertEqual(sock.sent[0]["t"], "wake_verify")

    def test_aceita_quando_o_hub_ouve_jarvis(self):
        sock = FakeSocket(reply=lambda m: {"text": "Jarvis", "ms": 300})
        verdict, text, _ = wl.verify_wake(FakeStream(), FakeHub(sock), self.clip)
        self.assertEqual((verdict, text), ("aceito", "Jarvis"))
        sent = sock.sent[0]
        self.assertEqual(sent["t"], "wake_verify")
        self.assertTrue(sent["audio"] and sent["wakeToken"] is not None)

    def test_recusa_quando_o_trecho_nao_tem_jarvis(self):
        sock = FakeSocket(reply=lambda m: {"text": "Obrigado.", "ms": 300})
        verdict, _, _ = wl.verify_wake(FakeStream(), FakeHub(sock), self.clip)
        self.assertEqual(verdict, "recusado")

    def test_sem_resposta_a_tempo_nao_recusa(self):
        stream = FakeStream()
        t0 = time.time()
        verdict, _, ms = wl.verify_wake(stream, FakeHub(FakeSocket(reply=lambda m: None)), self.clip)
        self.assertEqual(verdict, "sem_resposta")
        self.assertLess(time.time() - t0, 1.5, "respeita o prazo")
        self.assertGreater(stream.reads, 0, "o microfone segue sendo lido enquanto espera")
        self.assertGreaterEqual(ms, 400)

    def test_resposta_atrasada_de_outro_disparo_e_ignorada(self):
        stale = {"t": "wake_verify_result", "id": "wv-velho", "text": "Jarvis"}
        sock = FakeSocket(reply=lambda m: (wl._verify_event(stale), None)[1])
        verdict, _, _ = wl.verify_wake(FakeStream(), FakeHub(sock), self.clip)
        self.assertEqual(verdict, "sem_resposta")

    def test_erro_do_hub_e_hub_fora(self):
        verdict, _, _ = wl.verify_wake(FakeStream(), FakeHub(FakeSocket(reply=lambda m: {"error": "STT caiu"})), self.clip)
        self.assertEqual(verdict, "erro")
        verdict, _, _ = wl.verify_wake(FakeStream(), FakeHub(FakeSocket(fail=True)), self.clip)
        self.assertEqual(verdict, "sem_hub")
        verdict, _, _ = wl.verify_wake(FakeStream(), FakeHub(None), self.clip)
        self.assertEqual(verdict, "sem_hub")

    def test_custom_stt_continua_validando_com_verify_desligado(self):
        wl.VERIFY = "off"
        sock = FakeSocket(reply=lambda m: {"text": "Jarvis"})
        verdict, _, _ = wl.verify_wake(FakeStream(), FakeHub(sock), self.clip)
        self.assertEqual(verdict, "aceito")
        self.assertEqual(sock.sent[0]["t"], "wake_verify")


@unittest.skipIf(wl is None, "dependencias do listener ausentes")
class ClipLogTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="wake_clips_")
        self._orig = {k: getattr(wl, k) for k in ("CLIP_DIR", "CLIP_DAYS", "CLIP_MAX_FILES")}
        wl.CLIP_DIR = self.dir
        wl.CLIP_DAYS = 14

    def tearDown(self):
        for k, v in self._orig.items():
            setattr(wl, k, v)
        shutil.rmtree(self.dir, ignore_errors=True)

    def test_guarda_e_atualiza_o_disparo(self):
        base = wl.save_clip(np.ones(3200, dtype=np.int16), {"flow": "wf1", "verdict": "aceito", "heard": "Jarvis"})
        self.assertTrue(os.path.exists(base + ".wav"))
        wl.update_clip(base, spokeAfter=True)
        with open(base + ".json", encoding="utf-8") as fh:
            meta = json.load(fh)
        self.assertEqual(meta, {"flow": "wf1", "verdict": "aceito", "heard": "Jarvis", "spokeAfter": True})
        wl.update_clip(None, spokeAfter=True)  # disparo sem registro (barge-in): nao quebra

    def test_desligado_nao_grava(self):
        wl.CLIP_DAYS = 0
        self.assertIsNone(wl.save_clip(np.ones(10, dtype=np.int16), {"flow": "x"}))
        self.assertEqual(os.listdir(self.dir), [])

    def test_limpeza_por_idade_e_por_teto(self):
        old = os.path.join(self.dir, "20200101")
        os.makedirs(old)
        open(os.path.join(old, "a.wav"), "wb").close()
        open(os.path.join(old, "a.json"), "w").close()
        today = os.path.join(self.dir, time.strftime("%Y%m%d"))
        os.makedirs(today)
        for i in range(5):
            open(os.path.join(today, f"0000{i}_wf.wav"), "wb").close()
            open(os.path.join(today, f"0000{i}_wf.json"), "w").close()
        wl.CLIP_MAX_FILES = 3
        wl.prune_clips()
        self.assertFalse(os.path.exists(old), "dia velho apagado")
        left = sorted(os.listdir(today))
        self.assertEqual([n for n in left if n.endswith(".wav")], ["00002_wf.wav", "00003_wf.wav", "00004_wf.wav"])
        self.assertEqual(len(left), 6, "o .json acompanha o .wav")


if __name__ == "__main__":
    unittest.main()
