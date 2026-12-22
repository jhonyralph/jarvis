/**
 * E2E da leitura da tela: quem lê é o listener DESTA máquina (segredo em disco). O de outro computador,
 * mesmo autenticado e anunciando a capacidade, não pode virar a "tela do dono".
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}
class Peer {
  readonly inbox: any[] = [];
  private constructor(readonly ws: WebSocket, private readonly name: string) {
    ws.on("message", (raw) => { try { this.inbox.push(JSON.parse(raw.toString())); } catch { /* binário */ } });
  }
  static async open(url: string, name: string): Promise<Peer> {
    const peer = new Peer(new WebSocket(url), name);
    await new Promise<void>((res, rej) => { peer.ws.once("open", () => res()); peer.ws.once("error", rej); });
    return peer;
  }
  send(m: unknown): void { this.ws.send(JSON.stringify(m)); }
  async take(match: (m: any) => boolean, label: string, ms = 15_000): Promise<any> {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = this.inbox.findIndex(match);
      if (i >= 0) return this.inbox.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`${this.name}: não chegou ${label}; últimas: ${JSON.stringify(this.inbox.slice(-4)).slice(0, 1200)}`);
  }
}

test("tela: só o listener da própria máquina lê, e o pedido vai e volta por ele", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-screen-e2e-"));
  const port = await freePort(), adminPort = await freePort(), url = `ws://127.0.0.1:${port}`;
  let hub: ChildProcess | undefined, logs = "";
  const peers: Peer[] = [];
  const open = async (name: string): Promise<Peer> => { const p = await Peer.open(url, name); peers.push(p); return p; };
  try {
    hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, JARVIS_AUTH: "off", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_CWD: home, JARVIS_HOME: home,
      USERPROFILE: home, HOME: home, NODE_ENV: "test", JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(adminPort) } });
    for (const s of [hub.stdout!, hub.stderr!]) s.on("data", (b) => { logs = (logs + b).slice(-4000); });
    for (const end = Date.now() + 30_000; ;) {
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* subindo */ }
      if (Date.now() > end) throw new Error("Hub não subiu:\n" + logs);
      await new Promise((r) => setTimeout(r, 100));
    }
    const owner = await open("dono");
    owner.send({ t: "screen_state" });
    const cold = await owner.take((m) => m.t === "screen_state", "estado inicial");
    assert.deepEqual([cold.aiAccess, cold.ready], [false, false]);
    assert.match(cold.reason, /listener/);

    // Outro computador: autenticado de verdade, anuncia que lê a tela, e mesmo assim não serve.
    const minted = await (await fetch(`http://127.0.0.1:${adminPort}/admin/voice-token`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "Notebook", deviceId: "desktop:notebook" }),
    })).json() as { token: string; deviceId: string };
    const remote = await open("notebook");
    remote.send({ t: "voice_auth", token: minted.token, deviceId: minted.deviceId, label: "Notebook" });
    await remote.take((m) => m.t === "voice_auth_ok", "voice_auth_ok");
    remote.send({ t: "wake_hello", deviceId: minted.deviceId, kind: "desktop", capabilities: { wake: true, capture: true } });
    await remote.take((m) => m.t === "voice_ownership_state", "registro do notebook");
    remote.send({ t: "pc_caps", commands: 0, desktop: "ok" });
    owner.inbox.length = 0;
    owner.send({ t: "screen_test" });
    const refused = await owner.take((m) => m.t === "screen_test", "recusa");
    assert.equal(refused.ok, false);
    assert.equal(remote.inbox.some((m) => m.t === "desktop_request"), false, "o notebook não pode receber o pedido");

    // Um navegador qualquer também não vira leitor só por mandar o frame.
    owner.send({ t: "pc_caps", commands: 0, desktop: "ok" });
    owner.send({ t: "screen_state" });
    assert.equal((await owner.take((m) => m.t === "screen_state", "estado sem listener")).ready, false);

    const wakeToken = readFileSync(join(home, ".jarvis", "wake-token"), "utf8").trim();
    const local = await open("listener");
    local.send({ t: "wake_hello", wakeToken });
    await local.take((m) => m.t === "voice_cfg" || m.t === "voice_ownership_state", "registro do listener");
    owner.inbox.length = 0;
    local.send({ t: "pc_caps", commands: 0, desktop: "ok", wakeToken });
    assert.equal((await owner.take((m) => m.t === "screen_state", "pronto")).ready, true);

    owner.send({ t: "screen_test" });
    const win = { id: "0x10", title: "Bloco de notas", process: "notepad.exe", front: true };
    const list = await local.take((m) => m.t === "desktop_request", "pedido da lista");
    assert.equal(list.op, "windows");
    // Resposta vinda de outro socket com o id certo não vale.
    owner.send({ t: "desktop_result", id: list.id, ok: true, data: { windows: [] } });
    local.send({ t: "desktop_result", id: list.id, ok: true, data: { windows: [win] }, wakeToken });
    const read = await local.take((m) => m.t === "desktop_request", "pedido do texto");
    assert.equal(read.op, "read");
    local.send({ t: "desktop_result", id: read.id, ok: true, data: { window: win, text: "primeira\nsegunda" }, wakeToken });
    const shown = await owner.take((m) => m.t === "screen_test", "resultado");
    assert.deepEqual([shown.ok, shown.windows, shown.window, shown.lines], [true, 1, "Bloco de notas", ["primeira", "segunda"]]);

    owner.send({ t: "screen_access", on: true });
    assert.equal((await owner.take((m) => m.t === "screen_state" && m.aiAccess, "ligado")).aiAccess, true);
    owner.inbox.length = 0;
    local.ws.close();
    assert.equal((await owner.take((m) => m.t === "screen_state", "listener caiu")).ready, false);
  } finally {
    for (const p of peers) p.ws.close();
    if (hub) await stopChild(hub);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp é descartável */ }
  }
});
