/**
 * Arquivar e remover conversa (menu ⋯) atravessando um Hub de verdade (porta livre, HOME temporária).
 *
 * Na visão "todas as máquinas" o cliente não está roteado para a dona da conversa: o Hub tem de honrar
 * o `runnerId` do pedido, e não a última máquina aberta — senão a ação caía na máquina errada em
 * silêncio (2026-12-22). E a permissão tem de ser a da máquina PEDIDA, não a da selecionada.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { RUNNER_PROTOCOL_VERSION } from "@jarvis/protocol";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<ReturnType<typeof createServer>>((resolve, reject) => {
    const server = createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server));
  })));
  const ports = servers.map((server) => { const address = server.address(); return typeof address === "object" && address ? address.port : 0; });
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  return ports;
}

class Inbox {
  private messages: any[] = [];
  private wake: (() => void) | undefined;
  constructor(readonly ws: WebSocket) { ws.on("message", (raw) => { try { this.messages.push(JSON.parse(raw.toString())); } catch { /* ignore */ } this.wake?.(); }); }
  send(message: unknown): void { this.ws.send(JSON.stringify(message)); }
  async take(predicate: (message: any) => boolean, timeout = 20_000): Promise<any> {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const index = this.messages.findIndex(predicate); if (index >= 0) return this.messages.splice(index, 1)[0];
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, Math.min(100, end - Date.now())); this.wake = () => { clearTimeout(timer); this.wake = undefined; resolve(); }; });
    }
    throw new Error("timeout esperando frame; buffer=" + JSON.stringify(this.messages.slice(-8)).slice(0, 4000));
  }
}

