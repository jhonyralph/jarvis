// Jarvis desktop shell — Electron main process (Phase 0).
//
// Strategy (see docs/specs/DSK-01-12-desktop-design-mode.md):
//   - This is a rich CLIENT, not a rewrite. Hub/Runner stay authoritative; this window just
//     loads the LIVE Hub UI (same "OTA / reload is the deploy" model as the Capacitor app).
//   - It reaches the Hub only over the operator's private network (Tailscale/loopback).
//     LEI 5: no cloud relay, no external endpoint.
//   - Phase 0 exposes ONLY shell identity via preload (window.jarvis). Design Mode (webviewTag,
//     capturePage, the browser bridge) is kept behind the audited preload surface.
//
// Runs with no build step: `npm install && npm start`.

const { app, BrowserWindow, shell, ipcMain, webContents, Menu, clipboard, dialog, session, globalShortcut, screen } = require("electron")
const path = require("node:path")
const http = require("node:http")
const { spawn } = require("node:child_process")
const { registerBrowserIpc } = require("./src/browser/register-browser-ipc")
const { registerUpdaterIpc } = require("./src/updater/register-updater-ipc")
const { createTray } = require("./src/control/tray")
const { createVoiceWidget } = require("./src/widget/voice-widget")
const { installMediaPermission } = require("./src/shared/media-permission")
const { createLogger } = require("./src/shared/logger")
// Texto nativo (menus, diálogos, bandeja, tela de endereço) no idioma escolhido na UI web. O idioma
// fica em userData/preferences.json e vale desde o boot, antes de haver Hub; sem escolha gravada,
// segue o idioma do SO (ver src/shared/i18n.js e src/shared/register-lang-ipc.js).
const { t, translate, getLang, setLang, readSavedLang, resolveInitialLang } = require("./src/shared/i18n")
const { registerLangIpc } = require("./src/shared/register-lang-ipc")

// Log em ARQUIVO, não só no console. Aberto por duplo clique não existe stdout, então todo
// `console.log` daqui sempre se perdeu — e um "do nada fechou" ficava sem UMA linha do app para ler
// (ver o cabeçalho de src/shared/logger.js). `app.getPath("logs")` é ~/Library/Logs/Jarvis no macOS,
// %APPDATA%\Jarvis\logs no Windows e ~/.config/Jarvis/logs no Linux — o lugar que o SO reserva para
// isso, e o primeiro que alguém olha. Criado tarde (depois do whenReady) porque getPath exige o app
// pronto; até lá, `log` é o console.
let log = createLogger({ dir: "", io: { mkdir() {}, append() {}, size: () => 0, rename() {}, remove() {}, readdir: () => [], mtimeMs: () => 0 } })

// Where the live Hub UI lives. Same env name as the Capacitor shell (mobile/capacitor.config.ts).
// Normalizado/validado: um valor em formato errado não falha alto — o app entraria no loop de
// reconexão e ficaria numa tela vazia sem dizer o porquê (ver src/shared/hub-url.js).
// Ordem de resolução (regra única em src/shared/hub-config.js, testada lá):
//   o que o usuário salvou NO APP > env JARVIS_APP_HUB_URL > Hub do runner desta máquina > loopback.
// O passo do runner existe porque numa máquina só-runner não há Hub em 127.0.0.1:4577; o primeiro
// existe porque, sem ele, corrigir o endereço exigia sair do app e rodar PowerShell.
const { normalizeHubUrl, readRunnerHubUrl, DEFAULT_HUB_URL } = require("./src/shared/hub-url")
const { readSavedHubUrl, resolveHubTarget, sourceLabel } = require("./src/shared/hub-config")
const { registerSetupIpc, probe } = require("./src/setup/register-setup-ipc")

