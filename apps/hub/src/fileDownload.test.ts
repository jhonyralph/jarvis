import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readDownloadChunk, FILE_DOWNLOAD_CHUNK_BYTES } from "@jarvis/core";
import { RUNNER_PROTOCOL_VERSION } from "@jarvis/protocol";
import { createFileDownloadService } from "./fileDownload.js";

test("HTTP download: exact bytes, attachment, reusable HEAD/GET, revocation, expiry and mutation", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-http-download-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "ação instalador.apk");
  const bytes = randomBytes(FILE_DOWNLOAD_CHUNK_BYTES * 3 + 7);
  await writeFile(path, bytes);
  const replies: any[] = []; let allowed = true, time = 1000;
  const service = createFileDownloadService({ localId: "local", defaultRunner: () => "local",
    authorized: () => allowed, readLocal: readDownloadChunk, runner: () => undefined,
    forward: () => false, send: (_: object, message) => replies.push(message), now: () => time });
  const server = createServer((req, res) => { void service.serveHttp(req, res); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const socket = {};
  const mint = async () => { await service.handleClient(socket, { t: "file_download", reqId: "client", path }); return replies.pop(); };
  const ticket = await mint(); assert.equal(ticket.error, undefined); assert.equal(ticket.reqId, "client");
  for (const method of ["HEAD", "GET", "GET"]) {
    const response = await fetch(base + ticket.url, { method });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/octet-stream");
    assert.match(response.headers.get("content-disposition")!, /attachment;.*filename\*=UTF-8''a%C3%A7%C3%A3o/);
    assert.equal(response.headers.get("content-length"), String(bytes.length));
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), method === "HEAD" ? Buffer.alloc(0) : bytes);
  }
  assert.equal((await fetch(base + ticket.url, { method: "POST" })).status, 405);
  assert.equal((await fetch(base + "/downloads/bad/name.apk")).status, 404);
  allowed = false;
  assert.match((await mint()).error, /permissão/);
  assert.equal((await fetch(base + ticket.url)).status, 403);
  allowed = true;
  await writeFile(path, "changed");
  assert.equal((await fetch(base + ticket.url)).status, 409);
  time += 300_001;
  assert.equal((await fetch(base + ticket.url)).status, 404);
  await writeFile(path, "");
  const empty = await mint();
  const result = await fetch(base + empty.url);
  assert.equal(result.status, 200); assert.equal((await result.arrayBuffer()).byteLength, 0);
});

test("remote download replies require the correct runner AND connection; old runners fail explicitly", async () => {
  const replies: any[] = [], frames: any[] = []; const connection = {}; let protocolVersion = RUNNER_PROTOCOL_VERSION;
  const service = createFileDownloadService({ localId: "local", defaultRunner: () => "remote", authorized: () => true,
    readLocal: async () => { throw new Error("must never read a remote file locally"); },
    runner: () => ({ connection, protocolVersion }), forward: (_, frame) => { frames.push(frame); return true; },
    send: (_: object, frame) => replies.push(frame) });
  const task = service.handleClient({}, { t: "file_download", reqId: "client-id", path: "/remote/a.apk" });
  const frame = frames.pop(); assert.equal(frame.length, 0); assert.notEqual(frame.reqId, "client-id");
  const answer = { t: "file_download_chunk", reqId: frame.reqId, chunk: { path: "/remote/a.apk", name: "a.apk", size: 0, mtimeMs: 1, ctimeMs: 1, data: "" } };
  service.acceptReply("other", connection, answer); service.acceptReply("remote", {}, answer);
  await Promise.resolve(); assert.equal(replies.length, 0);
  service.acceptReply("remote", connection, answer); await task;
  assert.match(replies.pop().url, /^\/downloads\//);
  protocolVersion = 21;
  await service.handleClient({}, { t: "file_download", reqId: "old", path: "/remote/a.apk" });
  assert.match(replies.pop().error, /atualize o Runner/); assert.equal(frames.length, 0);
  protocolVersion = RUNNER_PROTOCOL_VERSION;
  const malformed = service.handleClient({}, { t: "file_download", reqId: "bad", path: "/remote/a.apk" });
  service.acceptReply("remote", connection, { ...answer, reqId: frames.pop().reqId, chunk: { ...answer.chunk, data: "???" } });
  await malformed; assert.match(replies.pop().error, /inválida/);
});
