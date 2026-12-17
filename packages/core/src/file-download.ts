import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import type { FileDownloadRead, FileDownloadChunk } from "@jarvis/protocol";
import { resolveProjectPath } from "./files.js";

export const FILE_DOWNLOAD_CHUNK_BYTES = 256 * 1024;

/** Bounded reads shared by the Hub and Runner. Never decode a downloadable file as text. */
export async function readDownloadChunk(request: FileDownloadRead): Promise<FileDownloadChunk> {
  if (!request.path || request.path.includes("\0")) throw new Error("caminho inválido");
  if (!Number.isSafeInteger(request.offset) || request.offset < 0 ||
      !Number.isSafeInteger(request.length) || request.length < 0 || request.length > FILE_DOWNLOAD_CHUNK_BYTES) {
    throw new Error("bloco de download inválido");
  }
  const path = resolveProjectPath(request.path, request.cwd);
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK || 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("não é um arquivo");
    const version = { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
    if (request.expected && Object.keys(version).some((key) =>
      version[key as keyof typeof version] !== request.expected![key as keyof typeof version])) {
      throw new Error("arquivo alterado — clique novamente para baixar a versão atual");
    }
    if (request.offset > stat.size) throw new Error("posição fora do arquivo");
    const bytes = Buffer.alloc(Math.min(request.length, stat.size - request.offset));
    let used = 0;
    while (used < bytes.length) {
      const result = await file.read(bytes, used, bytes.length - used, request.offset + used);
      if (!result.bytesRead) throw new Error("arquivo mudou durante o download");
      used += result.bytesRead;
    }
    const after = await file.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
      throw new Error("arquivo mudou durante o download");
    }
    return { path, name: basename(path), ...version, data: bytes.toString("base64") };
  } finally { await file.close(); }
}
