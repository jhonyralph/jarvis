// A ponte window.jarvis.setLanguage. A UI web chama no boot e a cada troca, com o que ela tiver —
// então o handler precisa recusar lixo sem mudar nada, gravar só quando muda e redesenhar só quando
// o idioma de fato trocou (a bandeja piscaria a cada boot de janela).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { registerLangIpc, createLangHandler } = req("./register-lang-ipc.js");
const { getLang, setLang, t, PREFS_FILE } = req("./i18n.js");
const { trayTemplate, classify, tooltipFor } = req("../control/status.js");

const fakeDisk = () => {
  const files = new Map();
  let writes = 0;
  return {
    files,
    writes: () => writes,
    io: {
      join: (...p) => p.join("/"),
      readFile: (f) => { if (!files.has(f)) throw new Error("ENOENT"); return files.get(f); },
      writeFile: (f, b) => { writes++; files.set(f, b); },
      mkdir: () => {},
    },
  };
};

/** Roda o corpo e devolve o idioma global ao pt: os testes compartilham o módulo i18n. */
const isolated = (fn) => async () => { setLang("pt"); try { await fn(); } finally { setLang("pt"); } };

test("registra o canal jarvis:lang:set e repassa o valor ao handler", isolated(async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const disk = fakeDisk();
  registerLangIpc({ ipcMain, userDataDir: "/data", io: disk.io });
  assert.deepEqual([...handlers.keys()], ["jarvis:lang:set"]);
  const r = await handlers.get("jarvis:lang:set")({ sender: {} }, "en");
  assert.deepEqual(r, { ok: true, lang: "en", changed: true, persisted: true });
  assert.equal(getLang(), "en");
}));

test("valor válido: aplica, grava em preferences.json e avisa quem redesenha", isolated(() => {
  const disk = fakeDisk();
  const calls = [];
  const handle = createLangHandler({ userDataDir: "/data", io: disk.io, onChange: (lang, prev) => calls.push([lang, prev]) });
  const r = handle("es");
  assert.deepEqual(r, { ok: true, lang: "es", changed: true, persisted: true });
  assert.equal(getLang(), "es");
  assert.equal(JSON.parse(disk.files.get("/data/" + PREFS_FILE)).lang, "es");
  assert.deepEqual(calls, [["es", "pt"]], "onChange recebe o novo e o anterior");
}));

test("mesmo idioma de novo (boot da UI): sem redesenho e sem escrita em disco", isolated(() => {
  const disk = fakeDisk();
  let changes = 0;
  const handle = createLangHandler({ userDataDir: "/data", io: disk.io, onChange: () => changes++ });
  handle("en");
  const writesAfterFirst = disk.writes();
  const r = handle("en");
  assert.equal(r.ok, true);
  assert.equal(r.changed, false);
  assert.equal(r.persisted, true);
  assert.equal(changes, 1);
  assert.equal(disk.writes(), writesAfterFirst, "não regrava o que já está no disco");
}));

test("idioma do SO ainda não gravado: a primeira chamada grava mesmo sem trocar", isolated(() => {
  // Boot em pt pelo locale do SO, UI confirma pt: precisa ficar gravado, senão o próximo boot
  // volta a seguir o SO mesmo depois de o usuário ter escolhido.
  const disk = fakeDisk();
  let changes = 0;
  const r = createLangHandler({ userDataDir: "/data", io: disk.io, onChange: () => changes++ })("pt");
  assert.deepEqual(r, { ok: true, lang: "pt", changed: false, persisted: true });
  assert.equal(changes, 0);
  assert.equal(JSON.parse(disk.files.get("/data/" + PREFS_FILE)).lang, "pt");
}));

test("valor inválido: recusa com motivo e não muda idioma, disco nem tela", isolated(() => {
  const disk = fakeDisk();
  let changes = 0;
  const handle = createLangHandler({ userDataDir: "/data", io: disk.io, onChange: () => changes++ });
  for (const bad of ["pt-BR", "fr", "", "  ", null, undefined, 42, {}, ["en"]]) {
    const r = handle(bad);
    assert.equal(r.ok, false, `${JSON.stringify(bad)} deveria ser recusado`);
    assert.ok(r.error, "sempre há um motivo legível");
  }
  assert.equal(getLang(), "pt");
  assert.equal(disk.writes(), 0);
  assert.equal(changes, 0);
}));

test("falha de escrita não desfaz a troca — só avisa persisted:false", isolated(() => {
  const io = { join: (...p) => p.join("/"), readFile: () => { throw new Error("ENOENT"); }, mkdir: () => { throw new Error("EACCES"); }, writeFile: () => {} };
  const r = createLangHandler({ userDataDir: "/ro", io })("en");
  assert.deepEqual(r, { ok: true, lang: "en", changed: true, persisted: false });
  assert.equal(getLang(), "en");
}));

test("onChange que lança não derruba a resposta da ponte", isolated(() => {
  const disk = fakeDisk();
  const r = createLangHandler({ userDataDir: "/data", io: disk.io, onChange: () => { throw new Error("tray morreu"); } })("en");
  assert.equal(r.ok, true);
  assert.equal(getLang(), "en");
}));

test("depois da troca, menu e tooltip da bandeja saem no idioma novo a partir do MESMO estado", isolated(() => {
  // A bandeja guarda o último estado sondado; o refresh recalcula os textos a partir dele.
  const st = classify({ hasHub: true, hubReachable: true, hubVersion: "v1.0.0", hasRunnerTask: true, runnerRunning: false });
  const label = (id) => trayTemplate(st).find((i) => i.id === id).label;
  assert.equal(label("quit"), "Sair");
  createLangHandler({ userDataDir: "/data", io: fakeDisk().io })("en");
  assert.equal(label("quit"), "Quit");
  assert.equal(label("hub-config"), "Set Hub address…");
  assert.equal(label("hub-header"), "● Hub online (v1.0.0)");
  assert.equal(tooltipFor(st), "Jarvis — Hub online v1.0.0 · Runner stopped");
  createLangHandler({ userDataDir: "/data", io: fakeDisk().io })("es");
  assert.equal(label("runner-start"), "Iniciar Runner");
  assert.equal(label("login"), "Abrir al iniciar sesión");
  assert.equal(tooltipFor(st), `Jarvis — ${t("status.hubUp")} v1.0.0 · Runner detenido`);
}));
