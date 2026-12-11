import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { buildTurnAttachments } from "@jarvis/core";
import { createMarkitdownConverter, isConvertibleDocument, markitdownPython, prepareDocumentAttachments, MARKITDOWN_MIN_CHARS, type DocumentConverter } from "./markitdown.js";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const pdf = (name = "Contrato.pdf") => ({ name, content: b64("%PDF-1.4 fake"), binary: true, mime: "application/pdf", size: 13 });
const longText = "# Contrato\n\n" + "Cláusula de teste com acentuação. ".repeat(5);

test("isConvertibleDocument: só documentos binários das extensões suportadas, nunca imagem/texto/já convertido", () => {
  for (const name of ["a.pdf", "A.PDF", "b.docx", "c.pptx", "d.xlsx", "e.xls", "f.epub"]) assert.equal(isConvertibleDocument({ name, content: "eA==", binary: true }), true, name);
  assert.equal(isConvertibleDocument({ name: "nota.txt", content: "x" }), false, "texto já é texto");
  assert.equal(isConvertibleDocument({ name: "pagina.html", content: "<p>x</p>" }), false, "HTML pode ser código-fonte: não converte");
  assert.equal(isConvertibleDocument({ name: "foto.pdf", content: "eA==", binary: true, image: true }), false);
  assert.equal(isConvertibleDocument({ name: "a.zip", content: "eA==", binary: true }), false);
  assert.equal(isConvertibleDocument({ name: "a.pdf", content: "", binary: true }), false, "vazio");
  assert.equal(isConvertibleDocument({ name: "a.pdf", content: "eA==", binary: true, convertedTo: "a.pdf.md" }), false, "não converte duas vezes");
  assert.equal(isConvertibleDocument(null), false);
});

test("prepareDocumentAttachments: mantém o original e acrescenta o Markdown logo depois", async () => {
  const seen: string[] = [];
  const convert: DocumentConverter = async (bytes, name) => { seen.push(`${name}:${bytes.toString()}`); return { ok: true, markdown: `  ${longText}  ` }; };
  const nota = { name: "nota.txt", content: "oi" };
  const out = await prepareDocumentAttachments([nota, pdf()], convert) as any[];
  assert.deepEqual(seen, ["Contrato.pdf:%PDF-1.4 fake"], "o conversor recebe os BYTES, não o base64");
  assert.equal(out.length, 3);
  assert.equal(out[0], nota, "o que não é documento passa intacto");
  assert.equal(out[1].convertedTo, "Contrato.pdf.md");
  assert.equal(out[1].content, pdf().content, "o original continua anexado");
  assert.deepEqual({ name: out[2].name, derivedFrom: out[2].derivedFrom, mime: out[2].mime, content: out[2].content }, { name: "Contrato.pdf.md", derivedFrom: "Contrato.pdf", mime: "text/markdown", content: longText.trim() });
  assert.equal(out[2].binary, undefined, "o Markdown é anexo de TEXTO");
});

test("prepareDocumentAttachments: falha, exceção ou texto vazio (escaneado) deixam o anexo como veio", async () => {
  const logs: string[] = [];
  const cases: DocumentConverter[] = [
    async () => ({ ok: false, error: "BadZipFile" }),
    async () => { throw new Error("spawn ENOENT"); },
    async () => ({ ok: true, markdown: " \n ".repeat(10) + "x".repeat(MARKITDOWN_MIN_CHARS - 1) }),
  ];
  for (const convert of cases) {
    const original = pdf();
    assert.deepEqual(await prepareDocumentAttachments([original], convert, (l) => logs.push(l)), [original]);
  }
  assert.equal(logs.length, 3, "cada desvio fica no log do Hub");
  assert.match(logs[2], /escaneado/);
});

test("buildTurnAttachments: a IA é orientada a ler o Markdown, e ele não vai inteiro para o histórico", async () => {
  const atts = await prepareDocumentAttachments([pdf()], async () => ({ ok: true, markdown: longText })) as any[];
  const built = buildTurnAttachments(atts, "resuma", { saveImage: () => undefined, saveFile: (name) => `C:/anexos/${name}` });
  assert.match(built.agentText, /Salvo em: C:\/anexos\/Contrato\.pdf/);
  assert.match(built.agentText, /ja foi extraido em Markdown \(markitdown\) no anexo "Contrato\.pdf\.md"/);
  assert.doesNotMatch(built.agentText, /Use ferramentas de leitura\/terminal para extrair/, "com o Markdown junto, não manda extrair o binário");
  assert.match(built.agentText, /--- arquivo anexado: Contrato\.pdf\.md \(Markdown extraido de "Contrato\.pdf" pelo markitdown\) ---\n# Contrato/);
  const md = built.files?.find((f) => f.name === "Contrato.pdf.md");
  assert.equal(md?.content, undefined, "Markdown derivado não é persistido no store");
  // Sem conversão, o texto antigo continua igual.
  assert.match(buildTurnAttachments([pdf()], "x", { saveImage: () => undefined, saveFile: () => "C:/a" }).agentText, /Use ferramentas de leitura\/terminal/);
});

test("createMarkitdownConverter: sem o venv instalado, recusa sem quebrar", async () => {
  const convert = createMarkitdownConverter({ python: join(tmpdir(), "nao-existe", "python.exe") });
  const r = await convert(Buffer.from("x"), "a.pdf");
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /install:markitdown/);
  const norm = (p: string) => p.replace(/\\/g, "/");
  assert.match(norm(markitdownPython("/h/.jarvis", "win32")), /venvs\/markitdown\/Scripts\/python\.exe$/);
  assert.match(norm(markitdownPython("/h/.jarvis", "linux")), /venvs\/markitdown\/bin\/python$/);
});

// Integração real: só roda onde o venv existe (máquina do dono); no CI é pulada.
const realPython = markitdownPython(join(process.env.JARVIS_HOME || homedir(), ".jarvis"));
test("markitdown real converte uma planilha XLSX gerada na hora (acentos preservados)", { skip: !existsSync(realPython) && "venv do markitdown não instalado" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-md-it-"));
  try {
    const xlsx = join(dir, "custos.xlsx");
    execFileSync(realPython, ["-c", "import openpyxl,sys;wb=openpyxl.Workbook();ws=wb.active;ws.append(['Serviço','Custo']);ws.append(['Computação em nuvem',1234]);wb.save(sys.argv[1])", xlsx], { windowsHide: true });
    const convert = createMarkitdownConverter({ python: realPython });
    const r = await convert(readFileSync(xlsx), "Custos de Março.xlsx");
    assert.equal(r.ok, true, JSON.stringify(r));
    const md = (r as { markdown: string }).markdown;
    assert.match(md, /Serviço/);
    assert.match(md, /Computação em nuvem/);
    assert.match(md, /1234/);
    // A corrupção REAL que existia (ZIP sem diretório central): falha legível, nunca exceção.
    const bytes = readFileSync(xlsx);
    const broken = await convert(bytes.subarray(0, Math.floor(bytes.length / 2)), "truncado.xlsx");
    assert.equal(broken.ok, false, JSON.stringify(broken));
    assert.match((broken as { error: string }).error, /BadZipFile|zip/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