/** Estado mutável: salvar um endereço novo na tela de configuração re-resolve tudo sem reiniciar. */
let hubTarget = { url: "http://127.0.0.1:4577", source: "fallback", sourceLabel: sourceLabel("fallback"), usedFallback: true, candidates: [] }
/** Último erro de carga ({code, desc}), para a tela de configuração explicar o que aconteceu. Guarda
 *  os dados crus, não a frase: a frase é montada na leitura, no idioma vigente naquele momento. */
let lastLoadFailure
function describeLoadFailure() {
  if (!lastLoadFailure) return undefined
  const { code, desc } = lastLoadFailure
  return `${t("load.errorCode", { code })}${desc ? " — " + desc : ""}`
}
/** Esta maquina HOSPEDA um Hub? So o loopback responder prova isso — e prova barato (recusa de
 *  conexao volta na hora quando nao ha nada escutando). Nunca lanca: sem resposta = nao hospeda. */
async function detectLocalHub() {
  try { return (await probe(DEFAULT_HUB_URL, 1500)).ok ? DEFAULT_HUB_URL : undefined }
  catch { return undefined }
}
async function resolveHub() {
  hubTarget = resolveHubTarget({
    saved: readSavedHubUrl(app.getPath("userData")),
    env: process.env.JARVIS_APP_HUB_URL,
    localHub: await detectLocalHub(),
    runner: readRunnerHubUrl(),
    normalize: normalizeHubUrl,
  })
  if (hubTarget.warning) log.warn("hub_target_aviso", { detail: hubTarget.warning })
  // O endereço E a origem dele: metade das investigações começa em "contra qual Hub isso falou?".
  log.info("hub_target", { url: hubTarget.url, origem: hubTarget.source, rotulo: hubTarget.sourceLabel, candidatos: hubTarget.candidates.length })
  return hubTarget
}
const hubUrl = () => hubTarget.url

// Retry loading the Hub UI with backoff — the Hub may still be starting, or a remote Hub may be
// briefly unreachable on the tailnet. We never fabricate state; we just keep trying to connect.
const RELOAD_BASE_MS = 1500
const RELOAD_MAX_MS = 15000

/** @type {BrowserWindow | null} */
let mainWindow = null
/** @type {BrowserWindow | null} */
let jarvisBrowserWindow = null
const JARVIS_BROWSER_PARTITION = "persist:jarvis-browser"
const browserDownloadSessions = new WeakSet()
let reloadTimer = null
let reloadDelay = RELOAD_BASE_MS
/** @type {{destroy:()=>void, refresh?:()=>void, notify:(text:string)=>void}|null} */
let tray = null
/** @type {ReturnType<typeof createVoiceWidget>|null} */
let voiceWidget = null
/** A página do Hub, ou null quando a janela mostra outra coisa (tela de endereço, sem conexão). */
function hubPage() {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  try { return new URL(mainWindow.webContents.getURL()).origin === new URL(hubUrl()).origin ? mainWindow.webContents : null } catch { return null }
}
app.isQuitting = false

/**
 * A UI web trocou o idioma (window.jarvis.setLanguage): redesenha o que o main JÁ pôs na tela.
 * Menu de contexto, diálogos e notificações são montados na hora do uso e não precisam de nada; a
 * tela de endereço lê o idioma ao abrir.
 */
function onLanguageChanged(lang, prev) {
  log.info("idioma_trocado", { de: prev, para: lang })
  if (tray && tray.refresh) tray.refresh()
  if (voiceWidget) voiceWidget.refresh()
  // O título do navegador do Jarvis só é nosso até a página impor o dela; troca apenas se ainda
  // for o texto padrão do idioma anterior, para não apagar o título de um site.
  const w = jarvisBrowserWindow
  if (w && !w.isDestroyed() && w.getTitle() === translate(prev, "browser.title")) w.setTitle(t("browser.title"))
}

/** Show/focus the window (recreating it if it was destroyed) — used by the tray and notifications. */
function showWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus() }
  else createWindow(true)
}
/** Real quit (tray "Sair"): a plain window close only HIDES to the tray. */
function quitApp() {
  app.isQuitting = true
  if (voiceWidget) { voiceWidget.destroy(); voiceWidget = null }
  if (tray) { tray.destroy(); tray = null }
  app.quit()
}

