// Textos NATIVOS do shell (bandeja, menus, diálogos, notificações, tela de endereço) em pt/en/es.
//
// Por que existe: a UI web que o app carrega do Hub já troca de idioma, mas tudo que o Electron
// desenha sozinho era português fixo — quem escolhia inglês na UI continuava vendo "Sair",
// "Reiniciar Hub" e "Salvar download". O idioma vem da UI web (window.jarvis.setLanguage, ver
// src/shared/register-lang-ipc.js) e fica gravado em userData para valer já no próximo boot, antes
// de haver Hub conectado.
//
// Regras:
//   - chave estável -> texto; `{nome}` é interpolado por `t(chave, { nome })`;
//   - chave ausente num idioma cai no pt (o idioma de origem), e chave ausente em tudo devolve a
//     própria chave — um texto faltando nunca derruba o main;
//   - nomes de produto (Jarvis, Hub, Runner) e nomes de env/arquivo não se traduzem.
//
// Nada aqui requer `electron`, e o arquivo também roda como <script> clássico na tela de endereço
// (src/setup/setup.html): por isso o invólucro UMD no fim — uma tabela só, sem cópia no renderer
// que divergiria na primeira mudança. A persistência usa `require` só dentro das funções, então o
// navegador nunca a executa.

(function (root, factory) {
  if (typeof module === "object" && module && module.exports) module.exports = factory();
  else root.JarvisI18n = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const LANGS = ["pt", "en", "es"];
  const DEFAULT_LANG = "pt";
  const PREFS_FILE = "preferences.json";

  const STRINGS = {
    pt: {
      // Menu de contexto (main.js). Os itens com `role` ganham rótulo próprio: o padrão do Electron
      // é inglês fixo, e o menu saía meio "Copy", meio "Copiar link".
      "ctx.cut": "Recortar",
      "ctx.copy": "Copiar",
      "ctx.paste": "Colar",
      "ctx.selectAll": "Selecionar tudo",
      "ctx.reload": "Recarregar",
      "ctx.devTools": "Ferramentas do desenvolvedor",
      "ctx.copyLink": "Copiar link",
      "ctx.openLink": "Abrir link no navegador do sistema",
      "ctx.copyImage": "Copiar imagem",
      "ctx.openImage": "Abrir imagem no navegador do sistema",
      // Diálogos e janelas (main.js)
      "dialog.saveDownload": "Salvar download",
      "dialog.addFolder": "Adicionar pasta ao Explorer",
      "browser.title": "Navegador Jarvis",
      "browser.invalidUrl": "URL inválida; o navegador do Jarvis aceita apenas http(s).",
      "load.errorCode": "erro {code}",
      // Página mínima quando nem a tela de endereço abre (main.js)
      "offline.heading": "Não consegui falar com o Hub",
      "offline.tried": "Tentei {url} ({source})",
      "offline.hint": "A tela de configuração não abriu. Use o ícone do Jarvis na bandeja → {menu}, ou defina {env}.",
      // Origem do endereço do Hub (hub-config.js)
      "source.app": "configurado no app",
      "source.env": "JARVIS_APP_HUB_URL",
      "source.local": "Hub desta máquina (127.0.0.1)",
      "source.runner": "runner desta máquina (~/.jarvis/runner.env)",
      "source.fallback": "padrão",
      // Validação do endereço (hub-url.js)
      "hubUrl.invalid": "JARVIS_APP_HUB_URL inválida ({value}); usando {fallback}",
      "hubUrl.badScheme": "JARVIS_APP_HUB_URL precisa ser http(s) (recebi {protocol}//); usando {fallback}",
      "hubUrl.noHost": "JARVIS_APP_HUB_URL sem host ({value}); usando {fallback}",
      // Teste de conexão e gravação (register-setup-ipc.js)
      "net.invalidAddress": "endereço inválido",
      "net.noResponse": "sem resposta",
      "net.timeout": "sem resposta em {ms} ms",
      "net.refused": "conexão recusada (nada escutando nessa porta)",
      "net.notFound": "nome não resolvido (o Tailscale desta máquina está conectado?)",
      "net.unreachable": "sem resposta (host inalcançável)",
      "net.badCert": "certificado inválido",
      "setup.emptyAddress": "endereço vazio",
      "setup.writeFailed": "não consegui gravar a configuração",
      // Tela de endereço do Hub (setup.html / setup.js)
      "setup.docTitle": "Jarvis — endereço do Hub",
      "setup.heading": "Endereço do Hub",
      "setup.sub": "Este app é só a janela: quem guarda tudo é o Hub. Aponte para a máquina onde ele roda.",
      "setup.urlLabel": "Endereço (ex.: {ex1} ou {ex2})",
      "setup.example": "https://meu-hub.ts.net",
      "setup.save": "Salvar e conectar",
      "setup.test": "Testar conexão",
      "setup.clear": "Usar o padrão do sistema",
      "setup.retry": "Tentar de novo",
      "setup.candidatesHeading": "Endereços que encontrei nesta máquina",
      "setup.noCandidates": "Nenhum endereço configurado ainda — sem isso o app usa {url}, que só existe na máquina do Hub.",
      "setup.invalidValue": "{value} (inválido)",
      "setup.inUse": "em uso",
      "setup.ignored": "ignorado",
      "setup.loadError": "Não consegui carregar {url} ({source}) — {error}",
      "setup.noBridge": "Esta tela precisa do app do Jarvis (a ponte window.jarvis.hub não está disponível aqui).",
      "setup.testing": "Testando…",
      "setup.saving": "Salvando…",
      "setup.clearing": "Limpando…",
      "setup.connecting": "Conectando…",
      "setup.testEmpty": "Digite um endereço para testar.",
      "setup.testOk": "Respondeu: {url} (HTTP {status}).",
      "setup.testFail": "Não respondeu: {url} — {error}",
      "setup.saveEmpty": "Digite um endereço, ou use “{clear}”.",
      "setup.saveFailed": "Não consegui salvar.",
      "setup.saved": "Salvo: {url}. Conectando…",
      "setup.clearFailed": "Não consegui limpar.",
      "setup.cleared": "Escolha local removida. Agora vale: {url} ({source}).",
      "setup.trying": "Tentando conectar…",
      // Estado na bandeja (status.js)
      "status.hubUp": "Hub no ar",
      "status.hubDown": "Hub OFFLINE",
      "status.runnerUp": "Runner ativo",
      "status.runnerDown": "Runner parado",
      "status.nothing": "Jarvis não detectado nesta máquina",
      // Menu da bandeja (status.js)
      "tray.open": "Abrir Jarvis",
      "tray.hubRestart": "Reiniciar Hub",
      "tray.hubStart": "Iniciar Hub",
      "tray.updateRunners": "Atualizar máquinas",
      "tray.logsHub": "Abrir log do Hub",
      "tray.runnerStop": "Parar Runner",
      "tray.runnerStart": "Iniciar Runner",
      "tray.runnerUpdate": "Atualizar esta máquina (git pull + reiniciar)",
      "tray.logsRunner": "Abrir log do Runner",
      "tray.none": "Nada rodando — inicie o Hub/Runner",
      "tray.hubConfig": "Configurar endereço do Hub…",
      "tray.login": "Iniciar no logon",
      "tray.quit": "Sair",
      // Bolinha de voz e atalho global (src/widget)
      "tray.widget": "Mostrar a bolinha de voz",
      "tray.voiceShortcut": "Atalho para falar ou parar ({keys})",
      "widget.idle": "Pronto",
      "widget.listening": "Escutando…",
      "widget.thinking": "Pensando…",
      "widget.working": "Usando ferramenta…",
      "widget.speaking": "Falando…",
      "widget.waiting_user": "Aguardando você",
      "widget.offline": "Sem conexão",
      "widget.hint": "Clique para falar ou parar · botão direito abre o Jarvis",
      "widget.shortcutTaken": "Não consegui usar {keys}: outro programa já usa esse atalho.",
      // Notificações (tray.js / register-control-ipc.js)
      "notify.hubRestarting": "Reiniciando o Hub…",
      "notify.hubStarting": "Iniciando o Hub… o boot pode levar alguns minutos.",
      "notify.updatingRunners": "Enviando atualização às máquinas…",
      "notify.runnerUpdating": "Atualizando esta máquina (git pull + reiniciar)…",
      "notify.hubOfflineTitle": "Jarvis — Hub offline",
      "notify.hubOfflineBody": "O Hub parou de responder. Clique para abrir e verificar.",
      // Atualização automática (register-updater-ipc.js) — vai para o banner da UI web
      "updater.noArchMac": "esta versão não traz instalador para a arquitetura deste Mac ({arch}). Baixe o pacote certo na página de releases — a atualização automática volta a funcionar na próxima versão que publicar as duas.",
      "updater.noInstaller": "esta versão não traz um instalador aplicável a esta máquina. Baixe o pacote na página de releases.",
      "updater.unsigned": "a atualização baixada não pôde ser aplicada porque o app não é assinado — no macOS a atualização é MANUAL: baixe o novo DMG na página de releases.",
      "updater.nothingDownloaded": "nenhuma atualização baixada ainda",
      // Ponte de idioma (register-lang-ipc.js)
      "lang.unsupported": "idioma não suportado: {value}",
    },
    en: {
      "ctx.cut": "Cut",
      "ctx.copy": "Copy",
      "ctx.paste": "Paste",
      "ctx.selectAll": "Select all",
      "ctx.reload": "Reload",
      "ctx.devTools": "Developer tools",
      "ctx.copyLink": "Copy link",
      "ctx.openLink": "Open link in system browser",
      "ctx.copyImage": "Copy image",
      "ctx.openImage": "Open image in system browser",
      "dialog.saveDownload": "Save download",
      "dialog.addFolder": "Add folder to Explorer",
      "browser.title": "Jarvis Browser",
      "browser.invalidUrl": "Invalid URL; the Jarvis browser only accepts http(s).",
      "load.errorCode": "error {code}",
      "offline.heading": "Couldn't reach the Hub",
      "offline.tried": "Tried {url} ({source})",
      "offline.hint": "The setup screen didn't open. Use the Jarvis tray icon → {menu}, or set {env}.",
      "source.app": "set in the app",
      "source.env": "JARVIS_APP_HUB_URL",
      "source.local": "This machine's Hub (127.0.0.1)",
      "source.runner": "this machine's runner (~/.jarvis/runner.env)",
      "source.fallback": "default",
      "hubUrl.invalid": "Invalid JARVIS_APP_HUB_URL ({value}); using {fallback}",
      "hubUrl.badScheme": "JARVIS_APP_HUB_URL must be http(s) (got {protocol}//); using {fallback}",
      "hubUrl.noHost": "JARVIS_APP_HUB_URL has no host ({value}); using {fallback}",
      "net.invalidAddress": "invalid address",
      "net.noResponse": "no response",
      "net.timeout": "no response in {ms} ms",
      "net.refused": "connection refused (nothing listening on that port)",
      "net.notFound": "name not resolved (is Tailscale connected on this machine?)",
      "net.unreachable": "no response (host unreachable)",
      "net.badCert": "invalid certificate",
      "setup.emptyAddress": "empty address",
      "setup.writeFailed": "couldn't save the configuration",
      "setup.docTitle": "Jarvis — Hub address",
      "setup.heading": "Hub address",
      "setup.sub": "This app is just the window: the Hub keeps everything. Point it at the machine where the Hub runs.",
      "setup.urlLabel": "Address (e.g. {ex1} or {ex2})",
      "setup.example": "https://my-hub.ts.net",
      "setup.save": "Save and connect",
      "setup.test": "Test connection",
      "setup.clear": "Use system default",
      "setup.retry": "Try again",
      "setup.candidatesHeading": "Addresses found on this machine",
      "setup.noCandidates": "No address configured yet — without one, the app uses {url}, which only exists on the Hub's machine.",
      "setup.invalidValue": "{value} (invalid)",
      "setup.inUse": "in use",
      "setup.ignored": "ignored",
      "setup.loadError": "Couldn't load {url} ({source}) — {error}",
      "setup.noBridge": "This screen needs the Jarvis app (the window.jarvis.hub bridge isn't available here).",
      "setup.testing": "Testing…",
      "setup.saving": "Saving…",
      "setup.clearing": "Clearing…",
      "setup.connecting": "Connecting…",
      "setup.testEmpty": "Enter an address to test.",
      "setup.testOk": "Responded: {url} (HTTP {status}).",
      "setup.testFail": "No response: {url} — {error}",
      "setup.saveEmpty": "Enter an address, or use “{clear}”.",
      "setup.saveFailed": "Couldn't save.",
      "setup.saved": "Saved: {url}. Connecting…",
      "setup.clearFailed": "Couldn't clear.",
      "setup.cleared": "Local choice removed. Now using: {url} ({source}).",
      "setup.trying": "Trying to connect…",
      "status.hubUp": "Hub online",
      "status.hubDown": "Hub OFFLINE",
      "status.runnerUp": "Runner running",
      "status.runnerDown": "Runner stopped",
      "status.nothing": "Jarvis not detected on this machine",
      "tray.open": "Open Jarvis",
      "tray.hubRestart": "Restart Hub",
      "tray.hubStart": "Start Hub",
      "tray.updateRunners": "Update machines",
      "tray.logsHub": "Open Hub log",
      "tray.runnerStop": "Stop Runner",
      "tray.runnerStart": "Start Runner",
      "tray.runnerUpdate": "Update this machine (git pull + restart)",
      "tray.logsRunner": "Open Runner log",
      "tray.none": "Nothing running — start the Hub/Runner",
      "tray.hubConfig": "Set Hub address…",
      "tray.login": "Start at login",
      "tray.quit": "Quit",
      "tray.widget": "Show the voice bubble",
      "tray.voiceShortcut": "Shortcut to talk or stop ({keys})",
      "widget.idle": "Ready",
      "widget.listening": "Listening…",
      "widget.thinking": "Thinking…",
      "widget.working": "Using a tool…",
      "widget.speaking": "Speaking…",
      "widget.waiting_user": "Waiting for you",
      "widget.offline": "Not connected",
      "widget.hint": "Click to talk or stop · right-click opens Jarvis",
      "widget.shortcutTaken": "I could not use {keys}: another program already uses that shortcut.",
      "notify.hubRestarting": "Restarting the Hub…",
      "notify.hubStarting": "Starting the Hub… boot may take a few minutes.",
      "notify.updatingRunners": "Sending update to machines…",
      "notify.runnerUpdating": "Updating this machine (git pull + restart)…",
      "notify.hubOfflineTitle": "Jarvis — Hub offline",
      "notify.hubOfflineBody": "The Hub stopped responding. Click to open and check.",
      "updater.noArchMac": "this version has no installer for this Mac's architecture ({arch}). Download the right package from the releases page — automatic updates will work again in the next version that ships both.",
      "updater.noInstaller": "this version has no installer that applies to this machine. Download the package from the releases page.",
      "updater.unsigned": "the downloaded update couldn't be applied because the app isn't signed — on macOS updating is MANUAL: download the new DMG from the releases page.",
      "updater.nothingDownloaded": "no update downloaded yet",
      "lang.unsupported": "unsupported language: {value}",
    },
    es: {
      "ctx.cut": "Cortar",
      "ctx.copy": "Copiar",
      "ctx.paste": "Pegar",
      "ctx.selectAll": "Seleccionar todo",
      "ctx.reload": "Recargar",
      "ctx.devTools": "Herramientas de desarrollo",
      "ctx.copyLink": "Copiar enlace",
      "ctx.openLink": "Abrir enlace en el navegador del sistema",
      "ctx.copyImage": "Copiar imagen",
      "ctx.openImage": "Abrir imagen en el navegador del sistema",
      "dialog.saveDownload": "Guardar descarga",
      "dialog.addFolder": "Agregar carpeta al Explorer",
      "browser.title": "Navegador Jarvis",
      "browser.invalidUrl": "URL no válida; el navegador de Jarvis solo acepta http(s).",
      "load.errorCode": "error {code}",
      "offline.heading": "No pude comunicarme con el Hub",
      "offline.tried": "Intenté {url} ({source})",
      "offline.hint": "La pantalla de configuración no se abrió. Usa el ícono de Jarvis en la bandeja → {menu}, o define {env}.",
      "source.app": "configurado en la app",
      "source.env": "JARVIS_APP_HUB_URL",
      "source.local": "Hub de esta máquina (127.0.0.1)",
      "source.runner": "runner de esta máquina (~/.jarvis/runner.env)",
      "source.fallback": "predeterminado",
      "hubUrl.invalid": "JARVIS_APP_HUB_URL no válida ({value}); usando {fallback}",
      "hubUrl.badScheme": "JARVIS_APP_HUB_URL debe ser http(s) (recibí {protocol}//); usando {fallback}",
      "hubUrl.noHost": "JARVIS_APP_HUB_URL sin host ({value}); usando {fallback}",
      "net.invalidAddress": "dirección no válida",
      "net.noResponse": "sin respuesta",
      "net.timeout": "sin respuesta en {ms} ms",
      "net.refused": "conexión rechazada (nada escuchando en ese puerto)",
      "net.notFound": "nombre no resuelto (¿Tailscale está conectado en esta máquina?)",
      "net.unreachable": "sin respuesta (host inalcanzable)",
      "net.badCert": "certificado no válido",
      "setup.emptyAddress": "dirección vacía",
      "setup.writeFailed": "no pude guardar la configuración",
      "setup.docTitle": "Jarvis — dirección del Hub",
      "setup.heading": "Dirección del Hub",
      "setup.sub": "Esta app es solo la ventana: el Hub guarda todo. Apúntala a la máquina donde se ejecuta.",
      "setup.urlLabel": "Dirección (p. ej., {ex1} o {ex2})",
      "setup.example": "https://mi-hub.ts.net",
      "setup.save": "Guardar y conectar",
      "setup.test": "Probar conexión",
      "setup.clear": "Usar el predeterminado del sistema",
      "setup.retry": "Reintentar",
      "setup.candidatesHeading": "Direcciones que encontré en esta máquina",
      "setup.noCandidates": "Todavía no hay ninguna dirección configurada — sin ella, la app usa {url}, que solo existe en la máquina del Hub.",
      "setup.invalidValue": "{value} (no válido)",
      "setup.inUse": "en uso",
      "setup.ignored": "ignorado",
      "setup.loadError": "No pude cargar {url} ({source}) — {error}",
      "setup.noBridge": "Esta pantalla necesita la app de Jarvis (el puente window.jarvis.hub no está disponible aquí).",
      "setup.testing": "Probando…",
      "setup.saving": "Guardando…",
      "setup.clearing": "Limpiando…",
      "setup.connecting": "Conectando…",
      "setup.testEmpty": "Escribe una dirección para probar.",
      "setup.testOk": "Respondió: {url} (HTTP {status}).",
      "setup.testFail": "No respondió: {url} — {error}",
      "setup.saveEmpty": "Escribe una dirección o usa “{clear}”.",
      "setup.saveFailed": "No pude guardar.",
      "setup.saved": "Guardado: {url}. Conectando…",
      "setup.clearFailed": "No pude limpiar.",
      "setup.cleared": "Se quitó la elección local. Ahora se usa: {url} ({source}).",
      "setup.trying": "Intentando conectar…",
      "status.hubUp": "Hub en línea",
      "status.hubDown": "Hub SIN CONEXIÓN",
      "status.runnerUp": "Runner activo",
      "status.runnerDown": "Runner detenido",
      "status.nothing": "Jarvis no detectado en esta máquina",
      "tray.open": "Abrir Jarvis",
      "tray.hubRestart": "Reiniciar Hub",
      "tray.hubStart": "Iniciar Hub",
      "tray.updateRunners": "Actualizar máquinas",
      "tray.logsHub": "Abrir log del Hub",
      "tray.runnerStop": "Detener Runner",
      "tray.runnerStart": "Iniciar Runner",
      "tray.runnerUpdate": "Actualizar esta máquina (git pull + reiniciar)",
      "tray.logsRunner": "Abrir log del Runner",
      "tray.none": "Nada en ejecución — inicia el Hub/Runner",
      "tray.hubConfig": "Configurar dirección del Hub…",
      "tray.login": "Abrir al iniciar sesión",
      "tray.quit": "Salir",
      "tray.widget": "Mostrar la burbuja de voz",
      "tray.voiceShortcut": "Atajo para hablar o parar ({keys})",
      "widget.idle": "Listo",
      "widget.listening": "Escuchando…",
      "widget.thinking": "Pensando…",
      "widget.working": "Usando una herramienta…",
      "widget.speaking": "Hablando…",
      "widget.waiting_user": "Esperándote",
      "widget.offline": "Sin conexión",
      "widget.hint": "Clic para hablar o parar · botón derecho abre Jarvis",
      "widget.shortcutTaken": "No pude usar {keys}: otro programa ya usa ese atajo.",
      "notify.hubRestarting": "Reiniciando el Hub…",
      "notify.hubStarting": "Iniciando el Hub… el arranque puede tardar unos minutos.",
      "notify.updatingRunners": "Enviando actualización a las máquinas…",
      "notify.runnerUpdating": "Actualizando esta máquina (git pull + reiniciar)…",
      "notify.hubOfflineTitle": "Jarvis — Hub sin conexión",
      "notify.hubOfflineBody": "El Hub dejó de responder. Haz clic para abrir y verificar.",
      "updater.noArchMac": "esta versión no incluye instalador para la arquitectura de esta Mac ({arch}). Descarga el paquete correcto en la página de releases — la actualización automática volverá a funcionar en la próxima versión que publique ambas.",
      "updater.noInstaller": "esta versión no incluye un instalador aplicable a esta máquina. Descarga el paquete en la página de releases.",
      "updater.unsigned": "la actualización descargada no se pudo aplicar porque la app no está firmada — en macOS la actualización es MANUAL: descarga el nuevo DMG en la página de releases.",
      "updater.nothingDownloaded": "todavía no se descargó ninguna actualización",
      "lang.unsupported": "idioma no compatible: {value}",
    },
  };

  let current = DEFAULT_LANG;

  /** "pt"/"en"/"es" (tolera caixa e espaço) ou undefined. Região ("pt-BR") NÃO passa: o contrato
   *  com a UI web é o código curto, e aceitar qualquer coisa esconderia um chamador errado. */
  function normalizeLang(value) {
    const v = typeof value === "string" ? value.trim().toLowerCase() : "";
    return LANGS.includes(v) ? v : undefined;
  }

  /** Locale do SO (`app.getLocale()`, `navigator.language`) -> idioma suportado. Só es/en têm
   *  tradução; o resto cai no pt, que é o idioma de origem do produto. */
  function langFromLocale(locale) {
    const v = typeof locale === "string" ? locale.trim().toLowerCase() : "";
    if (v.startsWith("es")) return "es";
    if (v.startsWith("en")) return "en";
    return DEFAULT_LANG;
  }

  /** Escolha do boot: o que o usuário gravou vence o idioma do SO. */
  function resolveInitialLang({ saved, locale } = {}) {
    return normalizeLang(saved) || langFromLocale(locale);
  }

  function getLang() { return current; }

  /** Troca o idioma corrente. Devolve o código aplicado, ou undefined (e não muda nada) se inválido. */
  function setLang(value) {
    const lang = normalizeLang(value);
    if (lang) current = lang;
    return lang;
  }

  /** Traduz numa língua explícita — o main usa para comparar com o texto do idioma ANTERIOR. */
  function translate(lang, key, vars) {
    const table = STRINGS[normalizeLang(lang) || DEFAULT_LANG];
    let text = table[key];
    if (typeof text !== "string") text = STRINGS[DEFAULT_LANG][key];
    if (typeof text !== "string") return key;
    if (!vars) return text;
    // Placeholder sem valor fica visível ("{url}") em vez de virar "undefined" no meio da frase.
    return text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] === undefined || vars[name] === null ? m : String(vars[name])));
  }

  /** Traduz no idioma corrente. */
  function t(key, vars) { return translate(current, key, vars); }

  // --- persistência (só no main) ---------------------------------------------------------------
  // Arquivo PRÓPRIO, ao lado do hub-config.json, e não uma chave dentro dele: writeSavedHubUrl
  // regrava aquele arquivo inteiro a cada "Salvar"/"Usar o padrão", e o idioma sumiria junto.

  function prefsPath(dir, join) {
    return (join || require("node:path").join)(dir, PREFS_FILE);
  }

  function readPrefs(dir, { readFile, join } = {}) {
    try {
      const file = prefsPath(dir, join);
      const text = readFile ? readFile(file) : require("node:fs").readFileSync(file, "utf8");
      const parsed = JSON.parse(String(text));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  /** Idioma gravado, ou undefined. Nunca lança: arquivo ausente/corrompido é a primeira execução. */
  function readSavedLang(dir, io) {
    return normalizeLang(readPrefs(dir, io).lang);
  }

  /** Grava o idioma preservando outras chaves do arquivo. Devolve true em sucesso; nunca lança. */
  function writeSavedLang(dir, lang, io) {
    const value = normalizeLang(lang);
    return value ? writePrefs(dir, { lang: value }, io) : false;
  }

  /** Troca só as chaves de `patch` no preferences.json. Devolve true em sucesso; nunca lança. */
  function writePrefs(dir, patch, io = {}) {
    try {
      const body = JSON.stringify({ ...readPrefs(dir, io), ...patch }, null, 2) + "\n";
      (io.mkdir || ((d) => require("node:fs").mkdirSync(d, { recursive: true })))(dir);
      (io.writeFile || ((f, b) => require("node:fs").writeFileSync(f, b)))(prefsPath(dir, io.join), body);
      return true;
    } catch {
      return false;
    }
  }

  return {
    LANGS, DEFAULT_LANG, PREFS_FILE, STRINGS,
    normalizeLang, langFromLocale, resolveInitialLang, getLang, setLang, translate, t,
    prefsPath, readPrefs, writePrefs, readSavedLang, writeSavedLang,
  };
});
