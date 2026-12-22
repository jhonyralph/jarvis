// Texto nativo do shell em pt/en/es. O custo de errar aqui é silencioso: uma chave faltando num
// idioma cai no pt sem erro nenhum, e uma chave digitada errada no código aparece na bandeja como
// "tray.hubConfg". Por isso os testes varrem a tabela inteira e também o código que a consome.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const req = createRequire(import.meta.url);
const i18n = req("./i18n.js");
const { LANGS, DEFAULT_LANG, STRINGS, PREFS_FILE, t, translate, setLang, getLang, normalizeLang, langFromLocale, resolveInitialLang, readSavedLang, writeSavedLang, prefsPath } = i18n;

const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("os três idiomas têm exatamente as mesmas chaves, todas com texto", () => {
  assert.deepEqual(LANGS, ["pt", "en", "es"]);
  const base = Object.keys(STRINGS.pt).sort();
  assert.ok(base.length > 50, "a tabela pt não pode estar vazia");
  for (const lang of LANGS) {
    const keys = Object.keys(STRINGS[lang]).sort();
    assert.deepEqual(keys.filter((k) => !base.includes(k)), [], `${lang} tem chave que o pt não tem`);
    assert.deepEqual(base.filter((k) => !keys.includes(k)), [], `${lang} está sem tradução para estas chaves`);
    for (const k of keys) assert.ok(typeof STRINGS[lang][k] === "string" && STRINGS[lang][k].trim(), `${lang}.${k} vazio`);
  }
});

test("toda tradução usa os mesmos {placeholders} do pt — senão o valor some da frase", () => {
  for (const lang of LANGS) {
    for (const k of Object.keys(STRINGS.pt)) {
      assert.deepEqual(placeholders(STRINGS[lang][k]), placeholders(STRINGS.pt[k]), `${lang}.${k}`);
    }
  }
});

test("nenhum texto foi gravado com escape literal (\\u00e7) nem com byte NUL", () => {
  for (const lang of LANGS) {
    for (const [k, v] of Object.entries(STRINGS[lang])) {
      assert.doesNotMatch(v, /\\u[0-9a-f]{4}/i, `${lang}.${k}`);
      assert.equal(v.includes("\0"), false, `${lang}.${k}`);
    }
  }
});

test("interpolação: substitui todos, mantém placeholder sem valor, não reinterpreta o valor", () => {
  assert.equal(translate("pt", "setup.loadError", { url: "http://x", source: "padrão", error: "erro -102" }), "Não consegui carregar http://x (padrão) — erro -102");
  assert.equal(translate("en", "setup.testOk", { url: "http://x", status: 401 }), "Responded: http://x (HTTP 401).");
  assert.equal(translate("es", "net.timeout", { ms: 0 }), "sin respuesta en 0 ms", "0 é valor, não ausência");
  assert.equal(translate("en", "setup.testFail", { url: "http://x" }), "No response: http://x — {error}", "sem valor fica visível, não vira 'undefined'");
  assert.equal(translate("pt", "setup.invalidValue", { value: "{error}" }), "{error} (inválido)", "valor com chaves não é interpolado de novo");
  assert.equal(translate("pt", "tray.quit", { sobra: 1 }), "Sair");
});

test("fallback: idioma inválido usa pt; chave sem tradução usa pt; chave inexistente devolve a chave", () => {
  assert.equal(translate("fr", "tray.quit"), "Sair");
  assert.equal(translate(undefined, "tray.quit"), "Sair");
  // Simula uma chave que só o pt conhece (tradução esquecida): cai no pt, não na chave.
  STRINGS.pt["teste.soPt"] = "só em português";
  try {
    assert.equal(translate("en", "teste.soPt"), "só em português");
  } finally {
    delete STRINGS.pt["teste.soPt"];
  }
  assert.equal(translate("en", "nao.existe"), "nao.existe");
});

test("t() segue o idioma corrente; setLang rejeita o que não é pt/en/es sem mudar nada", () => {
  assert.equal(getLang(), DEFAULT_LANG, "sem escolha, o padrão é pt");
  try {
    assert.equal(setLang("en"), "en");
    assert.equal(t("tray.quit"), "Quit");
    assert.equal(setLang(" ES "), "es", "tolera caixa e espaço");
    assert.equal(t("tray.quit"), "Salir");
    for (const bad of ["pt-BR", "fr", "", null, undefined, 1, {}]) {
      assert.equal(setLang(bad), undefined, `${String(bad)} deveria ser rejeitado`);
      assert.equal(getLang(), "es", "rejeitar não muda o idioma");
    }
  } finally {
    setLang("pt");
  }
});

test("normalizeLang aceita só o código curto", () => {
  assert.equal(normalizeLang("EN"), "en");
  assert.equal(normalizeLang("pt-BR"), undefined);
  assert.equal(normalizeLang("en-US"), undefined);
});

test("locale do SO -> idioma: es*/en* traduzidos, todo o resto cai no pt", () => {
  for (const [loc, want] of [["es", "es"], ["es-419", "es"], ["es-ES", "es"], ["en", "en"], ["en-US", "en"], ["EN-gb", "en"],
    ["pt-BR", "pt"], ["pt-PT", "pt"], ["fr-FR", "pt"], ["de", "pt"], ["", "pt"], [undefined, "pt"], [null, "pt"]]) {
    assert.equal(langFromLocale(loc), want, `${String(loc)}`);
  }
});

