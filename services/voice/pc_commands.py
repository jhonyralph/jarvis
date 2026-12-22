"""
Comandos do computador pedidos por voz (hora/volume/midia/travar/abrir programa).

O Hub reconhece a frase e manda so um VERBO de uma lista fechada; quem executa e o listener, porque so
ele roda na sessao interativa (o Hub e servico na sessao 0: nao tem volume, tela nem programas).
Nada aqui recebe comando de shell: o programa a abrir e procurado pelo NOME na lista do proprio
Windows, e o que se abre e o identificador que o Windows devolveu, nunca o texto falado.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
import threading
import time
import unicodedata

VK_MUTE, VK_DOWN, VK_UP = 0xAD, 0xAE, 0xAF
VK_NEXT, VK_PREVIOUS, VK_PLAY_PAUSE = 0xB0, 0xB1, 0xB3
VOLUME_KEY_STEP = 2  # cada toque da tecla de volume do Windows vale 2 pontos
APPS_TTL = 600.0
CREATE_NO_WINDOW = 0x08000000

ALIASES = {
    "vs code": "visual studio code", "vscode": "visual studio code", "code": "visual studio code",
    "chrome": "google chrome", "edge": "microsoft edge", "explorador": "explorador de arquivos",
    "explorer": "explorador de arquivos", "bloco de notas": "bloco de notas",
}
_SKIP = re.compile(r"\b(desinstalar|uninstall|remover|ajuda|help|readme|leia me|documentation|website)\b")


def normalize(text: object) -> str:
    plain = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9+]+", " ", plain)).strip()


def match_app(query: str, apps: list[dict]) -> tuple[dict | None, list[str]]:
    """Programa pedido -> (achado, opcoes). Mais de um com a mesma forca nao e chutado: volta a lista."""
    wanted = normalize(query)
    wanted = ALIASES.get(wanted, wanted)
    if not wanted:
        return None, []
    found: list[tuple[int, int, dict]] = []
    for app in apps:
        name = normalize(app.get("Name"))
        if not name or not app.get("AppID") or _SKIP.search(name):
            continue
        if name == wanted:
            rank = 0
        elif name.startswith(wanted + " "):
            rank = 1
        elif all(re.search(rf"\b{re.escape(word)}\b", name) for word in wanted.split()):
            rank = 2
        else:
            continue
        found.append((rank, len(name), app))
    if not found:
        return None, []
    best = min(item[0] for item in found)
    top = sorted((item for item in found if item[0] == best), key=lambda item: item[1])
    names = list(dict.fromkeys(str(item[2]["Name"]) for item in top))
    if len(names) > 1 and best != 0:
        return None, names[:4]
    return top[0][2], []


class WindowsBackend:
    def __init__(self):
        self._apps: list[dict] = []
        self._apps_at = 0.0
        self._lock = threading.Lock()

    def key(self, code: int, times: int = 1) -> None:
        import ctypes
        for _ in range(times):
            ctypes.windll.user32.keybd_event(code, 0, 0, 0)
            ctypes.windll.user32.keybd_event(code, 0, 2, 0)

    def lock(self) -> bool:
        import ctypes
        return bool(ctypes.windll.user32.LockWorkStation())

    def apps(self) -> list[dict]:
        with self._lock:
            if self._apps and time.monotonic() - self._apps_at < APPS_TTL:
                return self._apps
            script = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress @(Get-StartApps | Select-Object Name,AppID)"
            out = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
                                 capture_output=True, timeout=15, creationflags=CREATE_NO_WINDOW)
            data = json.loads(out.stdout.decode("utf-8", "replace") or "[]")
            self._apps = [a for a in (data if isinstance(data, list) else [data]) if isinstance(a, dict)]
            self._apps_at = time.monotonic()
            return self._apps

    def open(self, app_id: str) -> None:
        subprocess.Popen(["explorer.exe", "shell:AppsFolder\\" + app_id], creationflags=CREATE_NO_WINDOW)


def make_backend():
    return WindowsBackend() if sys.platform == "win32" else None


def run(backend, action: str, value: object = None, app: str = "") -> tuple[bool, str]:
    """Executa um verbo conhecido. Devolve (deu certo, frase para o dono)."""
    if backend is None:
        return False, "Comandos do computador só funcionam no Windows por enquanto."
    try:
        if action in ("volume_up", "volume_down"):
            points = max(1, min(100, int(value or 10)))
            backend.key(VK_UP if action == "volume_up" else VK_DOWN, max(1, points // VOLUME_KEY_STEP))
            return True, "Aumentei o volume." if action == "volume_up" else "Baixei o volume."
        if action == "volume_set":
            points = max(0, min(100, int(value)))
            # Sem ler o nivel atual: desce ate o zero e sobe ate o alvo.
            backend.key(VK_DOWN, 100 // VOLUME_KEY_STEP)
            backend.key(VK_UP, points // VOLUME_KEY_STEP)
            return True, f"Volume em {points // VOLUME_KEY_STEP * VOLUME_KEY_STEP}%."
        if action in ("mute", "unmute"):
            # A tecla de mudo ALTERNA. Subir e descer um ponto tira do mudo e devolve o nivel; dai em
            # diante o estado e conhecido, e "tira o som" duas vezes nao religa o som.
            backend.key(VK_DOWN)
            backend.key(VK_UP)
            if action == "mute":
                backend.key(VK_MUTE)
            return True, "Som desligado." if action == "mute" else "Som ligado."
        if action in ("media_play_pause", "media_next", "media_previous"):
            backend.key({"media_play_pause": VK_PLAY_PAUSE, "media_next": VK_NEXT, "media_previous": VK_PREVIOUS}[action])
            return True, "Feito."
        if action == "lock":
            return (True, "Tela travada.") if backend.lock() else (False, "O Windows não deixou travar a tela.")
        if action == "open_app":
            found, options = match_app(app, backend.apps())
            if found:
                backend.open(str(found["AppID"]))
                return True, f"Abrindo {found['Name']}."
            if options:
                return False, "Achei mais de um: " + ", ".join(options) + ". Diga o nome completo."
            return False, f"Não achei o programa {app}."
    except Exception as error:  # noqa: BLE001 - o motivo vai para o dono; o listener nao pode cair
        return False, f"Não consegui: {error}"
    return False, "Comando desconhecido."