function webUrl(value) {
  try { const u = new URL(String(value || "")); return /^https?:$/.test(u.protocol) ? u.toString() : "" }
  catch { return "" }
}

/** Native context menu for the Hub and the persistent Jarvis browser. */
function installNativeContextMenu(win) {
  if (!win || win.isDestroyed()) return
  win.webContents.on("context-menu", (_event, params) => {
    // Montado a cada clique, então já sai no idioma corrente. Os itens com `role` levam `label`
    // próprio: o rótulo padrão do Electron é inglês fixo, e o menu saía misturado.
    const items = []
    if (params.isEditable) items.push({ role: "cut", label: t("ctx.cut") }, { role: "copy", label: t("ctx.copy") }, { role: "paste", label: t("ctx.paste") }, { type: "separator" }, { role: "selectAll", label: t("ctx.selectAll") })
    else if (params.selectionText) items.push({ role: "copy", label: t("ctx.copy") })
    if (params.linkURL) {
      if (items.length) items.push({ type: "separator" })
      items.push({ label: t("ctx.copyLink"), click: () => clipboard.writeText(params.linkURL) })
      items.push({ label: t("ctx.openLink"), click: () => { const u = webUrl(params.linkURL); if (u) void shell.openExternal(u) } })
    }
    if (params.mediaType === "image" && params.srcURL) {
      if (items.length) items.push({ type: "separator" })
      items.push({ label: t("ctx.copyImage"), click: () => { try { win.webContents.copyImageAt(params.x, params.y) } catch { clipboard.writeText(params.srcURL) } } })
      items.push({ label: t("ctx.openImage"), click: () => { const u = webUrl(params.srcURL); if (u) void shell.openExternal(u) } })
    }
    if (process.env.NODE_ENV !== "production") {
      if (items.length) items.push({ type: "separator" })
      items.push({ role: "toggleDevTools", label: t("ctx.devTools") })
    }
    if (!items.length) items.push({ role: "reload", label: t("ctx.reload") })
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}

function installBrowserWindow(win) {
  installNativeContextMenu(win)
  win.webContents.setWindowOpenHandler(({ url }) => {
    const safe = webUrl(url)
    if (!safe) { if (url) void shell.openExternal(url); return { action: "deny" } }
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        webPreferences: { partition: JARVIS_BROWSER_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
      },
    }
  })
  win.webContents.on("will-navigate", (event, url) => {
    if (!webUrl(url)) { event.preventDefault(); if (url) void shell.openExternal(url) }
  })
  const browserSession = win.webContents.session
  if (!browserDownloadSessions.has(browserSession)) {
    browserDownloadSessions.add(browserSession)
    browserSession.on("will-download", (event, item, contents) => {
      const owner = BrowserWindow.fromWebContents(contents) || jarvisBrowserWindow || win
      const defaultPath = path.join(app.getPath("downloads"), item.getFilename())
      void dialog.showSaveDialog(owner, { defaultPath, title: t("dialog.saveDownload") }).then(({ canceled, filePath }) => {
        if (canceled || !filePath) { item.cancel(); return }
        item.setSavePath(filePath)
      }).catch(() => item.cancel())
    })
  }
  win.on("closed", () => { if (jarvisBrowserWindow === win) jarvisBrowserWindow = null })
}

async function openJarvisBrowser(url) {
  const safe = webUrl(url)
  if (!safe) return { ok: false, error: t("browser.invalidUrl") }
  if (!jarvisBrowserWindow || jarvisBrowserWindow.isDestroyed()) {
    jarvisBrowserWindow = new BrowserWindow({
      show: false,
      width: 1280,
      height: 860,
      minWidth: 800,
      minHeight: 600,
      title: t("browser.title"),
      autoHideMenuBar: false,
      webPreferences: { partition: JARVIS_BROWSER_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    })
    installBrowserWindow(jarvisBrowserWindow)
    jarvisBrowserWindow.once("ready-to-show", () => { if (jarvisBrowserWindow && !jarvisBrowserWindow.isDestroyed()) jarvisBrowserWindow.show() })
  }
  if (jarvisBrowserWindow.webContents.getURL() !== safe) await jarvisBrowserWindow.loadURL(safe)
  if (!jarvisBrowserWindow.isVisible()) jarvisBrowserWindow.show()
  jarvisBrowserWindow.focus()
  return { ok: true }
}

// Falha de carga pintava a janela de `backgroundColor` e pronto: preto, para sempre, sem UMA palavra.
// Depois virou uma tela de texto que só EXPLICAVA o problema e mandava rodar PowerShell. Agora é uma
// tela que RESOLVE: setup.html edita o endereço, testa a conexão e reconecta sem sair do app — a
// primeira coisa que alguém precisa fazer numa máquina onde o app ainda não sabe onde fica o Hub.
let showingError = false
function showSetupPage(code, desc) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  lastLoadFailure = code === undefined ? undefined : { code, desc }
  showingError = true
  // Fica em src/setup/ e não na raiz de propósito: o electron-builder empacota `main.js`,
  // `preload.js` e `src/**/*` — um arquivo solto na raiz NÃO entraria no instalador, e a tela de
  // recuperação existiria só no `npm start` de desenvolvimento.
  // O idioma vai na query: a tela abre antes de haver Hub (logo, antes de a UI web dizer o idioma)
  // e lê os textos do mesmo src/shared/i18n.js, carregado como <script> na própria página.
  mainWindow.loadFile(path.join(__dirname, "src", "setup", "setup.html"), { query: { lang: getLang() } }).catch((e) => {
    // Se até a tela de recuperação falhar, o pior desfecho possível é a janela preta de novo. Um
    // texto mínimo, sem arquivo e sem script, ainda diz onde mexer.
    log.error("setup_page_falhou", { detail: e && e.message })
    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]))
    const failure = describeLoadFailure()
    // Os valores entram já escapados e as frases são constantes do i18n.js — nada vindo de fora
    // chega cru ao HTML.
    const tried = t("offline.tried", { url: `<b style="color:#7ecbff;word-break:break-all">${esc(hubUrl())}</b>`, source: esc(sourceLabel(hubTarget.source)) })
    const hint = t("offline.hint", { menu: `<b>${esc(t("tray.hubConfig"))}</b>`, env: "<code>JARVIS_APP_HUB_URL</code>" })
    const html = `<!doctype html><html lang="${esc(getLang())}"><meta charset="utf-8"><title>Jarvis</title>
      <body style="margin:0;background:#0b0b0d;color:#e6e6e6;font:15px/1.6 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">
      <div style="max-width:620px;padding:32px">
      <h1 style="font-size:19px;margin:0 0 10px">${esc(t("offline.heading"))}</h1>
      <p>${tried}${failure ? " — " + esc(failure) : ""}.</p>
      <p style="color:#9aa4b2;font-size:13.5px">${hint}</p></div>`
    mainWindow.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)).catch(() => {})
  })
}

