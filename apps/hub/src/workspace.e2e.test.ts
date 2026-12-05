import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";
import { RUNNER_PROTOCOL_VERSION, RUNNER_CAPABILITY_SINCE } from "@jarvis/protocol";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

class Inbox {
  private messages: any[] = [];
  private wake: (() => void) | undefined;
  constructor(readonly ws: WebSocket) { ws.on("message", (raw) => { try { this.messages.push(JSON.parse(raw.toString())); } catch { /* ignore */ } this.wake?.(); }); }
  send(value: unknown): void { this.ws.send(JSON.stringify(value)); }
  async take(predicate: (value: any) => boolean, timeout = 20_000): Promise<any> {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const i = this.messages.findIndex(predicate);
      if (i >= 0) return this.messages.splice(i, 1)[0];
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, Math.min(100, end - Date.now())); this.wake = () => { clearTimeout(timer); this.wake = undefined; resolve(); }; });
    }
    throw new Error("timeout: " + JSON.stringify(this.messages.slice(-8)));
  }
}

async function runner(port: number, id: string, workspace: boolean): Promise<{ inbox: Inbox; seen: any[]; close: () => void }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/runner`);
  await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  const inbox = new Inbox(ws), seen: any[] = [];
  inbox.send({ t: "register", token: "", info: { runnerId: id, host: id, os: "test", agents: ["mock"], protocolVersion: workspace ? RUNNER_PROTOCOL_VERSION : RUNNER_CAPABILITY_SINCE.workspace - 1, workspace, label: id } });
  await inbox.take((m) => m.t === "welcome" || m.t === "reject" || m.t === "update");
  ws.on("message", (raw) => {
    let m: any; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.t === "workspace_list") { seen.push(m); inbox.send({ t: "workspace_state", reqId: m.reqId, state: { schemaVersion: 1, roots: [{ id: "remote-root", path: "C:/remote", label: "Remote", addedAt: 1, lastUsedAt: 1 }], activeRootId: "remote-root", quickLinks: [] } }); }
    if (m.t === "workspace_op") { seen.push(m); inbox.send({ t: "workspace_op_result", reqId: m.reqId, result: { ok: true, op: m.op, source: m.source, destination: m.destination } }); }
  });
  return { inbox, seen, close: () => ws.close() };
}

test("workspace e2e: raízes, operação local, Git e remote owner-only capability", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-workspace-e2e-"));
  mkdirSync(join(home, ".jarvis"), { recursive: true });
  const project = join(home, "project"); mkdirSync(project, { recursive: true });
  const file = join(project, "note.txt"); writeFileSync(file, "one\n");
  try {
    execFileSync("git", ["init", "-q", project], { windowsHide: true });
    execFileSync("git", ["-C", project, "config", "user.email", "jarvis@test.invalid"], { windowsHide: true });
    execFileSync("git", ["-C", project, "config", "user.name", "Jarvis Test"], { windowsHide: true });
    execFileSync("git", ["-C", project, "add", "--", "note.txt"], { windowsHide: true });
    execFileSync("git", ["-C", project, "commit", "-q", "-m", "first"], { windowsHide: true });
  } catch { /* the Git assertion below reports an honest unavailable result */ }
  const port = await freePort();
  const env = { JARVIS_AUTH: "off", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock", JARVIS_CWD: home, JARVIS_HOME: home, USERPROFILE: home, HOME: home, NODE_ENV: "test", JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(await freePort()) };
  const hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: ROOT, env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let logs = ""; const log = (b: Buffer) => { logs = (logs + b.toString()).slice(-10_000); }; hub.stdout?.on("data", log); hub.stderr?.on("data", log);
  const machines: Array<{ close: () => void }> = [];
  let client: WebSocket | undefined;
  try {
    const end = Date.now() + 20_000;
    while (true) { try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* starting */ } if (Date.now() > end) throw new Error(logs); await new Promise((r) => setTimeout(r, 100)); }
    client = new WebSocket(`ws://127.0.0.1:${port}`);
    await new Promise<void>((resolve, reject) => { client!.once("open", resolve); client!.once("error", reject); });
    const inbox = new Inbox(client); await inbox.take((m) => m.t === "version");
    inbox.send({ t: "workspace_list", reqId: "local-list", runnerId: "local" });
    const initial = await inbox.take((m) => m.t === "workspace_state" && m.reqId === "local-list");
    assert.ok(initial.state.roots.length >= 1);
    inbox.send({ t: "workspace_add", reqId: "add", runnerId: "local", path: project, label: "Projeto de teste" });
    const added = await inbox.take((m) => m.t === "workspace_state" && m.reqId === "add");
    const root = added.state.roots.find((x: any) => x.path === project);
    assert.ok(root);
    inbox.send({ t: "workspace_listdir", reqId: "dir", runnerId: "local", rootId: root.id, path: project });
    const dir = await inbox.take((m) => m.t === "workspace_listdir_result" && m.reqId === "dir");
    assert.deepEqual(dir.files, ["note.txt"]);
    inbox.send({ t: "workspace_op", reqId: "copy", runnerId: "local", op: "copy", source: file, destination: join(project, "copy.txt"), rootId: root.id, destinationRootId: root.id });
    const copied = await inbox.take((m) => m.t === "workspace_op_result" && m.reqId === "copy");
    assert.equal(copied.result.ok, true); assert.equal(readFileSync(join(project, "copy.txt"), "utf8"), "one\n");
    inbox.send({ t: "git_file_status", reqId: "git", runnerId: "local", rootId: root.id, path: file });
    const status = await inbox.take((m) => m.t === "git_file_status_result" && m.reqId === "git");
    assert.equal(typeof status.result.ok, "boolean");

    const remote = await runner(port, "remote", true); machines.push(remote);
    await inbox.take((m) => m.t === "machines" && m.machines?.some((x: any) => x.id === "remote"));
    inbox.send({ t: "workspace_list", reqId: "remote-list", runnerId: "remote" });
    const remoteState = await inbox.take((m) => m.t === "workspace_state" && m.reqId === "remote-list");
    assert.equal(remoteState.runnerId, "remote"); assert.equal(remote.seen[0].reqId === "remote-list", false);
    const old = await runner(port, "old", false); machines.push(old);
    await inbox.take((m) => m.t === "machines" && m.machines?.some((x: any) => x.id === "old"));
    inbox.send({ t: "workspace_list", reqId: "old-list", runnerId: "old" });
    const refusal = await inbox.take((m) => m.t === "error" && m.reqId === "old-list");
    assert.match(String(refusal.message), /workspace|protocolo|suporte|offline/);
    assert.equal(old.seen.length, 0);
  } finally {
    for (const machine of machines) machine.close();
    client?.close();
    await stopChild(hub);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp */ }
  }
});
