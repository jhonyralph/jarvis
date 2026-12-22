"""
Leitura da tela do computador (so LEITURA: nao clica, nao digita, nao muda foco).

Roda como processo proprio, um por pedido, chamado pelo listener na sessao interativa (o Hub e servico
na sessao 0 e nao enxerga a area de trabalho). Processo separado de proposito: a UI Automation de um
programa travado pode prender a chamada, e isso nao pode deixar o "Hey Jarvis" surdo.

Entrada (stdin, JSON): {"op": "windows" | "read" | "capture", "window": "<id ou trecho do titulo>"}
Saida  (stdout, JSON): {"ok": true, "data": {...}} ou {"ok": false, "error": "..."}

O que nunca sai daqui: valor de campo de senha, cartao ou codigo; nada de gerenciador de senhas nem de
janela anonima; nenhuma captura de janela com campo de senha a vista.
"""
from __future__ import annotations

import json
import os
import re
import struct
import sys
import time
import unicodedata
import zlib

MAX_NODES = 400
MAX_CHARS = 12_000
MAX_VALUE = 600
SCAN_NODES = 4_000  # checagem antes da foto: precisa ver a janela inteira, nao so o que cabe no texto
CAPTURE_SIDES = (1568, 1100, 800)
CAPTURE_MAX_BYTES = 2_500_000

# Processo (sem .exe) que nunca e lido nem capturado.
BLOCKED_PROCESSES = {
    "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "protonpass", "nordpass",
    "roboform", "enpass", "credentialuibroker", "consent", "logonui", "authy", "winauth", "kpm",
}
_PRIVATE = re.compile(r"\b(inprivate|incognito|anonima|modo anonimo|(navegacao|navegacion|janela|ventana) (privada|privativa)|private (browsing|window)|tor browser)\b")
# Navegador -> a marca como aparece no nome da janela. O que vem DEPOIS dela diz o modo, em qualquer idioma.
_CHROMIUM = {"chrome": "google chrome", "chromium": "chromium", "msedge": "microsoft edge", "brave": "brave", "opera": "opera", "vivaldi": "vivaldi"}
_FIREFOX = {"firefox": "mozilla firefox|firefox developer edition|firefox nightly|nightly", "librewolf": "librewolf", "waterfox": "waterfox"}
_VAULT_TITLE = re.compile(r"\b(1password|bitwarden|keepassxc?|lastpass|dashlane|cofre de senhas|password manager|gerenciador de senhas)\b")
_SENSITIVE_FIELD = re.compile(
    r"\b(senhas?|passwords?|passwort|passcode|pass ?phrase|palavra passe|frase secreta|contrasena|cvv|cvc|cvv2|cvn|cartao|card number|credit card|tarjeta|"
    r"otp|tokens?|pin|2fa|mfa|totp|bearer|secret|segredo|credencia(l|is)|credentials?|seed phrase|frase de recuperacao|"
    r"(codigo|clave) (\w+ ){0,4}(digitos|seguranca|seguridad|verificacao|verificacion|acesso|acceso|autenticacao|autenticacion|autenticador|recuperacao|recuperacion|backup|reserva|confirmacao|confirmacion|sms|celular|recebido|enviado)|"
    r"(security|verification|one time|recovery|backup|access|authenticat(ion|or)|confirmation|sms|login|pass) codes?|"
    r"(chaves?|claves?) (de |do |da )?(api|acesso|acceso|seguranca|seguridad|licenca|produto|secreta|privada|pix)|(api|access|private|secret|security|recovery|license|product|encryption) keys?|apikey)\b")

ROLES = {
    50000: "Botão", 50002: "Caixa de seleção", 50003: "Lista suspensa", 50004: "Campo", 50005: "Link", 50006: "Imagem",
    50007: "Item", 50008: "Lista", 50009: "Menu", 50011: "Item de menu", 50013: "Opção", 50016: "Controle", 50018: "Abas",
    50019: "Aba", 50020: "Texto", 50023: "Árvore", 50024: "Item", 50025: "Elemento", 50026: "Grupo", 50028: "Tabela",
    50029: "Linha", 50030: "Documento", 50031: "Botão", 50032: "Janela", 50033: "Painel", 50034: "Cabeçalho", 50035: "Cabeçalho",
    50036: "Tabela", 50037: "Título da janela", 50017: "Barra de status", 50021: "Barra de ferramentas", 50022: "Dica",
}
EDIT, DOCUMENT, COMBO = 50004, 50030, 50003
# So estrutura: o nome costuma repetir o que os filhos ja dizem.
_STRUCTURE = {50026, 50033, 50025, 50008, 50018, 50023, 50028, 50036, 50009, 50021}


