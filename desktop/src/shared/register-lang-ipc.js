// Ponte de idioma: a UI web avisa o shell do idioma escolhido, e o shell redesenha o que é dele.
//
// Contrato (mesmo padrão de src/setup/register-setup-ipc.js):
//   invoke "jarvis:lang:set" (lang: "pt"|"en"|"es")
//     -> { ok: true, lang, changed, persisted }   aplicado (changed=false se já era esse)
//     -> { ok: false, error }                     código fora da lista; nada muda
//
// A UI chama no boot e a cada troca (window.jarvis?.setLanguage?.(lang)). Por isso gravar só
// quando o valor em disco difere: o boot de toda janela não vira uma escrita em disco.
// O handler é exportado à parte para o teste rodar em node puro (Electron nunca roda em CI).

const { normalizeLang, getLang, setLang, readSavedLang, writeSavedLang, t } = require("./i18n.js");

/**
 * @param {object} deps
 * @param {string} deps.userDataDir  onde o preferences.json é gravado
 * @param {(lang: string, prev: string) => void} [deps.onChange]  redesenha bandeja/títulos
 * @param {object} [deps.io]  readFile/writeFile/mkdir/join injetáveis para teste
 */
function createLangHandler({ userDataDir, onChange, io }) {
  return (value) => {
    const lang = normalizeLang(value);
    if (!lang) return { ok: false, error: t("lang.unsupported", { value: String(value) }) };
    const prev = getLang();
    setLang(lang);
    // Falha de escrita não desfaz a troca: a tela já está nesse idioma, e o pior caso é o próximo
    // boot voltar ao idioma do SO até a UI web chamar de novo.
    const persisted = readSavedLang(userDataDir, io) === lang || writeSavedLang(userDataDir, lang, io);
    const changed = lang !== prev;
    if (changed && onChange) {
      try { onChange(lang, prev); } catch { /* redesenhar é melhor-esforço; o idioma já valeu */ }
    }
    return { ok: true, lang, changed, persisted };
  };
}

/**
 * @param {object} deps
 * @param {import("electron").IpcMain} deps.ipcMain
 * @param {string} deps.userDataDir
 * @param {(lang: string, prev: string) => void} [deps.onChange]
 */
function registerLangIpc({ ipcMain, userDataDir, onChange, io }) {
  const handle = createLangHandler({ userDataDir, onChange, io });
  ipcMain.handle("jarvis:lang:set", (_e, value) => handle(value));
  return handle;
}

module.exports = { registerLangIpc, createLangHandler };
