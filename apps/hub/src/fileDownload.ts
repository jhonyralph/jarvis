import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { FILE_DOWNLOAD_CHUNK_BYTES } from "@jarvis/core";
import { RUNNER_CAPABILITY_SINCE, type FileDownloadRead, type FileDownloadChunk } from "@jarvis/protocol";

interface Dependencies<S> {
  localId: string;
  defaultRunner(socket: S): string;
  authorized(socket: S, runnerId: string, explorer: boolean): boolean;
  readLocal(request: FileDownloadRead): Promise<FileDownloadChunk>;
  runner(runnerId: string): { connection: object; protocolVersion: number } | undefined;
  forward(runnerId: string, frame: FileDownloadRead & { t: "file_download_read"; reqId: string }): boolean;
  send(socket: S, frame: Record<string, unknown>): void;
  now?: () => number;
}
interface Ticket<S> {
  socket: S;
  runnerId: string;
  request: FileDownloadRead;
  info: FileDownloadChunk;
  expires: number;
  active: number;
}
const TTL = 5 * 60_000;
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).slice(0, 240);

/** A short-lived capability grants only one frozen file version, never arbitrary HTTP paths.
 * Reusable during its TTL: WebView probes/cancels before Android hands the URL to a browser.
 * Downloads survive a backgrounded WebSocket, but current device/runner grants are rechecked.
 */