def plain(text: object) -> str:
    folded = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9]+", " ", folded)).strip()


def tidy(text: object, limit: int = 300) -> str:
    # Icones de fonte (area de uso privado) viram quadradinhos: fora.
    clean = "".join(" " if ch in "\r\n\t" else ch for ch in str(text or "") if ch.isprintable() or ch in "\r\n\t")
    clean = re.sub(r"[\ue000-\uf8ff\u200b-\u200f\u202a-\u202e\u2066-\u2069]", "", clean)
    clean = re.sub(r"\s{2,}", " ", clean).strip()
    return clean if len(clean) <= limit else clean[: limit - 1].rstrip() + "…"


def browser_mode(process: str, name: str) -> str:
    """'normal', 'private' ou 'unknown', pelo nome ACESSIVEL da janela.

    O titulo comum de uma janela anonima do Chrome e identico ao da normal; so o nome acessivel traz o
    "(Modo anonimo)" depois da marca. No Firefox a normal termina em "- Mozilla Firefox" e a privada nao.
    """
    clean = re.sub(r"[\u200b-\u200f\u2060\ufeff]", "", str(name or "")).strip().lower()
    if not clean or re.match(r"(devtools|picture[- ]in[- ]picture)\b", clean):
        return "unknown"
    if process in _FIREFOX:
        return "normal" if re.search(rf"\S\s+[-–—]\s+({_FIREFOX[process]})$", clean) else "unknown"
    before, brand, tail = clean.rpartition(_CHROMIUM[process])
    if not brand:
        return "normal"  # site instalado como aplicativo: sem a marca, e nao existe em modo anonimo
    # Depois da marca, a janela normal so tem o canal e o nome do perfil: "Google Chrome Beta - Pessoal".
    return "normal" if re.fullmatch(r"(\s+(beta|dev|canary|nightly|gx|for testing))?(\s+[-–—]\s.*)?", tail) else "private"


def blocked_reason(window: dict) -> str:
    process, title = plain(window.get("process")).replace(" ", ""), plain(window.get("title"))
    if process in BLOCKED_PROCESSES or _VAULT_TITLE.search(title):
        return "é um cofre de senhas ou tela de credencial"
    if _PRIVATE.search(title) or _PRIVATE.search(plain(window.get("accessible"))):
        return "é uma janela de navegação anônima"
    if process in _CHROMIUM or process in _FIREFOX:
        mode = browser_mode(process, window.get("accessible") or "")
        if mode == "private":
            return "é uma janela de navegação anônima ou de visitante"
        if mode == "unknown":
            return "não consegui confirmar que esta janela do navegador não é anônima"
    return ""


def is_own(window: dict) -> bool:
    return bool(re.match(r"jarvis\b", plain(window.get("title")))) or plain(window.get("process")) == "jarvis"


def pick_window(windows: list[dict], query: str) -> tuple[dict | None, str]:
    """Janela pedida -> (achada, motivo da recusa). Vazio = a da frente que nao seja o proprio Jarvis."""
    wanted = str(query or "").strip()
    if not wanted:
        for window in windows:
            if not window.get("minimized") and not is_own(window):
                return window, ""
        return None, "não há nenhuma janela aberta além do Jarvis"
    if re.fullmatch(r"0[xX][0-9a-fA-F]+", wanted):
        found = next((w for w in windows if w["id"].lower() == wanted.lower()), None)
        return found, "" if found else "essa janela não existe mais; liste de novo"
    words = plain(wanted)
    matches = [w for w in windows if words and (words in plain(w["title"]) or words == plain(w["process"]))]
    exact = [w for w in matches if plain(w["title"]) == words]
    matches = exact or matches
    if not matches:
        return None, f"não achei janela com \"{tidy(wanted, 80)}\"; use a lista de janelas"
    if len(matches) > 1:
        # A da frente e a que o dono esta vendo, mas so se so uma delas estiver a frente das outras de verdade.
        return None, "mais de uma janela combina: " + "; ".join(f"{w['id']} {tidy(w['title'], 60)}" for w in matches[:6]) + ". Peça pelo id"
    return matches[0], ""


