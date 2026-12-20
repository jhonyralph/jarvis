import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { compile, translate } = require("../web/i18n.js") as {
  compile: (c: Record<string, [string, string]>) => unknown;
  translate: (text: string, lang: string, compiled: unknown) => string;
};

const C = compile({
  "Salvar": ["Save", "Guardar"],
  "Sessão {0} encerrada": ["Session {0} ended", "Sesión {0} terminada"],
  "{0} arquivo(s) em {1}": ["{0} file(s) in {1}", "{0} archivo(s) en {1}"],
  "Erro ao salvar {0}": ["Error saving {0}", "Error al guardar {0}"],
  "Erro {0}": ["Error {0}", "Error {0}"],
  "Erro:": ["Error:", "Error:"],
  "máquina offline": ["machine offline", "máquina sin conexión"],
  "Falha: {0}": ["Failure: {0}", "Fallo: {0}"],
  "{0}{1}": ["{0}{1}", "{0}{1}"],
  "há {0} min": ["{0} min ago", "hace {0} min"],
  "Nada aqui.{0}": ["Nothing here.{0}", "Nada aquí.{0}"],
  "+ {0} indisponíveis (mostrar)": ["+ {0} unavailable (show)", "+ {0} no disponibles (mostrar)"],
});

test("frase exata, com espaços das pontas preservados", () => {
  assert.equal(translate("Salvar", "en", C), "Save");
  assert.equal(translate("  Salvar ", "es", C), "  Guardar ");
  assert.equal(translate("Salvar", "pt", C), "Salvar", "português não muda");
  assert.equal(translate("Não está no catálogo", "en", C), "Não está no catálogo", "sem tradução, devolve o original");
});

test("modelo com lacuna; a ordem das lacunas pode mudar", () => {
  assert.equal(translate("Sessão abc-123 encerrada", "en", C), "Session abc-123 ended");
  assert.equal(translate("3 arquivo(s) em /tmp/x", "es", C), "3 archivo(s) en /tmp/x");
});

test("o modelo mais específico vence", () => {
  assert.equal(translate("Erro ao salvar config.json", "en", C), "Error saving config.json");
});

test("lacuna que também é frase do catálogo é traduzida (mensagem do servidor dentro de outra)", () => {
  assert.equal(translate("Falha: máquina offline", "es", C), "Fallo: máquina sin conexión");
});

test("ícone na frente e rótulo com dois-pontos", () => {
  assert.equal(translate("⚠ Salvar", "en", C), "⚠ Save");
  assert.equal(translate("🗂 Salvar", "es", C), "🗂 Guardar");
  assert.equal(translate("Erro: máquina offline", "en", C), "Error: machine offline");
});

test("modelo só de lacunas não casa com qualquer coisa; texto sem letra fica igual", () => {
  assert.equal(translate("xy", "en", C), "xy");
  assert.equal(translate("123 · 45", "en", C), "123 · 45");
});

test("espaços internos múltiplos são normalizados para casar", () => {
  assert.equal(translate("Sessão   x\n encerrada", "en", C), "Session x ended");
});

test("modelo que começa com menos de 4 letras fixas (o número cai no começo) também casa", () => {
  assert.equal(translate("há 5 min", "en", C), "5 min ago");
  assert.equal(translate("+ 12 indisponíveis (mostrar)", "es", C), "+ 12 no disponibles (mostrar)");
});

test("frases coladas e partes com · são traduzidas pedaço a pedaço", () => {
  assert.equal(translate("Salvar. máquina offline", "en", C), "Save. machine offline");
  assert.equal(translate("Salvar · Não está no catálogo", "es", C), "Guardar · Não está no catálogo");
  assert.equal(translate("Nada. Aqui", "en", C), "Nada. Aqui", "sem nenhum pedaço conhecido, fica igual");
});

test("seta ou ícone no fim também passa", () => {
  assert.equal(translate("Salvar →", "en", C), "Save →");
  assert.equal(translate("Salvar ▾", "es", C), "Guardar ▾");
});

test("lacuna com espaço nas pontas ainda é traduzida por dentro", () => {
  assert.equal(translate("Nada aqui. Erro: máquina offline", "en", C), "Nothing here. Error: machine offline");
});