// Antes isto recarregava a URL do Hub às cegas a cada backoff. Com uma tela de configuração no lugar
// da tela de texto isso virou um bug: o recarregamento arrancava o usuário do formulário no meio da
// digitação. Agora o backoff só SONDA o /health; a janela só é trocada quando o Hub responde de
// verdade — o "assim que o Hub responder, esta tela sai" continua valendo, sem atropelar ninguém.
function scheduleReload() {
  if (reloadTimer) return
  reloadTimer = setTimeout(async () => {
    reloadTimer = null
    if (!mainWindow || mainWindow.isDestroyed()) return
    await resolveHub() // o Hub local pode ter subido agora; ele tem precedencia sobre o do runner
    const alive = await probe(hubUrl(), 3000)
    if (alive.ok) { showingError = false; lastLoadFailure = undefined; mainWindow.loadURL(hubUrl()).catch(() => {}) }
    else scheduleReload()
  }, reloadDelay)
  reloadDelay = Math.min(reloadDelay * 2, RELOAD_MAX_MS)
}

/** Re-resolve a precedência e conecta já — usado pela tela de configuração ao salvar/limpar/tentar. */
async function rereadAndReload() {
  await resolveHub()
  if (reloadTimer) { clearTimeout(reloadTimer); reloadTimer = null }
  reloadDelay = RELOAD_BASE_MS
  if (!mainWindow || mainWindow.isDestroyed()) return createWindow(true)
  showingError = false
  lastLoadFailure = undefined
  mainWindow.loadURL(hubUrl()).catch(() => {})
}

