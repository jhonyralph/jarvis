/**
 * Listar pasta e criar arquivo NESTE computador, para a conversa (2026-12-20). O caminho chega já
 * conferido por `guardLocalAccess` (jarvisFileGuard.ts); aqui é só o I/O, todo assíncrono.
 */
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FolderEntry } from "./jarvisReaderTypes.js";

function fsErrorText(error: unknown): string {
  const code = (error as NodeJS.ErrnoException)?.code;
  if (code === "ENOENT") return "não existe";
  if (code === "ENOTDIR") return "não é uma pasta";
  if (code === "EISDIR") return "é uma pasta";
  if (code === "EACCES" || code === "EPERM") return "sem permissão";
  return String((error as Error)?.message || error).slice(0, 200);
}

/** Pastas primeiro, depois arquivos, em ordem alfabética; no máximo `max` itens. */
export async function listLocalFolder(path: string, max = 400): Promise<{ ok: boolean; path: string; entries?: FolderEntry[]; truncated?: boolean; error?: string }> {
  try {
    const dirents = await readdir(path, { withFileTypes: true });
    const entries: FolderEntry[] = await Promise.all(dirents.slice(0, max).map(async (entry) => {
      if (entry.isDirectory()) return { name: entry.name, dir: true };
      const st = await stat(join(path, entry.name)).catch(() => undefined);
      return { name: entry.name, dir: false, ...(st ? { size: st.size, mtime: st.mtimeMs } : {}) };
    }));
    entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, "pt"));
    return { ok: true, path, entries, truncated: dirents.length > max };
  } catch (error) {
    return { ok: false, path, error: `a pasta ${fsErrorText(error)}` };
  }
}

/**
 * Cria o arquivo (e as pastas que faltarem). Nunca sobrescreve: com o nome ocupado grava "nome-2.md",
 * "nome-3.md"… — a flag "wx" falha se o arquivo existe, sem corrida entre checar e gravar.
 */
export async function createLocalTextFile(path: string, content: string): Promise<{ ok: boolean; path: string; error?: string }> {
  try {
    await mkdir(dirname(path), { recursive: true });
    const dot = path.lastIndexOf(".");
    const hasExt = dot > Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
    const stem = hasExt ? path.slice(0, dot) : path;
    const ext = hasExt ? path.slice(dot) : "";
    for (let n = 1; n <= 50; n++) {
      const candidate = n === 1 ? path : `${stem}-${n}${ext}`;
      try {
        await writeFile(candidate, content, { encoding: "utf8", flag: "wx" });
        return { ok: true, path: candidate };
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      }
    }
    return { ok: false, path, error: "já existem arquivos demais com esse nome" };
  } catch (error) {
    return { ok: false, path, error: fsErrorText(error) };
  }
}

/**
 * Onde cada série de documentos (tema: "entrevista") foi salva por último, por usuário. Sem pasta
 * dita, o próximo documento da série vai para lá — senão a comparação com o anterior dependeria de
 * qual sessão estava aberta na hora.
 */
export class DocumentSeriesIndex {
  private data: Record<string, Record<string, { folder: string; at: number }>> | undefined;
  private writing: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}

  private async load(): Promise<Record<string, Record<string, { folder: string; at: number }>>> {
    if (this.data) return this.data;
    try {
      const parsed = JSON.parse(await readFile(this.file, "utf8"));
      this.data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { this.data = {}; }
    return this.data!;
  }

  async folder(principal: string, theme: string): Promise<string | undefined> {
    return (await this.load())[principal]?.[theme]?.folder;
  }

  async remember(principal: string, theme: string, folder: string): Promise<void> {
    const data = await this.load();
    (data[principal] ||= {})[theme] = { folder, at: Date.now() };
    const body = JSON.stringify(data);
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(this.file, body, "utf8");
    }).catch(() => { /* índice é conveniência: falhar aqui não desfaz o documento salvo */ });
    await this.writing;
  }
}
