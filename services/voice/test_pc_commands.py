"""python -m unittest services/voice/test_pc_commands.py"""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pc_commands as pc  # noqa: E402

APPS = [
    {"Name": "Google Chrome", "AppID": "Chrome"}, {"Name": "Visual Studio Code", "AppID": "Code"},
    {"Name": "Visual Studio 2022", "AppID": "VS"}, {"Name": "Spotify", "AppID": "Spot"},
    {"Name": "Desinstalar Spotify", "AppID": "Bad"}, {"Name": "Bloco de Notas", "AppID": "Notepad"},
    {"Name": "Word", "AppID": "W"}, {"Name": "WordPad", "AppID": "WP"}, {"Name": "Sem id", "AppID": ""},
]


class Fake:
    def __init__(self):
        self.keys, self.opened, self.locked = [], [], True

    def key(self, code, times=1):
        self.keys.append((code, times))

    def lock(self):
        return self.locked

    def apps(self):
        return APPS

    def open(self, app_id):
        self.opened.append(app_id)


class PcCommandsTest(unittest.TestCase):
    def test_app_match(self):
        self.assertEqual(pc.match_app("spotify", APPS)[0]["AppID"], "Spot")
        self.assertEqual(pc.match_app("VS Code", APPS)[0]["AppID"], "Code")
        self.assertEqual(pc.match_app("chrome", APPS)[0]["AppID"], "Chrome")
        self.assertEqual(pc.match_app("word", APPS)[0]["AppID"], "W")
        self.assertEqual(pc.match_app("visual studio", APPS), (None, ["Visual Studio Code", "Visual Studio 2022"]))
        self.assertEqual(pc.match_app("sem id", APPS), (None, []))
        self.assertEqual(pc.match_app("", APPS), (None, []))

    def test_volume_and_mute(self):
        fake = Fake()
        self.assertEqual(pc.run(fake, "volume_set", 45), (True, "Volume em 44%."))
        self.assertEqual(fake.keys, [(pc.VK_DOWN, 50), (pc.VK_UP, 22)])
        fake.keys.clear()
        pc.run(fake, "mute")
        self.assertEqual(fake.keys, [(pc.VK_DOWN, 1), (pc.VK_UP, 1), (pc.VK_MUTE, 1)])

    def test_open_uses_windows_id_and_never_the_spoken_text(self):
        fake = Fake()
        self.assertTrue(pc.run(fake, "open_app", app="spotify")[0])
        self.assertEqual(fake.opened, ["Spot"])
        for text in ("calc.exe & del", "visual studio", "nada disso"):
            self.assertFalse(pc.run(fake, "open_app", app=text)[0])
        self.assertEqual(fake.opened, ["Spot"])

    def test_errors_are_reported(self):
        fake = Fake()
        fake.locked = False
        self.assertFalse(pc.run(fake, "lock")[0])
        self.assertFalse(pc.run(fake, "format_disk")[0])
        self.assertFalse(pc.run(fake, "volume_set", "abc")[0])
        self.assertFalse(pc.run(None, "lock")[0])


if __name__ == "__main__":
    unittest.main()