function createWindow(show = true) {
  mainWindow = new BrowserWindow({
    show, // `--tray` / launched-at-login starts hidden (tray only)
    width: 1280,
    height: 860,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: "#0b0b0d",
    title: "Jarvis",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true, // LEI 8: the page can't reach Node/main except through the audited bridge.
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true, // Design Mode's embedded <webview> preview (Phase 1).
      // Pass the shell version to preload (preload is sandboxed and can't require package.json).
      additionalArguments: [`--jarvis-shell-version=${app.getVersion()}`],
    },
  })

  // LEI 8: Design Mode's preview <webview> guests get NO preload and NO Node, so a hostile preview
  // page can never reach the window.jarvis bridge or the main process.
  mainWindow.webContents.on("will-attach-webview", (_event, webPreferences) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
  })

  // Open target=_blank / external origins in the real browser, never a new Electron window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: "deny" }
  })
  // Any navigation to a DIFFERENT origin than the Hub goes to the system browser too.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin !== new URL(hubUrl()).origin) {
        event.preventDefault()
        void shell.openExternal(url)
      }
    } catch {
      /* malformed URL — let Electron handle it */
    }
  })
  installNativeContextMenu(mainWindow)

  mainWindow.webContents.on("did-navigate", () => { if (voiceWidget) voiceWidget.pageLeft() })
  mainWindow.webContents.on("did-finish-load", () => {
    if (showingError) return          // a tela de erro nao conta como conexao: nao zera o backoff
    reloadDelay = RELOAD_BASE_MS // reset backoff once we're connected
  })
  mainWindow.webContents.on("did-fail-load", (_e, errorCode, desc, _url, isMainFrame) => {
    // -3 is ERR_ABORTED (e.g. a redirect) — not a real failure.
    if (isMainFrame && errorCode !== -3) {
      log.warn("hub_load_falhou", { code: errorCode, detail: desc, url: hubUrl() })
      showSetupPage(errorCode, desc); scheduleReload()
    }
  })

  // O evento que FALTOU em 2026-10-13: o renderer morreu com SIGSEGV num Mac Intel, a janela
  // sumiu e o único vestígio foi um crash report do macOS com símbolos chutados. `reason` aqui
  // separa de uma vez "crashed" (bug do Chromium/GPU) de "oom" e de "killed" — três causas com
  // três conversas diferentes, que sem esta linha são indistinguíveis.
  mainWindow.webContents.on("render-process-gone", (_e, details) => {
    if (voiceWidget) voiceWidget.pageLeft()
    log.error("render_process_gone", { reason: details && details.reason, exitCode: details && details.exitCode, url: hubUrl() })
  })
  mainWindow.webContents.on("unresponsive", () => log.warn("janela_travada", { url: hubUrl() }))
  mainWindow.webContents.on("responsive", () => log.info("janela_respondeu"))

  // Closing the window HIDES it to the tray (Jarvis keeps running in the background); real quit is the
  // tray "Sair" (quitApp sets app.isQuitting first).
  mainWindow.on("close", (e) => {
    if (!app.isQuitting) { e.preventDefault(); mainWindow.hide() }
  })
  mainWindow.on("closed", () => {
    mainWindow = null
  })

  mainWindow.loadURL(hubUrl()).catch(() => scheduleReload())
}

