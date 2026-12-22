// Widget de voz (bolinha sempre no topo, que não rouba o foco) e atalho global para falar ou parar.
// Os dois nascem desligados e são ligados no menu da bandeja.
//
// Nada de voz roda aqui: a conversa continua na página do Hub. Esta janela só mostra o estado que a
// página informa e devolve o clique. Electron entra por injeção, para a lógica ser testada sem ele.

const path = require("node:path")
const { t, getLang, readPrefs, writePrefs } = require("../shared/i18n")

const SIZE = { width: 132, height: 132 }
const MARGIN = 24
const SHORTCUT = "CommandOrControl+Alt+J"
const STATES = new Set(["idle", "listening", "thinking", "working", "speaking", "waiting_user", "offline"])

/** Rótulo do atalho como aparece no menu. */
const shortcutLabel = (platform = process.platform) => (platform === "darwin" ? "⌘⌥J" : "Ctrl+Alt+J")

/** Onde o widget foi deixado, se ainda houver uma tela ali; senão, canto inferior direito da principal. */
function placeWidget(saved, areas, primary) {
  const fits = (a) => saved.x >= a.x && saved.y >= a.y && saved.x + SIZE.width <= a.x + a.width && saved.y + SIZE.height <= a.y + a.height
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) && areas.some(fits)) return { x: Math.round(saved.x), y: Math.round(saved.y) }
  return { x: primary.x + primary.width - SIZE.width - MARGIN, y: primary.y + primary.height - SIZE.height - MARGIN }
}

/**
 * @param {object} d
 * @param {() => (import("electron").WebContents | null)} d.hubPage  a página do Hub, ou null sem ela no ar
 * @param {() => void} d.showWindow
 * @param {() => void} d.onChange  o menu da bandeja precisa ser redesenhado
 * @param {(text: string) => void} d.warn  aviso nativo ao usuário
 */
function createVoiceWidget({ BrowserWindow, globalShortcut, screen, ipcMain, userDataDir, hubPage, showWindow, onChange, warn, log, io }) {
  const prefs = readPrefs(userDataDir, io)
  let win = null, state = "offline", shortcutOn = false

  const save = (patch) => { if (!writePrefs(userDataDir, patch, io)) log.warn("widget_prefs_nao_gravou", {}) }
  const push = () => { if (win && !win.isDestroyed()) win.webContents.send("jarvis:widget:state", { state, label: t(`widget.${state}`), hint: t("widget.hint"), lang: getLang() }) }
  const setState = (next) => { if (STATES.has(next) && next !== state) { state = next; push() } }

  /** Falar ou parar. Quem decide qual dos dois é a página, que sabe se há conversa aberta. */
  function toggleVoice() {
    const page = hubPage()
    if (page) page.send("jarvis:voice:toggle")
    else showWindow()
  }
  function open() {
    if (win && !win.isDestroyed()) return
    const at = placeWidget(readPrefs(userDataDir, io).widgetPos, screen.getAllDisplays().map((d) => d.workArea), screen.getPrimaryDisplay().workArea)
    win = new BrowserWindow({
      ...SIZE, ...at, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, maximizable: false,
      minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
      focusable: false, // clicar nele não tira o foco do programa em que a pessoa está
      title: "Jarvis",
      webPreferences: { preload: path.join(__dirname, "widget-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    win.setAlwaysOnTop(true, "floating")
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    win.webContents.on("will-navigate", (event) => event.preventDefault())
    win.webContents.on("did-finish-load", push)
    win.once("ready-to-show", () => { if (win && !win.isDestroyed()) win.showInactive() })
    win.on("moved", () => { const [x, y] = win.getPosition(); save({ widgetPos: { x, y } }) })
    win.on("closed", () => { win = null })
    win.loadFile(path.join(__dirname, "widget.html")).catch((e) => log.error("widget_nao_abriu", { detail: e && e.message }))
  }
  function setWidget(on) {
    save({ widget: on })
    if (on) open(); else if (win && !win.isDestroyed()) win.destroy()
    onChange()
  }
  function setShortcut(on) {
    if (on) {
      // `register` devolve false (não lança) quando outro programa já é dono da combinação.
      let ok = false
      try { ok = globalShortcut.register(SHORTCUT, toggleVoice) } catch (e) { log.warn("atalho_falhou", { detail: e && e.message }) }
      shortcutOn = ok
      if (!ok) warn(t("widget.shortcutTaken", { keys: shortcutLabel() }))
    } else { globalShortcut.unregister(SHORTCUT); shortcutOn = false }
    onChange()
  }

  const fromWidget = (event) => !!win && !win.isDestroyed() && event.sender === win.webContents
  ipcMain.on("jarvis:presence", (event, next) => { if (event.sender === hubPage()) setState(String(next)) })
  ipcMain.on("jarvis:widget:toggle", (event) => { if (fromWidget(event)) toggleVoice() })
  ipcMain.on("jarvis:widget:open", (event) => { if (fromWidget(event)) showWindow() })

  if (prefs.widget === true) open()
  if (prefs.voiceShortcut === true) setShortcut(true)

  return {
    state: () => ({ widget: !!win && !win.isDestroyed(), shortcut: shortcutOn, shortcutLabel: shortcutLabel() }),
    toggleWidget: () => setWidget(!(win && !win.isDestroyed())),
    toggleShortcut: () => { const on = !shortcutOn; setShortcut(on); save({ voiceShortcut: on && shortcutOn }) },
    /** A janela principal trocou de página: até a nova informar, não há estado conhecido. */
    pageLeft: () => setState("offline"),
    refresh: push,
    destroy: () => { globalShortcut.unregister(SHORTCUT); if (win && !win.isDestroyed()) win.destroy() },
  }
}

module.exports = { createVoiceWidget, placeWidget, shortcutLabel, SIZE, SHORTCUT }
