/**
 * Regressão do cliente web (apps/hub/web/app.js): qual anexo vai como TEXTO e qual vai em base64.
 *
 * Bug real (2026-12-10): o teste de MIME era por substring, e "application/vnd.openxmlformats-…"
 * contém "xml" — todo .docx/.xlsx/.pptx era lido com f.text(), os bytes viravam U+FFFD e o arquivo
 * chegava corrompido à IA (10 de 10 documentos do Office em ~/.jarvis/attachments estavam quebrados).
 * A função é extraída do próprio app.js para o teste não testar uma cópia.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP_JS = readFileSync(fileURLToPath(new URL("../web/app.js", import.meta.url)), "utf8");

function loadIsTextUpload(): (f: { name?: string; type?: string }) => boolean {
  const start = APP_JS.indexOf("function isTextUpload(f){");
  assert.ok(start >= 0, "isTextUpload sumiu do app.js");
  // A função termina na primeira linha que é só "}" no mesmo recuo dela.
  const end = APP_JS.indexOf("\n    }", start);
  assert.ok(end > start, "não achei o fim de isTextUpload");
  const source = APP_JS.slice(start, end + "\n    }".length);
  return new Function(`${source}\nreturn isTextUpload;`)() as (f: { name?: string; type?: string }) => boolean;
}

const isTextUpload = loadIsTextUpload();
const OOXML = "application/vnd.openxmlformats-officedocument";

test("documentos do Office vão como BINÁRIO mesmo com 'xml' no MIME", () => {
  assert.equal(isTextUpload({ name: "Contrato.docx", type: `${OOXML}.wordprocessingml.document` }), false);
  assert.equal(isTextUpload({ name: "custos.xlsx", type: `${OOXML}.spreadsheetml.sheet` }), false);
  assert.equal(isTextUpload({ name: "deck.pptx", type: `${OOXML}.presentationml.presentation` }), false);
  assert.equal(isTextUpload({ name: "planilha.ods", type: "application/vnd.oasis.opendocument.spreadsheet" }), false);
  // Mesmo que algum navegador mande um MIME de texto para eles, a extensão decide.
  assert.equal(isTextUpload({ name: "relatorio.docx", type: "application/xml" }), false);
});

test("PDF, compactados e mídia vão como binário", () => {
  for (const name of ["a.pdf", "b.zip", "c.7z", "d.epub", "e.mp3", "f.ogg", "g.mp4", "h.xls", "i.doc"]) {
    assert.equal(isTextUpload({ name, type: "" }), false, name);
  }
  assert.equal(isTextUpload({ name: "sem-extensao", type: "application/pdf" }), false);
  assert.equal(isTextUpload({ name: "sem-extensao", type: "application/octet-stream" }), false);
});

test("texto de verdade continua indo como texto", () => {
  assert.equal(isTextUpload({ name: "notas.txt", type: "text/plain" }), true);
  assert.equal(isTextUpload({ name: "dados.json", type: "application/json" }), true);
  assert.equal(isTextUpload({ name: "feed", type: "application/xml" }), true);
  assert.equal(isTextUpload({ name: "manifest", type: "application/ld+json" }), true);
  assert.equal(isTextUpload({ name: "deploy", type: "application/x-yaml" }), true);
  assert.equal(isTextUpload({ name: "script", type: "application/x-sh" }), true);
  assert.equal(isTextUpload({ name: "index.html", type: "text/html" }), true);
  assert.equal(isTextUpload({ name: "main.ts", type: "" }), true, "extensão de código sem MIME");
  assert.equal(isTextUpload({ name: "query.sql", type: "" }), true);
});