// O app nunca subiu nada: so apontava para uma URL. Abrir o Jarvis sem Hub no ar nao serve para nada.
// Quem cria o processo e o Agendador de Tarefas, entao o Hub NAO e filho do Electron e sobrevive ao
// `app.quit()` por construcao — e nada aqui pode mata-lo na saida (ver `window-all-closed` no fim).
function ensureHubUp() {
  if (process.platform !== "win32") return           // so o Windows tem servico/tarefa JarvisHub
  // Sonda o LOOPBACK, nao `hubUrl()`: desde que a janela passou a poder apontar para outro endereco,
  // olhar para a URL configurada fazia a maquina do Hub parar de subir o proprio Hub — bastava o
  // endereco resolvido ser o nome do tailnet (que e ESTA maquina). Numa maquina so-runner o comando
  // abaixo nao acha servico nem tarefa e nao faz nada: o custo e um powershell que sai em branco.
  const req = http.get(`${DEFAULT_HUB_URL}/health`, { timeout: 1500 }, (res) => { res.resume() })
  const start = () => {
    try {
      spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        // Servico quando existe, tarefa quando nao. A migracao para servico do Windows DESATIVA a
        // tarefa homonima, e `Start-ScheduledTask` numa tarefa Disabled falha calado — era por isso
        // que abrir o Jarvis so dizia "nada rodando" em vez de subir o Hub. Decidido em tempo de
        // execucao para servir maquina migrada e nao migrada com o mesmo comando.
        "-Command", "if (Get-Service -Name 'JarvisHub' -ErrorAction SilentlyContinue) { Start-Service -Name 'JarvisHub' } else { Start-ScheduledTask -TaskName 'JarvisHub' }"],
        { detached: true, stdio: "ignore", windowsHide: true }).unref()
      log.info("hub_disparado", { via: "JarvisHub (servico ou tarefa)" })
    } catch (e) { log.error("hub_disparo_falhou", { detail: e && e.message }) }
  }
  req.on("timeout", () => { req.destroy(); start() })
  req.on("error", start)
}

// Single instance: pressing Windows→Jarvis (or launching again) focuses the running tray app instead
// of opening a second window/tray.
const HAS_LOCK = app.requestSingleInstanceLock()
if (!HAS_LOCK) app.quit()
app.on("second-instance", () => showWindow())