export function createFileDownloadService<S>(deps: Dependencies<S>) {
  const now = deps.now || Date.now;
  const tickets = new Map<string, Ticket<S>>();
  const pending = new Map<string, { runnerId: string; connection: object; resolve: (value: FileDownloadChunk) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let preparing = 0;
  let active = 0;

  async function read(runnerId: string, request: FileDownloadRead): Promise<FileDownloadChunk> {
    if (runnerId === deps.localId) return deps.readLocal(request);
    const runner = deps.runner(runnerId);
    if (!runner || runner.protocolVersion < RUNNER_CAPABILITY_SINCE.fileDownload) {
      throw new Error("máquina offline ou sem suporte a downloads — atualize o Runner");
    }
    if (pending.size >= 64) throw new Error("muitos downloads simultâneos");
    return new Promise((resolve, reject) => {
      const reqId = randomUUID();
      const timer = setTimeout(() => { pending.delete(reqId); reject(new Error("tempo esgotado ao ler o arquivo remoto")); }, 30_000);
      timer.unref();
      pending.set(reqId, { runnerId, connection: runner.connection, resolve, reject, timer });
      if (!deps.forward(runnerId, { ...request, t: "file_download_read", reqId })) {
        clearTimeout(timer); pending.delete(reqId); reject(new Error("máquina offline"));
      }
    });
  }

  function acceptReply(runnerId: string, connection: object, frame: any): boolean {
    if (frame.t !== "file_download_chunk") return false;
    const p = pending.get(frame.reqId);
    if (!p || p.runnerId !== runnerId || p.connection !== connection) return true;
    pending.delete(frame.reqId); clearTimeout(p.timer);
    if (frame.error) p.reject(new Error(String(frame.error).slice(0, 240)));
    else if (!frame.chunk || typeof frame.chunk.name !== "string" || !frame.chunk.name ||
      typeof frame.chunk.path !== "string" || !Number.isSafeInteger(frame.chunk.size) || frame.chunk.size < 0 ||
      !Number.isFinite(frame.chunk.mtimeMs) || !Number.isFinite(frame.chunk.ctimeMs) ||
      typeof frame.chunk.data !== "string" || frame.chunk.data.length > Math.ceil(FILE_DOWNLOAD_CHUNK_BYTES / 3) * 4 ||
      Buffer.from(frame.chunk.data, "base64").toString("base64") !== frame.chunk.data) {
      p.reject(new Error("resposta de download inválida"));
    } else p.resolve(frame.chunk);
    return true;
  }

  async function handleClient(socket: S, message: any): Promise<boolean> {
    if (message.t !== "file_download") return false;
    const reply = (payload: Record<string, unknown>) => deps.send(socket, { t: "file_download_ready", reqId: message.reqId, ...payload });
    let counted = false;
    try {
      const runnerId = typeof message.runnerId === "string" && message.runnerId ? message.runnerId : deps.defaultRunner(socket);
      const explorer = message.explorer === true;
      if (!deps.authorized(socket, runnerId, explorer)) throw new Error("sem permissão para baixar arquivos desta máquina");
      if (typeof message.reqId !== "string" || message.reqId.length > 160 ||
          typeof message.path !== "string" || !message.path.trim() || message.path.length > 8192) throw new Error("pedido de download inválido");
      for (const [key, ticket] of tickets) if (ticket.expires <= now() && ticket.active === 0) tickets.delete(key);
      if (preparing >= 16 || tickets.size >= 128 || [...tickets.values()].filter((ticket) => ticket.socket === socket).length >= 8) {
        throw new Error("muitos downloads pendentes — aguarde alguns minutos");
      }
      preparing++; counted = true;
      const request: FileDownloadRead = { path: message.path, offset: 0, length: 0,
        cwd: typeof message.cwd === "string" ? message.cwd : undefined,
        rootId: typeof message.rootId === "string" ? message.rootId : undefined, explorer };
      const info = await read(runnerId, request);
      if (!deps.authorized(socket, runnerId, explorer)) throw new Error("acesso revogado");
      const token = randomBytes(24).toString("hex");
      request.expected = { size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
      // Pin the resolved path; a changed active workspace/cwd cannot retarget this ticket.
      request.path = info.path; request.cwd = undefined;
      tickets.set(token, { socket, runnerId, request, info, expires: now() + TTL, active: 0 });
      reply({ url: `/downloads/${token}/${encodeURIComponent(info.name)}`, name: info.name, size: info.size });
    } catch (error) { reply({ error: errorText(error) }); }
    finally { if (counted) preparing--; }
    return true;
  }

  async function serveHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = /^\/downloads\/([a-f0-9]{48})\//.exec(req.url || "")?.[1];
    const ticket = token && tickets.get(token);
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405, { allow: "GET, HEAD" }).end(); return; }
    if (!ticket || ticket.expires <= now()) { res.writeHead(404).end("Download expirado. Clique novamente no arquivo no Jarvis."); return; }
    const allowed = () => deps.authorized(ticket.socket, ticket.runnerId, ticket.request.explorer === true);
    if (!allowed()) { res.writeHead(403).end("Acesso revogado."); return; }
    if (ticket.active >= 2 || active >= 16) { res.writeHead(429).end("Muitos downloads simultâneos."); return; }
    ticket.active++; active++;
    try {
      // Check that the version still exists BEFORE committing a successful HTTP response.
      await read(ticket.runnerId, { ...ticket.request, length: 0 });
      if (res.destroyed) return;
      if (!allowed()) { res.writeHead(403).end("Acesso revogado."); return; }
      const name = ticket.info.name.replace(/[\r\n\x00-\x1f\x7f/\\]/g, "_");
      const ascii = name.replace(/[^a-zA-Z0-9._ -]/g, "_") || "download";
      const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": ticket.info.size,
        "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`, "accept-ranges": "none" });
      if (req.method === "HEAD") { res.end(); return; }
      let offset = 0;
      while (offset < ticket.info.size && !res.destroyed) {
        if (!allowed()) throw new Error("acesso revogado");
        const length = Math.min(FILE_DOWNLOAD_CHUNK_BYTES, ticket.info.size - offset);
        const part = await read(ticket.runnerId, { ...ticket.request, offset, length });
        const bytes = Buffer.from(part.data, "base64");
        if (bytes.length !== length || part.size !== ticket.info.size || part.mtimeMs !== ticket.info.mtimeMs || part.ctimeMs !== ticket.info.ctimeMs) {
          throw new Error("arquivo mudou durante o download");
        }
        if (res.destroyed) return;
        if (!res.write(bytes)) await new Promise<void>((resolve) => {
          const done = () => { res.off("drain", done); res.off("close", done); resolve(); };
          res.once("drain", done); res.once("close", done);
        });
        offset += bytes.length;
      }
      if (!res.destroyed) res.end();
    } catch (error) {
      if (!res.headersSent) res.writeHead(409, { "content-type": "text/plain; charset=utf-8" }).end(errorText(error));
      else res.destroy(); // Never deliver a corrupt/truncated binary as a successful download.
    } finally { ticket.active--; active--; }
  }

  return { handleClient, acceptReply, serveHttp };
}
