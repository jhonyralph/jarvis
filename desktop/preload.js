// Jarvis desktop shell — preload bridge (Phase 0).
//
// Exposes a SINGLE audited surface, window.jarvis, that the Hub-served web UI feature-detects.
// LEI 2: absent capability is a detectable no-op — the UI checks window.jarvis?.capabilities?.*
// and never assumes presence, so the same apps/hub/web keeps working unchanged in a plain browser
// and in the Capacitor shell.
//
// The bridge exposes shell identity, capability flags, the audited design-mode surface, and the
// persistent isolated Jarvis browser/file-picker helpers used by the workspace UI.

const { contextBridge, ipcRenderer } = require("electron")

// preload is sandboxed and can't require package.json; main passes the version via argv.
function readShellVersion() {
  const arg = process.argv.find((a) => a.startsWith("--jarvis-shell-version="))
  return arg ? arg.slice("--jarvis-shell-version=".length) : "0.0.0"
}

/** @type {import("./src/shared/bridge-types").JarvisBridge} */
const bridge = {
  shell: "electron",
  shellVersion: readShellVersion(),
  bridgeVersion: 1,
  capabilities: {
    designMode: true,
    autoUpdate: true,
    hubConfig: true,
    jarvisBrowser: true,
    voiceWidget: true,
  },
  // Endereço do Hub editável DENTRO do app (setup.html). Sem isto, uma máquina onde ninguém rodou o
  // instalador com -HubUrl não tinha como ser corrigida pela janela — só saindo do app e indo ao
  // PowerShell. `test` roda no main porque de lá não há CORS nem origem atrapalhando o GET.
  hub: {
    get: () => ipcRenderer.invoke("jarvis:hub:get"),
    set: (url) => ipcRenderer.invoke("jarvis:hub:set", url),
    test: (url) => ipcRenderer.invoke("jarvis:hub:test", url),
    clear: () => ipcRenderer.invoke("jarvis:hub:clear"),
    retry: () => ipcRenderer.invoke("jarvis:hub:retry"),
  },
  // Design Mode (Phase 1). The web UI creates the <webview> and passes its webContentsId; main does
  // the privileged work (inject picker, capturePage). See src/browser/register-browser-ipc.js.
  browser: {
    openJarvisBrowser: (url) => ipcRenderer.invoke("jarvis:browser:openJarvisBrowser", url),
    setGrabMode: (webContentsId, on) => ipcRenderer.invoke("jarvis:browser:setGrabMode", webContentsId, on),
    awaitGrabSelection: (webContentsId) => ipcRenderer.invoke("jarvis:browser:awaitGrabSelection", webContentsId),
    captureSelectionScreenshot: (webContentsId, rect) =>
      ipcRenderer.invoke("jarvis:browser:captureSelectionScreenshot", webContentsId, rect),
    cancelGrab: (webContentsId) => ipcRenderer.invoke("jarvis:browser:cancelGrab", webContentsId),
    startCoverage: (webContentsId) => ipcRenderer.invoke("jarvis:browser:startCoverage", webContentsId),
    stopCoverage: (webContentsId) => ipcRenderer.invoke("jarvis:browser:stopCoverage", webContentsId),
  },
  files: {
    chooseDirectory: () => ipcRenderer.invoke("jarvis:files:chooseDirectory"),
  },
  // Idioma escolhido na UI web ("pt" | "en" | "es"). O main grava e redesenha o texto NATIVO
  // (bandeja, menus, diálogos, tela de endereço), que a tradução da página não alcança. A UI chama
  // no boot e a cada troca, sempre via window.jarvis?.setLanguage?.(lang) — LEI 2.
  setLanguage: (lang) => ipcRenderer.invoke("jarvis:lang:set", lang),
  // Bolinha de voz e atalho global (src/widget): a página informa o estado ("idle", "listening"…) e
  // recebe o pedido de falar ou parar. A conversa em si continua toda na página.
  voice: {
    presence: (state) => ipcRenderer.send("jarvis:presence", String(state)),
    onToggle: (cb) => {
      const h = () => { try { cb(); } catch { /* a UI handler must not kill the bridge */ } };
      ipcRenderer.on("jarvis:voice:toggle", h);
      return () => ipcRenderer.removeListener("jarvis:voice:toggle", h);
    },
  },
  // Auto-update surfaced IN the web UI: check on demand, listen to progress, install when the user
  // says so. Every method resolves to {state:"unsupported"} in a dev run / plain browser, so the UI
  // just hides the controls (LEI 2: absent capability is a detectable no-op).
  updater: {
    check: () => ipcRenderer.invoke("jarvis:updater:check"),
    install: () => ipcRenderer.invoke("jarvis:updater:install"),
    onEvent: (cb) => {
      const h = (_e, payload) => { try { cb(payload); } catch { /* a UI handler must not kill the bridge */ } };
      ipcRenderer.on("jarvis:updater:event", h);
      return () => ipcRenderer.removeListener("jarvis:updater:event", h);
    },
  },
}

contextBridge.exposeInMainWorld("jarvis", Object.freeze(bridge))