app.whenReady().then(async () => {
  if (!HAS_LOCK) return
  // O log de verdade começa aqui: `getPath` exige o app pronto. Da primeira linha em diante tudo
  // vai para disco; o que acontece antes disto (resolução de módulo, single-instance) só pode ser
  // visto pelo console, e é justamente a parte que não falha em produção.
  log = createLogger({ dir: app.getPath("logs") })
  // Identidade da máquina numa linha. Na investigação de 2026-10-13 cada um destes campos teve de
  // ser descoberto na mão (lipo, PlistBuddy, sw_vers, spctl) para responder "é o binário certo para
  // este processador?". Agora a primeira linha do log responde.
  log.info("app_boot", {
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    plataforma: process.platform,
    arch: process.arch,                            // x64 num Mac Intel; arm64 traduzido apareceria aqui
    empacotado: app.isPackaged,                    // dev run não auto-atualiza; explica "travado uma versão atrás"
    pid: process.pid,
    logs: app.getPath("logs"),
  })
  log.purgeOld()
  // Exceção não tratada no main é o modo de falha mais caro: o app morre inteiro, sem janela e sem
  // crash report do SO (o processo sai limpo). Era invisível por completo.
  process.on("uncaughtException", (e) => log.error("main_uncaught", { detail: e && e.message, stack: e && String(e.stack || "").split("\n").slice(0, 6).join(" | ") }))
  process.on("unhandledRejection", (e) => log.error("main_unhandled_rejection", { detail: e && (e.message || String(e)) }))
  // GPU/utility: num Mac Intel sem GPU dedicada o processo de GPU é suspeito frequente, e a sua
  // morte não aparece em `render-process-gone`.
  app.on("child-process-gone", (_e, d) => log.error("child_process_gone", { type: d && d.type, name: d && d.name, reason: d && d.reason, exitCode: d && d.exitCode }))
  app.on("before-quit", () => log.info("app_quit", { uptimeS: Math.round(process.uptime()) }))
  // Idioma ANTES do primeiro texto nativo (bandeja, tela de endereço): o que o usuário escolheu na
  // UI web e ficou gravado, senão o do SO. `getLocale` também exige o app pronto.
  setLang(resolveInitialLang({ saved: readSavedLang(app.getPath("userData")), locale: app.getLocale() }))
  log.info("idioma", { lang: getLang(), locale: app.getLocale() })
  await resolveHub() // precisa do app pronto para `getPath("userData")`; define o alvo antes da 1a janela
  registerSetupIpc({
    ipcMain,
    userDataDir: app.getPath("userData"),
    hubState: () => hubTarget,
    lastError: describeLoadFailure,
    rereadAndReload,
  })
  registerLangIpc({ ipcMain, userDataDir: app.getPath("userData"), onChange: onLanguageChanged })
  ipcMain.handle("jarvis:browser:openJarvisBrowser", (_event, url) => openJarvisBrowser(url))
  ipcMain.handle("jarvis:files:chooseDirectory", async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender) || mainWindow
    const result = await dialog.showOpenDialog(owner, { title: t("dialog.addFolder"), properties: ["openDirectory", "createDirectory"] })
    return result.canceled ? "" : (result.filePaths[0] || "")
  })
  registerBrowserIpc({ ipcMain, webContents })
  installMediaPermission({
    session: session.defaultSession, hubUrl, log,
    isMainWindow: (contents) => !!mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents,
  })
  // Auto-update is driven by the web UI (banner + "check" + "restart and install"), so the user
  // sees it in the same place as everything else instead of a native dialog. Packaged builds only;
  // a dev run reports "unsupported" and the UI simply hides the controls.
  const updater = registerUpdaterIpc({
    ipcMain,
    isPackaged: () => app.isPackaged,
    getWindow: () => mainWindow,
    log,
  })
  // Launched at login (or with --tray) → start hidden in the tray; otherwise show the window.
  try { ensureHubUp() } catch (e) { log.error("ensure_hub_falhou", { detail: e && e.message }) }   // fire-and-forget: nunca bloqueia a janela
  const startHidden = process.argv.includes("--tray") || app.getLoginItemSettings().wasOpenedAtLogin
  createWindow(!startHidden)
  try {
    voiceWidget = createVoiceWidget({
      BrowserWindow, globalShortcut, screen, ipcMain, hubPage, showWindow, log,
      userDataDir: app.getPath("userData"),
      onChange: () => { if (tray && tray.refresh) tray.refresh() },
      warn: (text) => { if (tray) tray.notify(text); else log.warn("widget_aviso", { detail: text }) },
    })
  } catch (e) { log.error("widget_falhou", { detail: e && e.message }) }
  try {
    tray = createTray({
      showWindow, quit: quitApp, voice: voiceWidget,
      // Abre a tela de endereço a pedido, não só depois de uma falha de carga: dá para corrigir o
      // Hub mesmo com a janela conectada em outro (ou escondida no tray).
      openHubSetup: () => { showWindow(); showSetupPage() },
    })
  } catch (e) { log.error("tray_falhou", { detail: e && e.message }) }
  updater.checkOnBoot()
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(true); else showWindow()
  })
})

// With the tray, closing the last window does NOT quit — Jarvis stays in the background. Quit is the
// tray "Sair" (quitApp). Keeping the process alive on all platforms is the whole point of the tray.
app.on("window-all-closed", () => { /* intentionally no-op: the tray keeps Jarvis running */ })
