/**
 * Documentos anexados (PDF, DOCX, PPTX, XLSX, XLS, EPUB) viram Markdown com o markitdown ANTES de
 * chegar a qualquer IA (pedido do dono, 2026-12-10).
 *
 * Por quê: sem isto o binário só era salvo em disco com "use ferramentas para ler". O Claude lia o
 * PDF página a página como imagem (caro em tokens) e o Codex nem abre PDF. O Markdown do mesmo
 * documento custa uma fração disso — e serve igual para todas as IAs.
 *
 * Desenho:
 *  - Converte no HUB, num ponto só (entrada das mensagens): uma instalação atende também as máquinas
 *    remotas, que recebem o Markdown pronto como anexo de texto.
 *  - O ORIGINAL continua anexado: imagem, gráfico, PDF escaneado (sem texto) e layout podem exigir
 *    abrir o arquivo. A IA é orientada a ler o Markdown primeiro (ver attachments.ts).
 *  - Falha, demora, ou texto vazio (PDF escaneado) → o anexo segue exatamente como antes. Converter é
 *    ganho, nunca condição para o turno andar.
 *  - O markitdown roda num venv PRÓPRIO (`~/.jarvis/venvs/markitdown`, criado por
 *    `npm run install:markitdown`), longe do Python da voz: as dependências dele (pandas, magika/
 *    onnxruntime, pdfminer) não podem quebrar o STT/TTS. Sem o venv, a conversão fica desligada.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childProcessEnv } from "@jarvis/core";

export const MARKITDOWN_EXTENSIONS: ReadonlySet<string> = new Set([".pdf", ".docx", ".pptx", ".xlsx", ".xls", ".epub"]);
/** Menos que isto é PDF escaneado / planilha vazia: o Markdown não ajuda e só confundiria a IA. */
export const MARKITDOWN_MIN_CHARS = 40;
/** PDF grande de verdade (centenas de páginas) leva dezenas de segundos; acima disto o turno segue sem. */
export const MARKITDOWN_TIMEOUT_MS = 90_000;

export interface DocumentAttachment {
  name: string;
  content: string;
  image?: boolean;
  binary?: boolean;
  mime?: string;
  size?: number;
  /** No ORIGINAL: nome do anexo Markdown gerado a partir dele. */
  convertedTo?: string;
  /** No Markdown gerado: de qual anexo ele veio. */
  derivedFrom?: string;
}

export type ConvertResult = { ok: true; markdown: string } | { ok: false; error: string };
export type DocumentConverter = (bytes: Buffer, name: string) => Promise<ConvertResult>;

/** Caminho do Python do venv do markitdown dentro de `<home>/.jarvis`. */
export function markitdownPython(jarvisDir: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? join(jarvisDir, "venvs", "markitdown", "Scripts", "python.exe")
    : join(jarvisDir, "venvs", "markitdown", "bin", "python");
}

export function isConvertibleDocument(a: unknown): a is DocumentAttachment {
  if (!a || typeof a !== "object") return false;
  const att = a as DocumentAttachment;
  return att.binary === true && att.image !== true && !att.convertedTo && !att.derivedFrom
    && typeof att.content === "string" && att.content.length > 0
    && MARKITDOWN_EXTENSIONS.has(extname(String(att.name || "")).toLowerCase());
}

/**
 * Para cada documento conversível, mantém o original (marcado com `convertedTo`) e acrescenta logo
 * depois o Markdown como anexo de texto. Qualquer falha deixa o anexo como veio. Pura em relação ao
 * conversor injetado — o processo Python fica em `createMarkitdownConverter`.
 */
