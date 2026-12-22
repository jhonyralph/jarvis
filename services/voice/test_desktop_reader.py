import io
import json
import struct
import sys
import unittest
import zlib
from unittest import mock

import desktop_reader as reader


def window(wid, title, process="chrome", **extra):
    return {"id": wid, "title": title, "accessible": f"{title} - Google Chrome", "process": process, "minimized": False, **extra}


class FakeDesktop:
    def __init__(self, windows, nodes=(), password=False):
        self._windows, self._nodes, self._password = windows, list(nodes), password
        self.read, self.captured = [], []

    def windows(self):
        return self._windows

    def nodes(self, wid, limit=reader.MAX_NODES):
        self.read.append(wid)
        return self._nodes[:limit], len(self._nodes)

    def has_password_field(self, wid):
        return self._password

    def capture(self, wid):
        self.captured.append(wid)
        return b"png", 10, 5


WINDOWS = [
    window("0x1", "Jarvis - Voz"), window("0x2", "Pedido 42 - Loja"), window("0x3", "Pedido 43 - Loja"),
    window("0x4", "Cofre pessoal", "1Password"), window("0x5", "Banco - Google Chrome (Anônima)"),
    window("0x6", "Notas", "notepad", minimized=True),
]


class PickWindowTest(unittest.TestCase):
    def test_empty_means_the_front_window_that_is_not_jarvis(self):
        self.assertEqual(reader.pick_window(WINDOWS, "")[0]["id"], "0x2")
        self.assertIn("além do Jarvis", reader.pick_window(WINDOWS[:1], "")[1])

    def test_ambiguous_name_is_not_guessed(self):
        found, reason = reader.pick_window(WINDOWS, "loja")
        self.assertIsNone(found)
        self.assertIn("0x2", reason)
        self.assertIn("0x3", reason)
        self.assertEqual(reader.pick_window(WINDOWS, "pedido 43")[0]["id"], "0x3")
        self.assertEqual(reader.pick_window(WINDOWS, "0X3")[0]["id"], "0x3")
        self.assertIsNone(reader.pick_window(WINDOWS, "0x99")[0])


class RunTest(unittest.TestCase):
    def test_list_hides_the_title_of_protected_windows(self):
        rows = {r["id"]: r for r in reader.run(FakeDesktop(WINDOWS), {"op": "windows"})["windows"]}
        self.assertEqual(rows["0x4"]["title"], "(janela protegida)")
        self.assertEqual(rows["0x5"]["title"], "(janela protegida)")
        self.assertTrue(rows["0x1"]["own"])
        self.assertTrue(rows["0x6"]["minimized"])
        self.assertNotIn("Banco", json.dumps(rows))

    def test_vault_private_and_minimized_are_refused_without_touching_the_window(self):
        for wid in ("0x4", "0x5", "0x6"):
            for op in ("read", "capture"):
                desktop = FakeDesktop(WINDOWS)
                with self.assertRaises(RuntimeError):
                    reader.run(desktop, {"op": op, "window": wid})
                self.assertEqual((desktop.read, desktop.captured), ([], []))

    def test_window_with_a_password_field_is_read_but_never_captured(self):
        nodes = [{"role": 50004, "name": "Acesso", "password": True}]
        for desktop in (FakeDesktop(WINDOWS, nodes), FakeDesktop(WINDOWS, password=True)):
            with self.assertRaisesRegex(RuntimeError, "campo de senha"):
                reader.run(desktop, {"op": "capture", "window": "0x2"})
            self.assertEqual(desktop.captured, [])
        self.assertIn("não lido", reader.run(FakeDesktop(WINDOWS, nodes), {"op": "read", "window": "0x2"})["text"])

    def test_private_chrome_has_an_ordinary_title_and_is_still_refused(self):
        # Medido no Chrome real: o titulo e igual ao da janela normal; so o nome acessivel diz.
        windows = [window("0x7", "Extrato - Google Chrome", accessible="Extrato - Google Chrome (Modo anônimo)"), window("0x8", "Banco - Google Chrome", accessible="")]
        self.assertNotIn("Extrato", json.dumps(reader.run(FakeDesktop(windows), {"op": "windows"})))
        for wid, reason in (("0x7", "anônima"), ("0x8", "confirmar")):
            desktop = FakeDesktop(windows)
            with self.assertRaisesRegex(RuntimeError, reason):
                reader.run(desktop, {"op": "read", "window": wid})
            self.assertEqual(desktop.read, [])

    def test_window_too_big_to_check_is_not_captured(self):
        desktop = FakeDesktop(WINDOWS, [{"role": 50020, "name": "x"}] * (reader.SCAN_NODES + 1))
        with self.assertRaisesRegex(RuntimeError, "elementos demais"):
            reader.run(desktop, {"op": "capture", "window": "0x2"})
        # O campo depois do limite de TEXTO tambem conta para a foto.
        late = FakeDesktop(WINDOWS, [{"role": 50020, "name": "x"}] * reader.MAX_NODES + [{"role": 50004, "name": "CVV"}])
        with self.assertRaisesRegex(RuntimeError, "campo de senha"):
            reader.run(late, {"op": "capture", "window": "0x2"})
        self.assertEqual((desktop.captured, late.captured), ([], []))

    def test_unknown_op_is_refused(self):
        with self.assertRaises(RuntimeError):
            reader.run(FakeDesktop(WINDOWS), {"op": "click", "window": "0x2"})