/** Runner mínimo: guarda uma conversa e responde `list`/`archive`/`delete` como o de verdade. */
interface FakeRunner { archives: any[]; deletes: any[]; close: () => void }
async function fakeRunner(port: number, runnerId: string, token = ""): Promise<FakeRunner> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/runner`);
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  const inbox = new Inbox(ws);
  const archives: any[] = [], deletes: any[] = [];
  let removed = false;
  const session = { id: "s-remota", title: "Remota", agent: "mock", cwd: "/srv/p", createdAt: 1, updatedAt: 1, lastMessage: "", count: 1, archived: false };
  const list = () => inbox.send({ t: "sessions", sessions: removed ? [] : [session], recentDirs: [] });
  ws.on("message", (raw) => {
    let m: any; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m?.t === "list") list();
    if (m?.t === "archive") { archives.push(m); if (m.sessionId === session.id) session.archived = m.archived !== false; list(); }
    if (m?.t === "delete") {
      deletes.push(m); const ok = !removed && m.sessionId === session.id; if (ok) removed = true;
      inbox.send({ t: "deleted", reqId: m.reqId, sessionId: m.sessionId, ids: ok ? [m.sessionId] : [], ok, okCount: ok ? 1 : 0 }); list();
    }
  });
  inbox.send({ t: "register", token, info: { runnerId, host: "maquina-" + runnerId, os: "linux", agents: ["mock"], agentDescriptors: [], agentUsage: {}, protocolVersion: RUNNER_PROTOCOL_VERSION, version: "test", label: runnerId } });
  await inbox.take((m) => m.t === "welcome");
  return { archives, deletes, close: () => ws.close() };
}

/** Sobe um Hub isolado, entrega ao cenário e desmonta tudo no fim. */
async function withHub(auth: "on" | "off", run: (hub: { home: string; open: () => Promise<Inbox>; runner: (id: string, token?: string) => Promise<FakeRunner> }) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "jarvis-row-actions-"));
  mkdirSync(join(home, ".jarvis"), { recursive: true });
  const [hubPort, adminPort] = await freePorts(2);
  const env = {
    JARVIS_AUTH: auth, JARVIS_BROWSER: "0", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock",
    JARVIS_CWD: home, JARVIS_HOME: home, USERPROFILE: home, HOME: home, NODE_ENV: "test",
    JARVIS_PORT: String(hubPort), JARVIS_ADMIN_PORT: String(adminPort),
  };
  const hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: ROOT, env: { ...process.env, ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let logs = ""; const add = (b: Buffer) => { logs = (logs + b.toString()).slice(-12000); };
  hub.stdout?.on("data", add); hub.stderr?.on("data", add);
  const closers: Array<() => void> = [];
  try {
    const end = Date.now() + 20_000;
    for (;;) { try { if ((await fetch(`http://127.0.0.1:${hubPort}/health`)).ok) break; } catch { /* subindo */ } if (Date.now() > end) throw new Error("Hub não subiu:\n" + logs); await new Promise((r) => setTimeout(r, 100)); }
    await run({
      home,
      open: async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${hubPort}`); closers.push(() => ws.close());
        await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
        return new Inbox(ws);
      },
      runner: async (id, token) => { const r = await fakeRunner(hubPort, id, token); closers.push(r.close); return r; },
    });
  } finally {
    for (const close of closers) close();
    await stopChild(hub);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp é descartável */ }
  }
}
const newSession = async (c: Inbox, cwd: string): Promise<string> => {
  c.send({ t: "new", agent: "mock", cwd });
  return (await c.take((m) => m.t === "history" && m.session?.agent === "mock")).sessionId;
};
const online = (c: Inbox, id: string) => c.take((m) => m.t === "machines" && m.machines?.some((x: any) => x.id === id && x.online));

test("arquivar e remover vão para a máquina dona da conversa, não para a última aberta", { timeout: 90_000 }, () => withHub("off", async (hub) => {
  const c = await hub.open();
  const localId = await newSession(c, hub.home);
  const runner = await hub.runner("notebook");
  await online(c, "notebook");

  const archivedInAggregate = async (): Promise<Record<string, boolean>> => {
    c.send({ t: "listAll" });
    const all = await c.take((m) => m.t === "sessions" && m.runnerId === "all");
    return Object.fromEntries(all.sessions.filter((s: any) => s.id === localId || s.id === "s-remota").map((s: any) => [s.runnerId, s.archived === true]));
  };
  assert.deepEqual(await archivedInAggregate(), { local: false, notebook: false });

  // Cliente roteado no Hub (padrão do socket) arquiva a conversa do Notebook.
  c.send({ t: "archive", sessionId: "s-remota", runnerId: "notebook", archived: true });
  assert.deepEqual(await archivedInAggregate(), { local: false, notebook: true });

  // E o inverso: roteado no Notebook, arquiva a conversa do Hub.
  c.send({ t: "runner", runnerId: "notebook" });
  await c.take((m) => m.t === "sessions" && m.runnerId === "notebook");
  c.send({ t: "archive", sessionId: localId, runnerId: "local", archived: true });
  const done = await c.take((m) => m.t === "archived");
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.deepEqual(await archivedInAggregate(), { local: true, notebook: true });
  assert.deepEqual(runner.archives.map((m) => m.sessionId), ["s-remota"], "o pedido do Hub não pode vazar para o Notebook");

  // Sem `runnerId` (cliente antigo), segue valendo a máquina selecionada.
  c.send({ t: "archive", sessionId: "s-remota", archived: false });
  assert.deepEqual(await archivedInAggregate(), { local: true, notebook: false });

  // Máquina que não existe: erro visível, nada arquivado por engano no Hub.
  c.send({ t: "archive", sessionId: localId, runnerId: "sumiu", archived: false });
  assert.match((await c.take((m) => m.t === "error")).message, /offline/);
  assert.deepEqual(await archivedInAggregate(), { local: true, notebook: false });

  // Remover, ainda roteado no Notebook: a conversa do Hub sai do Hub e nada chega ao Notebook.
  c.send({ t: "delete", sessionId: localId, runnerId: "sumiu" });
  assert.match((await c.take((m) => m.t === "error")).message, /offline/);
  c.send({ t: "delete", sessionId: localId, runnerId: "local" });
  const local = await c.take((m) => m.t === "deleted");
  assert.deepEqual([local.runnerId, local.ids, local.ok], ["local", [localId], true]);
  assert.equal(runner.deletes.length, 0, "a exclusão do Hub não pode vazar para o Notebook");
  assert.deepEqual(await archivedInAggregate(), { notebook: false });
  // E o inverso: roteado no Hub, remove a do Notebook.
  c.send({ t: "runner", runnerId: "local" });
  c.send({ t: "delete", sessionId: "s-remota", runnerId: "notebook" });
  const remote = await c.take((m) => m.t === "deleted");
  assert.deepEqual([remote.runnerId, remote.ids, remote.ok], ["notebook", ["s-remota"], true]);
  assert.deepEqual(await archivedInAggregate(), {});
}));

test("membro só arquiva e remove na máquina do convite, seja qual for a selecionada", { timeout: 90_000 }, () => withHub("on", async (hub) => {
  const owner = await hub.open();
  owner.send({ t: "claim", code: readFileSync(join(hub.home, ".jarvis", "claim-code.txt"), "utf8").trim(), label: "dono-teste" });
  await owner.take((m) => m.t === "authed" && m.user?.role === "owner");
  const localId = await newSession(owner, hub.home);
  owner.send({ t: "mint_runner", label: "notebook" });
  const minted = await owner.take((m) => m.t === "runner_token");
  const runner = await hub.runner("notebook", minted.token);
  await online(owner, "notebook");
  owner.send({ t: "sec_invite", role: "member", runners: ["notebook"], ttlSec: 3600, label: "membro" });
  const { code } = await owner.take((m) => m.t === "sec_invite_created");
  const member = await hub.open();
  member.send({ t: "redeem", code, label: "membro-teste" });
  await member.take((m) => m.t === "authed" && m.user?.role === "member");

  const refused = async (frame: any) => { member.send(frame); assert.match((await member.take((m) => m.t === "error" || m.t === "archived" || m.t === "deleted")).message || "passou", /sem acesso a esta máquina/, JSON.stringify(frame)); };
  const attempts = async () => {
    await refused({ t: "archive", sessionId: localId, runnerId: "local" });
    await refused({ t: "delete", sessionId: localId, runnerId: "local" });
  };
  // Sem máquina escolhida o socket cai no Hub, que este membro não pode usar.
  await refused({ t: "archive", sessionId: localId });
  await refused({ t: "delete", sessionId: localId });
  await attempts();
  // Com a máquina permitida selecionada, nomear outra no pedido não pode contornar o convite.
  member.send({ t: "runner", runnerId: "notebook" });
  await member.take((m) => m.t === "sessions" && m.runnerId === "notebook");
  await attempts();
  owner.send({ t: "list" });
  const kept = (await owner.take((m) => m.t === "sessions" && m.sessions?.some((s: any) => s.id === localId))).sessions.find((s: any) => s.id === localId);
  assert.equal(kept.archived, false);

  // Na dele, funciona — inclusive num socket novo, que ainda não escolheu máquina (visão "todas").
  member.send({ t: "delete", sessionId: "s-remota", runnerId: "notebook" });
  assert.equal((await member.take((m) => m.t === "deleted")).ok, true);
  assert.deepEqual(runner.deletes.map((m) => m.sessionId), ["s-remota"]);
}));
