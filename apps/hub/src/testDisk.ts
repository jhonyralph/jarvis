/**
 * SÓ PARA TESTES: disco em memória com a parte "deste computador" do acesso da conversa
 * (listar pasta, criar arquivo, pasta em uso). Os caminhos seguem o formato que a guarda devolve.
 */
import type { FolderEntry } from "./jarvisReaderTypes.js";

/** Disco em memória deste computador (caminhos no formato que a guarda devolve, com "\\"). */
export function memoryDisk(seed: Record<string, string> = {}) {
  const files = new Map<string, { content: string; mtime: number }>(Object.entries(seed).map(([path, content], i) => [path, { content, mtime: 1_000 + i }]));
  let folder: string | undefined;
  const access = {
    localRunnerId: "local",
    homeDir: () => "C:\\Users\\ana",
    async listFolder({ path }: { path: string }) {
      const prefix = path.replace(/\\$/, "") + "\\";
      const entries = new Map<string, FolderEntry>();
      for (const [file, info] of files) {
        if (!file.toLowerCase().startsWith(prefix.toLowerCase())) continue;
        const [first, ...rest] = file.slice(prefix.length).split("\\");
        entries.set(first, rest.length ? { name: first, dir: true } : { name: first, dir: false, size: info.content.length, mtime: info.mtime });
      }
      return entries.size ? { ok: true, path, entries: [...entries.values()] } : { ok: false, path, error: "a pasta não existe" };
    },
    async writeFile({ path, content }: { path: string; content: string }) {
      let candidate = path;
      for (let n = 2; files.has(candidate); n++) candidate = path.replace(/(\.[^.\\]+)$/, `-${n}$1`);
      files.set(candidate, { content, mtime: 9_000 + files.size });
      return { ok: true, path: candidate };
    },
    currentFolder: () => folder,
    rememberFolder: (path: string) => { folder = path; },
  };
  return { files, access };
}