def is_sensitive(node: dict) -> bool:
    return bool(node.get("password")) or (node.get("role") in (EDIT, DOCUMENT, COMBO) and bool(_SENSITIVE_FIELD.search(plain(node.get("name")))))


def format_nodes(nodes: list[dict], limit: int = MAX_CHARS) -> tuple[str, bool]:
    """Elementos em ordem de tela -> texto de uma linha por elemento. Repetido em sequencia sai uma vez."""
    lines: list[str] = []
    used, last, cut = 0, "", False
    for index, node in enumerate(nodes):
        role, name = node.get("role"), tidy(node.get("name"))
        value = "" if is_sensitive(node) else tidy(node.get("value"), MAX_VALUE)
        if not name and not value and not node.get("password"):
            continue
        if role in _STRUCTURE:
            following = tidy(nodes[index + 1].get("name")) if index + 1 < len(nodes) else ""
            if not name or name == following:
                continue
        # Texto que so repete a linha de cima (o rotulo dentro do botao, a palavra dentro do paragrafo).
        if role == 50020 and name and name in last and not value:
            continue
        text = f"{ROLES.get(role, 'Elemento')}: {name}" if role != 50020 else name
        if is_sensitive(node):
            text += " (campo sensível, não lido)"
        elif value and value != name:
            text += f" = {value}"
        if node.get("focused"):
            text += " [em foco]"
        if node.get("enabled") is False and role != 50020:
            text += " [desativado]"
        if text == (lines[-1] if lines else ""):
            continue
        if used + len(text) + 1 > limit:
            cut = True
            break
        lines.append(text)
        used += len(text) + 1
        last = name or last
    return "\n".join(lines), cut


def png(width: int, height: int, bgra: bytes) -> bytes:
    """PNG RGB sem dependencia (Pillow nao esta nos requisitos do listener)."""
    rows = bytearray()
    stride = width * 4
    for y in range(height):
        row = bgra[y * stride:(y + 1) * stride]
        rgb = bytearray(width * 3)
        rgb[0::3], rgb[1::3], rgb[2::3] = row[2::4], row[1::4], row[0::4]
        rows.append(0)
        rows += rgb
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))  # noqa: E731
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(rows), 6)) + chunk(b"IEND", b"")


def fit(width: int, height: int, side: int) -> tuple[int, int]:
    scale = min(1.0, side / max(width, height, 1))
    return max(1, round(width * scale)), max(1, round(height * scale))