test("boot: idioma gravado vence o do SO; gravado inválido é ignorado", () => {
  assert.equal(resolveInitialLang({ saved: "en", locale: "es-419" }), "en");
  assert.equal(resolveInitialLang({ saved: undefined, locale: "es-419" }), "es");
  assert.equal(resolveInitialLang({ saved: "klingon", locale: "en-US" }), "en");
  assert.equal(resolveInitialLang({}), "pt");
  assert.equal(resolveInitialLang(), "pt");
});

// --- persistência ---
const fakeDisk = () => {
  const files = new Map();
  return {
    files,
    io: {
      join: (...p) => p.join("/"),
      readFile: (f) => { if (!files.has(f)) throw new Error("ENOENT"); return files.get(f); },
      writeFile: (f, b) => files.set(f, b),
      mkdir: () => {},
    },
  };
};

test("grava e lê o idioma em arquivo próprio, preservando outras chaves", () => {
  const { files, io } = fakeDisk();
  const file = prefsPath("/data", io.join);
  assert.equal(file, "/data/" + PREFS_FILE);
  assert.notEqual(PREFS_FILE, "hub-config.json", "o hub-config.json é regravado inteiro a cada Salvar; o idioma sumiria junto");
  assert.equal(readSavedLang("/data", io), undefined, "primeira execução não tem arquivo");
  files.set(file, JSON.stringify({ outra: 1 }));
  assert.equal(writeSavedLang("/data", "es", io), true);
  assert.equal(readSavedLang("/data", io), "es");
  assert.deepEqual(JSON.parse(files.get(file)), { outra: 1, lang: "es" });
  assert.equal(writeSavedLang("/data", "fr", io), false, "não grava idioma inválido");
  assert.equal(readSavedLang("/data", io), "es");
});

test("arquivo corrompido ou falha de escrita nunca lançam", () => {
  const { files, io } = fakeDisk();
  for (const junk of ["{ isso não é json", "null", "[]", '{"lang":123}', '{"lang":"pt-BR"}', ""]) {
    files.set("/data/" + PREFS_FILE, junk);
    assert.equal(readSavedLang("/data", io), undefined, `lixo (${junk}) vira undefined`);
  }
  files.set("/data/" + PREFS_FILE, "[]");
  assert.equal(writeSavedLang("/data", "en", io), true, "lixo no arquivo não impede regravar");
  const broken = { ...io, mkdir: () => { throw new Error("EACCES"); } };
  assert.equal(writeSavedLang("/ro", "en", broken), false);
});

test("o mesmo arquivo roda como <script> na tela de endereço (sem module/require)", async () => {
  // setup.html carrega este arquivo direto no renderer sandboxed; se o invólucro UMD quebrar, a tela
  // de recuperação fica em pt fixo e as mensagens dinâmicas viram chaves cruas.
  const { runInNewContext } = await import("node:vm");
  const win = {};
  win.globalThis = win;
  runInNewContext(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "i18n.js"), "utf8"), win);
  assert.ok(win.JarvisI18n, "expõe window.JarvisI18n");
  assert.equal(win.JarvisI18n.setLang("es"), "es");
  assert.equal(win.JarvisI18n.t("setup.heading"), "Dirección del Hub");
  assert.equal(getLang(), "pt", "a instância do navegador não mexe na do main");
});

// --- cobertura do código que consome a tabela ---
// Varre o desktop/ (sem node_modules/dist) atrás de t("chave"), translate(x, "chave") e
// data-i18n="chave": uma chave digitada errada passaria em todos os testes acima e apareceria crua
// na bandeja.
const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(here, "..", "..");
function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(js|html)$/.test(name) && !/\.test\.js$/.test(name) && name !== "i18n.js") out.push(p);
  }
  return out;
}

test("toda chave usada no código existe na tabela", () => {
  const used = new Set();
  for (const file of sources(desktopRoot)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\bt\(\s*"([a-zA-Z]+\.[a-zA-Z.]+)"/g)) used.add(m[1]);
    for (const m of text.matchAll(/\btranslate\([^,]+,\s*"([a-zA-Z]+\.[a-zA-Z.]+)"/g)) used.add(m[1]);
    for (const m of text.matchAll(/data-i18n="([^"]+)"/g)) used.add(m[1]);
  }
  assert.ok(used.size > 40, `a varredura achou poucas chaves (${used.size}) — o regex quebrou?`);
  const missing = [...used].filter((k) => !(k in STRINGS.pt));
  assert.deepEqual(missing, [], "chaves usadas no código e ausentes da tabela");
  // sourceLabel() monta a chave dinamicamente (`source.${origem}`), fora do alcance da varredura.
  for (const s of ["app", "env", "local", "runner", "fallback"]) assert.ok(`source.${s}` in STRINGS.pt, `source.${s}`);
  // O estado da bolinha de voz também (`widget.${estado}`).
  for (const s of ["idle", "listening", "thinking", "working", "speaking", "waiting_user", "offline"]) assert.ok(`widget.${s}` in STRINGS.pt, `widget.${s}`);
});