class BrowserModeTest(unittest.TestCase):
    def test_mode_comes_from_what_follows_the_brand_in_any_language(self):
        for process, name, mode in (
            ("chrome", "Página - Google Chrome", "normal"), ("chrome", "Página - Google Chrome (Modo anônimo)", "private"),
            ("chrome", "Page - Google Chrome (Incognito)", "private"), ("chrome", "Página - Google Chrome (visitante)", "private"),
            ("chrome", "Sobre o Google Chrome (ajuda) - Google Chrome Beta - Pessoal", "normal"), ("chrome", "Jarvis", "normal"),
            ("chrome", "DevTools - banco.test", "unknown"), ("chrome", "", "unknown"),
            ("msedge", "Página - Pessoal - Microsoft\u200b Edge", "normal"), ("brave", "Page - Brave (Private)", "private"),
            ("firefox", "Página — Mozilla Firefox", "normal"), ("firefox", "Página — Mozilla Firefox — navegação privativa", "unknown"),
            ("firefox", "Página — Navegação privada do Mozilla Firefox", "unknown"), ("firefox", "Mozilla Firefox プライベートブラウジング", "unknown"),
            ("firefox", "Mozilla Firefox", "unknown"),
        ):
            self.assertEqual(reader.browser_mode(process, name), mode, name)


class FormatNodesTest(unittest.TestCase):
    def test_values_labels_and_repetition(self):
        text, cut = reader.format_nodes([
            {"role": 50030, "name": "Pedido", "value": "https://loja.test/42"},
            {"role": 50026, "name": "Total: R$ 199,90"}, {"role": 50020, "name": "Total: R$ 199,90"},
            {"role": 50000, "name": "Finalizar compra", "enabled": False}, {"role": 50020, "name": "Finalizar compra"},
            {"role": 50004, "name": "Nome", "value": "Ana\r\nSouza", "focused": True}, {"role": 50033, "name": ""},
        ])
        self.assertFalse(cut)
        self.assertEqual(text.split("\n"), [
            "Documento: Pedido = https://loja.test/42", "Total: R$ 199,90", "Botão: Finalizar compra [desativado]",
            "Campo: Nome = Ana Souza [em foco]",
        ])

    def test_card_code_and_password_values_never_come_out(self):
        for name in ("Número do cartão", "CVV", "Código de verificação", "Senha atual", "API key", "PIN", "Token", "Chave de API", "Código SMS", "Recovery code",
                     "Access key", "Passphrase", "Palavra-passe", "Código de acesso", "Digite o código de 6 dígitos recebido", "Clave de acceso", "Authentication code", "Chave Pix", "Backup codes"):
            text, _ = reader.format_nodes([{"role": 50004, "name": name, "value": "segredo-123"}])
            self.assertNotIn("segredo", text, name)
        text, _ = reader.format_nodes([{"role": 50004, "name": "Acesso", "password": True, "value": "segredo-123"}])
        self.assertNotIn("segredo", text)
        for name in ("Descrição", "Código do produto", "Código postal", "Palavra-chave da busca", "Passo", "Pasta"):
            self.assertIn(f"Campo: {name} = livre", reader.format_nodes([{"role": 50004, "name": name, "value": "livre"}])[0])

    def test_limit_and_invisible_characters(self):
        text, cut = reader.format_nodes([{"role": 50020, "name": f"linha {i}"} for i in range(100)], limit=50)
        self.assertTrue(cut)
        self.assertLessEqual(len(text), 50)
        self.assertEqual(reader.tidy("a\u200bb\ue001 c\u202e"), "ab c")


class ImageTest(unittest.TestCase):
    def test_png_is_valid_and_keeps_the_colours(self):
        blue, red = b"\xff\x00\x00\x00", b"\x00\x00\xff\x00"  # BGRA
        data = reader.png(2, 2, blue + red + red + blue)
        self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(struct.unpack(">II", data[16:24]), (2, 2))
        start = data.index(b"IDAT") + 4
        raw = zlib.decompress(data[start:data.index(b"IEND") - 8])
        self.assertEqual(raw, b"\x00\x00\x00\xff\xff\x00\x00" + b"\x00\xff\x00\x00\x00\x00\xff")

    def test_fit_only_shrinks(self):
        self.assertEqual(reader.fit(3136, 1000, 1568), (1568, 500))
        self.assertEqual(reader.fit(300, 200, 1568), (300, 200))


class MainTest(unittest.TestCase):
    def test_failure_becomes_a_sentence(self):
        out = io.BytesIO()
        with mock.patch.object(reader, "Desktop", side_effect=RuntimeError("sem área de trabalho")), \
                mock.patch.object(sys, "stdin", mock.Mock(buffer=io.BytesIO(b'{"op":"windows"}'))), \
                mock.patch.object(sys, "stdout", mock.Mock(buffer=out)):
            reader.main()
        self.assertEqual(json.loads(out.getvalue()), {"ok": False, "error": "sem área de trabalho"})


if __name__ == "__main__":
    unittest.main()