class Desktop:
    """Win32 + UI Automation. Importado so no Windows; os testes usam um substituto."""

    def __init__(self):
        import ctypes
        from ctypes import wintypes
        self.c, self.w = ctypes, wintypes
        self.user, self.gdi = ctypes.WinDLL("user32", use_last_error=True), ctypes.WinDLL("gdi32", use_last_error=True)
        self.kernel, self.dwm = ctypes.WinDLL("kernel32", use_last_error=True), ctypes.WinDLL("dwmapi")
        try:
            # Por monitor v2: sem isto as medidas vem em pixels virtuais e a captura sai cortada.
            self.user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        except AttributeError:
            pass
        handle = ctypes.c_void_p
        for fn, res, args in (
            (self.user.GetWindowDC, handle, [handle]), (self.user.ReleaseDC, ctypes.c_int, [handle, handle]),
            (self.user.PrintWindow, wintypes.BOOL, [handle, handle, wintypes.UINT]),
            (self.user.GetWindowRect, wintypes.BOOL, [handle, ctypes.POINTER(wintypes.RECT)]),
            (self.user.IsWindowVisible, wintypes.BOOL, [handle]), (self.user.IsIconic, wintypes.BOOL, [handle]), (self.user.IsHungAppWindow, wintypes.BOOL, [handle]),
            (self.user.GetWindowTextW, ctypes.c_int, [handle, wintypes.LPWSTR, ctypes.c_int]),
            (self.user.GetWindowLongW, ctypes.c_long, [handle, ctypes.c_int]),
            (self.user.GetWindowThreadProcessId, wintypes.DWORD, [handle, ctypes.POINTER(wintypes.DWORD)]),
            (self.gdi.CreateCompatibleDC, handle, [handle]), (self.gdi.DeleteDC, wintypes.BOOL, [handle]),
            (self.gdi.CreateCompatibleBitmap, handle, [handle, ctypes.c_int, ctypes.c_int]),
            (self.gdi.SelectObject, handle, [handle, handle]), (self.gdi.DeleteObject, wintypes.BOOL, [handle]),
            (self.gdi.SetStretchBltMode, ctypes.c_int, [handle, ctypes.c_int]),
            (self.gdi.StretchBlt, wintypes.BOOL, [handle] + [ctypes.c_int] * 4 + [handle] + [ctypes.c_int] * 4 + [wintypes.DWORD]),
            (self.gdi.GetDIBits, ctypes.c_int, [handle, handle, wintypes.UINT, wintypes.UINT, ctypes.c_void_p, ctypes.c_void_p, wintypes.UINT]),
            (self.kernel.OpenProcess, handle, [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]), (self.kernel.CloseHandle, wintypes.BOOL, [handle]),
            (self.kernel.QueryFullProcessImageNameW, wintypes.BOOL, [handle, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]),
            (self.dwm.DwmGetWindowAttribute, ctypes.c_long, [handle, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]),
        ):
            fn.restype, fn.argtypes = res, args
        self._uia = None

    def _process(self, hwnd) -> str:
        pid = self.w.DWORD()
        self.user.GetWindowThreadProcessId(hwnd, self.c.byref(pid))
        process = self.kernel.OpenProcess(0x1000, False, pid.value)  # QUERY_LIMITED_INFORMATION
        if not process:
            return ""
        try:
            size = self.w.DWORD(1024)
            path = self.c.create_unicode_buffer(1024)
            ok = self.kernel.QueryFullProcessImageNameW(process, 0, path, self.c.byref(size))
            return os.path.splitext(os.path.basename(path.value))[0] if ok else ""
        finally:
            self.kernel.CloseHandle(process)

    def windows(self) -> list[dict]:
        """Janelas de programa a vista, da frente para o fundo."""
        found: list[dict] = []
        callback = self.c.WINFUNCTYPE(self.w.BOOL, self.c.c_void_p, self.c.c_void_p)

        def visit(hwnd, _):
            if not self.user.IsWindowVisible(hwnd) or self.user.GetWindowLongW(hwnd, -20) & 0x80:  # WS_EX_TOOLWINDOW
                return True
            cloaked = self.w.DWORD()
            self.dwm.DwmGetWindowAttribute(hwnd, 14, self.c.byref(cloaked), 4)  # app da Store suspenso / outra area de trabalho
            title = self.c.create_unicode_buffer(512)
            self.user.GetWindowTextW(hwnd, title, 512)
            if cloaked.value or not title.value.strip() or title.value == "Program Manager":
                return True
            found.append({"id": hex(hwnd), "title": title.value, "process": self._process(hwnd), "minimized": bool(self.user.IsIconic(hwnd))})
            return True

        self.user.EnumWindows(callback(visit), None)
        for window in found:
            if plain(window["process"]).replace(" ", "") in {*_CHROMIUM, *_FIREFOX}:
                window["accessible"] = self._accessible_name(int(window["id"], 16))
        return found

    def _accessible_name(self, hwnd: int) -> str:
        """Nome MSAA da janela. Vazio = nao deu para saber, e quem chama recusa."""
        try:
            if self.user.IsHungAppWindow(hwnd):
                return ""
            import comtypes.client
            comtypes.client.GetModule("oleacc.dll")
            from comtypes.gen.Accessibility import IAccessible
            element = self.c.POINTER(IAccessible)()
            self.c.oledll.oleacc.AccessibleObjectFromWindow(self.c.c_void_p(hwnd), self.w.DWORD(0xFFFFFFFC), self.c.byref(IAccessible._iid_), self.c.byref(element))  # OBJID_CLIENT
            return str(element.accName(0) or "")
        except Exception:  # noqa: BLE001 - sem resposta do programa a janela fica protegida
            return ""

    def _automation(self):
        if self._uia is None:
            import comtypes.client
            module = comtypes.client.GetModule("UIAutomationCore.dll")
            auto = comtypes.client.CreateObject("{e22ad333-b25f-460c-83d0-0581107395c9}", interface=module.IUIAutomation2)  # CUIAutomation8
            auto.ConnectionTimeout, auto.TransactionTimeout = 2_000, 5_000
            self._uia = (module, auto)
        return self._uia

    def has_password_field(self, window_id: str) -> bool:
        _, auto = self._automation()
        visible = auto.CreatePropertyCondition(30022, False)  # IsOffscreen
        password = auto.CreatePropertyCondition(30019, True)
        return bool(auto.ElementFromHandle(int(window_id, 16)).FindFirst(4, auto.CreateAndCondition(visible, password)))

    def nodes(self, window_id: str, limit: int = MAX_NODES) -> tuple[list[dict], int]:
        _, auto = self._automation()
        cache = auto.CreateCacheRequest()
        for prop in (30005, 30003, 30019, 30010, 30008, 30045):  # Name, ControlType, IsPassword, IsEnabled, HasKeyboardFocus, Value
            cache.AddProperty(prop)
        cache.TreeFilter = auto.RawViewCondition  # a visao de controle esconde a barra de endereco do Edge
        visible = auto.CreatePropertyCondition(30022, False)
        found = None
        for attempt in range(2):
            root = auto.ElementFromHandle(int(window_id, 16))
            found = root.FindAllBuildCache(4, visible, cache)
            if found and found.Length >= 8:
                break
            if attempt == 0:
                time.sleep(0.7)  # Chrome/Edge/Electron so montam a arvore depois do primeiro pedido
        total = found.Length if found else 0
        out = []
        for index in range(min(total, limit * 3)):
            element = found.GetElement(index)
            password = bool(element.CachedIsPassword)
            node = {
                "role": element.CachedControlType, "name": element.CachedName or "", "password": password,
                "enabled": bool(element.CachedIsEnabled), "focused": bool(element.CachedHasKeyboardFocus),
            }
            if not password and node["role"] in (EDIT, DOCUMENT, COMBO):
                value = element.GetCachedPropertyValue(30045)
                node["value"] = value if isinstance(value, str) else ""
            if node["name"] or node.get("value") or password:
                out.append(node)
            if len(out) >= limit:
                break
        return out, total

    def capture(self, window_id: str) -> tuple[bytes, int, int]:
        hwnd, rect = int(window_id, 16), self.w.RECT()
        if not self.user.GetWindowRect(hwnd, self.c.byref(rect)):
            raise RuntimeError("a janela fechou")
        width, height = rect.right - rect.left, rect.bottom - rect.top
        if width < 8 or height < 8 or width * height > 120_000_000:
            raise RuntimeError("a janela não tem tamanho que dê para capturar")
        source = self.user.GetWindowDC(hwnd)
        full_dc = self.gdi.CreateCompatibleDC(source)
        full = self.gdi.CreateCompatibleBitmap(source, width, height)
        try:
            self.gdi.SelectObject(full_dc, full)
            if not self.user.PrintWindow(hwnd, full_dc, 2):  # PW_RENDERFULLCONTENT: pega janela coberta e conteudo da GPU
                raise RuntimeError("o Windows não deixou capturar esta janela")
            for side in CAPTURE_SIDES:
                w, h = fit(width, height, side)
                pixels = self._scaled(full_dc, source, width, height, w, h)
                if not any(pixels[i] for i in range(0, len(pixels), max(1, len(pixels) // 4_001) | 1) if i % 4 != 3):
                    raise RuntimeError("a captura saiu vazia (janela protegida ou ainda sem desenhar)")
                data = png(w, h, pixels)
                if len(data) <= CAPTURE_MAX_BYTES:
                    break
            return data, w, h
        finally:
            self.gdi.DeleteDC(full_dc)
            self.gdi.DeleteObject(full)
            self.user.ReleaseDC(hwnd, source)

    def _scaled(self, full_dc, source, width: int, height: int, w: int, h: int) -> bytes:
        small_dc = self.gdi.CreateCompatibleDC(source)
        small = self.gdi.CreateCompatibleBitmap(source, w, h)
        try:
            previous = self.gdi.SelectObject(small_dc, small)
            self.gdi.SetStretchBltMode(small_dc, 4)  # HALFTONE: texto pequeno continua legivel
            self.gdi.StretchBlt(small_dc, 0, 0, w, h, full_dc, 0, 0, width, height, 0x00CC0020)
            self.gdi.SelectObject(small_dc, previous)
            header = struct.pack("<IiiHHIIiiII", 40, w, -h, 1, 32, 0, 0, 0, 0, 0, 0) + b"\0" * 12
            info = self.c.create_string_buffer(header, len(header))
            pixels = self.c.create_string_buffer(w * h * 4)
            if self.gdi.GetDIBits(small_dc, small, 0, h, pixels, info, 0) != h:
                raise RuntimeError("não consegui ler a imagem da janela")
            return pixels.raw
        finally:
            self.gdi.DeleteDC(small_dc)
            self.gdi.DeleteObject(small)


def run(desktop, request: dict) -> dict:
    op, windows = str(request.get("op") or ""), desktop.windows()
    if op == "windows":
        rows = []
        for index, window in enumerate(windows[:40]):
            reason = blocked_reason(window)
            rows.append({"id": window["id"], "title": "(janela protegida)" if reason else tidy(window["title"], 160), "process": window["process"],
                         "front": index == 0, "minimized": bool(window.get("minimized")), "own": is_own(window), "blocked": bool(reason)})
        return {"windows": rows}
    if op not in ("read", "capture"):
        raise RuntimeError("pedido desconhecido")
    window, reason = pick_window(windows, str(request.get("window") or ""))
    if window is None:
        raise RuntimeError(reason)
    refused = blocked_reason(window)
    if refused:
        raise RuntimeError(f"esta janela não pode ser lida: {refused}")
    about = {"id": window["id"], "title": tidy(window["title"], 160), "process": window["process"]}
    if window.get("minimized"):
        raise RuntimeError(f"\"{about['title']}\" está minimizada; peça ao dono para abrir")
    if op == "read":
        nodes, total = desktop.nodes(window["id"])
        text, cut = format_nodes(nodes)
        return {"window": about, "text": text, "truncated": cut or total > len(nodes) >= MAX_NODES}
    # Ler a arvore antes: e o primeiro pedido que faz Chrome/Edge/Electron montarem os campos, e sem eles a
    # checagem diria "nao ha senha" cedo demais. Programa que nao expoe campo nenhum (jogo, area remota)
    # ainda pode ser capturado: ali a senha aparece mascarada, como na propria tela.
    nodes, total = desktop.nodes(window["id"], SCAN_NODES)
    if len(nodes) >= SCAN_NODES or total > SCAN_NODES * 3:
        raise RuntimeError("esta janela tem elementos demais para eu conferir se há senha à vista, então ela não é fotografada")
    if any(is_sensitive(node) for node in nodes) or desktop.has_password_field(window["id"]):
        raise RuntimeError("há um campo de senha, cartão ou código à vista nesta janela, então ela não é fotografada")
    data, width, height = desktop.capture(window["id"])
    import base64
    return {"window": about, "image": base64.b64encode(data).decode("ascii"), "mimeType": "image/png", "width": width, "height": height}


def ready() -> str:
    """Vazio = esta maquina consegue ler a tela; senao, o que falta."""
    if sys.platform != "win32":
        return "a leitura da tela só funciona no Windows por enquanto"
    import importlib.util
    if importlib.util.find_spec("comtypes") is None:
        return "falta instalar a leitura da tela: rode npm run install:voice e reinicie o listener"
    return ""


def ask(request: dict, timeout: float = 15.0) -> dict:
    """Faz um pedido num processo novo. Travou -> o processo morre e quem pediu recebe a frase."""
    import subprocess
    try:
        done = subprocess.run([sys.executable, os.path.abspath(__file__)], input=json.dumps(request).encode("utf-8"),
                              capture_output=True, timeout=timeout, creationflags=0x08000000 if sys.platform == "win32" else 0)
        return json.loads(done.stdout.decode("utf-8"))
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "a janela não respondeu a tempo"}
    except Exception as error:  # noqa: BLE001 - o listener nao pode cair por causa disto
        return {"ok": False, "error": tidy(f"o leitor de tela falhou: {error}", 200)}


def main() -> None:
    try:
        request = json.loads(sys.stdin.buffer.read(100_000).decode("utf-8") or "{}")
        result = {"ok": True, "data": run(Desktop(), request)}
    except Exception as error:  # noqa: BLE001 - quem chamou precisa de uma frase, nao de um traceback
        result = {"ok": False, "error": tidy(str(error) or type(error).__name__, 300)}
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode("utf-8"))


if __name__ == "__main__":
    main()
