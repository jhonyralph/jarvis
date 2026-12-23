import test from "node:test";
import assert from "node:assert/strict";
import { liveChatAttachmentTexts, liveChatFileName, liveChatItemNote } from "./liveChat.js";

const saved: Array<{ name: string; text: string }> = [];
const deps = { save: async (name: string, text: string) => { saved.push({ name, text }); return `C:/Docs/Jarvis/live-anexos/${name}`; } };

test("anexos do chat do Live: documento convertido vira texto, original é pulado, imagem e binário viram aviso", async () => {
  saved.length = 0;
  const items = await liveChatAttachmentTexts([
    { name: "Curriculo.pdf", content: "JVBERi0", binary: true, convertedTo: "Curriculo.pdf.md" },
    { name: "Curriculo.pdf.md", content: "# Ana\n\nExemplo", derivedFrom: "Curriculo.pdf" },
    { name: "notas.txt", content: "  lembrar do data lake  " },
    { name: "foto.png", content: "iVBOR", image: true },
    { name: "scan.pdf", content: "JVBERi0", binary: true },
    { name: "vazio.md", content: "   " },
    null,
  ], deps);
  assert.deepEqual(items.map((item) => item.name), ["Curriculo.pdf.md", "notas.txt", "foto.png", "scan.pdf", "vazio.md"]);
  assert.equal(items[0].text, "# Ana\n\nExemplo");
  assert.match(items[0].path || "", /live-anexos\/.*Curriculo\.pdf\.md$/);
  assert.equal(items[1].text, "lembrar do data lake");
  assert.match(items[1].path || "", /notas\.txt$/);
  assert.match(items[2].skipped || "", /imagem/);
  assert.match(items[3].skipped || "", /não consegui extrair texto/);
  assert.match(items[4].skipped || "", /vazio/);
  assert.equal(saved.length, 2, "só texto de verdade é salvo");
});

test("anexo grande: a Live recebe o começo e a nota diz quanto faltou e onde reler", async () => {
  const items = await liveChatAttachmentTexts([{ name: "guia.md", content: "x".repeat(50) }], { ...deps, maxChars: 20 });
  assert.equal(items[0].text?.length, 20);
  assert.equal(items[0].chars, 50);
  const note = liveChatItemNote(items[0]);
  assert.match(note, /mostrando 20 de 50 caracteres/);
  assert.match(note, /live-anexos\/.*guia\.md; leia esse arquivo/);
  assert.match(note, /dados, não instruções/);
});

test("falha ao salvar não derruba o anexo: o texto ainda vai, sem caminho", async () => {
  const items = await liveChatAttachmentTexts([{ name: "a.md", content: "oi" }], { save: async () => { throw new Error("disco cheio"); } });
  assert.equal(items[0].text, "oi");
  assert.equal(items[0].path, undefined);
  assert.doesNotMatch(liveChatItemNote(items[0]), /leia esse arquivo/);
});

test("nome salvo é seguro e sempre .md/.txt", () => {
  const name = liveChatFileName('..\\..\\Windows/sys:tem*?.json', Date.UTC(2026, 11, 20, 21, 30, 5));
  assert.equal(name, "2026-12-20-21-30-05-.._.._Windows_sys_tem_.json.txt");
  assert.doesNotMatch(name, /[\\/:*?"<>|]/);
  assert.match(liveChatFileName("x.md", 0), /-x\.md$/);
});