export async function prepareDocumentAttachments(
  attachments: unknown[],
  convert: DocumentConverter,
  log: (line: string) => void = () => {},
): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const a of attachments) {
    if (!isConvertibleDocument(a)) { out.push(a); continue; }
    let bytes: Buffer;
    try { bytes = Buffer.from(a.content, "base64"); } catch { out.push(a); continue; }
    const started = Date.now();
    let result: ConvertResult;
    try { result = await convert(bytes, a.name); }
    catch (error) { result = { ok: false, error: String((error as Error)?.message || error) }; }
    if (!result.ok) { log(`[markitdown] ${a.name}: mantido o original (${result.error.slice(0, 200)})`); out.push(a); continue; }
    const markdown = result.markdown.trim();
    if (markdown.replace(/\s+/g, "").length < MARKITDOWN_MIN_CHARS) { log(`[markitdown] ${a.name}: sem texto extraível (escaneado?) — mantido o original`); out.push(a); continue; }
    const mdName = `${a.name}.md`;
    log(`[markitdown] ${a.name}: ${bytes.length} B → ${markdown.length} caracteres de Markdown em ${Date.now() - started} ms`);
    out.push({ ...a, convertedTo: mdName });
    out.push({ name: mdName, content: markdown, mime: "text/markdown", size: Buffer.byteLength(markdown, "utf8"), derivedFrom: a.name });
  }
  return out;
}

const SCRIPT = fileURLToPath(new URL("../../../services/docs/markitdown_convert.py", import.meta.url));

/**
 * O conversor real: um processo Python por documento (anexo é raro; um daemon residente gastaria
 * ~200 MB o tempo todo para economizar ~1 s). No máximo `maxConcurrent` ao mesmo tempo — cada um
 * carrega onnxruntime/pandas. Ambiente SEM os segredos do cofre (childProcessEnv).
 */
export function createMarkitdownConverter(opts: { python: string; script?: string; timeoutMs?: number; maxConcurrent?: number }): DocumentConverter {
  const script = opts.script || SCRIPT;
  const timeoutMs = opts.timeoutMs ?? MARKITDOWN_TIMEOUT_MS;
  const maxConcurrent = Math.max(1, opts.maxConcurrent ?? 2);
  let running = 0;
  const waiting: Array<() => void> = [];
  const acquire = (): Promise<void> => (running < maxConcurrent ? (running++, Promise.resolve()) : new Promise((resolve) => waiting.push(() => { running++; resolve(); })));
  const release = (): void => { running--; waiting.shift()?.(); };

  return async (bytes, name) => {
    if (!existsSync(opts.python)) return { ok: false, error: "markitdown não instalado (rode npm run install:markitdown)" };
    await acquire();
    const dir = mkdtempSync(join(tmpdir(), "jarvis-md-"));
    try {
      // A extensão decide o conversor do markitdown; o nome do usuário nunca vira caminho.
      const input = join(dir, `input${extname(name).toLowerCase()}`), output = join(dir, "output.md");
      writeFileSync(input, bytes);
      const outcome = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
        let stdout = "", settled = false;
        const child = spawn(opts.python, [script, input, output], { windowsHide: true, env: { ...(childProcessEnv() ?? process.env), PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" } });
        const finish = (r: { ok: boolean; error?: string }): void => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
        const timer = setTimeout(() => {
          // Windows: matar só o pai deixaria netos; a árvore inteira sai.
          if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }).on("error", () => child.kill());
          else child.kill("SIGKILL");
          finish({ ok: false, error: `tempo esgotado (${Math.round(timeoutMs / 1000)} s)` });
        }, timeoutMs);
        child.stdout?.on("data", (d) => { stdout += String(d); });
        child.on("error", (e) => finish({ ok: false, error: String(e?.message || e) }));
        child.on("close", () => {
          try {
            const line = stdout.trim().split(/\r?\n/).pop() || "";
            const parsed = JSON.parse(line) as { ok?: boolean; error?: string };
            finish(parsed.ok === true ? { ok: true } : { ok: false, error: String(parsed.error || "falha sem detalhe") });
          } catch { finish({ ok: false, error: `saída inesperada do conversor: ${stdout.slice(0, 200)}` }); }
        });
      });
      if (!outcome.ok) return { ok: false, error: outcome.error || "falha" };
      return { ok: true, markdown: readFileSync(output, "utf8") };
    } catch (error) {
      return { ok: false, error: String((error as Error)?.message || error) };
    } finally {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* arquivo temporário: o SO limpa */ }
      release();
    }
  };
}
