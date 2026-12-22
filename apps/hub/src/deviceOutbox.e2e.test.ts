/**
 * E2E da fila do aparelho: o mesmo id reenviado (conexão caiu antes da confirmação) vira UMA mensagem
 * na fila — inclusive com o Hub reiniciado no meio. A sessão é de uma máquina offline de propósito:
 * a fila fica parada e dá para contar os itens, sem rodar agente nenhum.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { RUNNER_PROTOCOL_VERSION } from "@jarvis/protocol";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

class Client {
  private readonly inbox: any[] = [];
  private constructor(readonly ws: WebSocket) { ws.on("message", (raw) => { try { this.inbox.push(JSON.parse(raw.toString())); } catch { /* binário */ } }); }
  static async open(url: string): Promise<Client> {
    const ws = new WebSocket(url), client = new Client(ws);
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
    return client;
  }
  send(m: unknown): void { this.ws.send(JSON.stringify(m)); }
  async take(match: (m: any) => boolean, ms = 20_000): Promise<any> {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = this.inbox.findIndex(match);
      if (i >= 0) return this.inbox.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("timeout; últimas: " + JSON.stringify(this.inbox.slice(-5)).slice(0, 1500));
  }
}

test("fila do aparelho: reenvio do mesmo id não duplica, nem depois de reiniciar o Hub", { timeout: 90_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-outbox-e2e-"));
  mkdirSync(join(home, ".jarvis"), { recursive: true });
  let hub: ChildProcess | undefined, port = 0;
  const start = async (): Promise<Client> => {
    port = await freePort();
    let logs = "";
    hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, JARVIS_AUTH: "off", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock", JARVIS_CWD: home, JARVIS_HOME: home,
      USERPROFILE: home, HOME: home, NODE_ENV: "test", JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(await freePort()) } });
    for (const s of [hub.stdout!, hub.stderr!]) s.on("data", (b) => { logs = (logs + b).slice(-6000); });
    for (const end = Date.now() + 20_000; ;) {
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* subindo */ }
      if (Date.now() > end) throw new Error("Hub não subiu:\n" + logs);
      await new Promise((r) => setTimeout(r, 100));
    }
    const runner = await Client.open(`ws://127.0.0.1:${port}/runner`);
    runner.send({ t: "register", token: "", info: { runnerId: "pc-outro", host: "x", os: "linux", agents: ["mock"], agentDescriptors: [], agentUsage: {}, protocolVersion: RUNNER_PROTOCOL_VERSION, version: "test", label: "Outra máquina" } });
    await runner.take((m) => m.t === "welcome");
    runner.ws.close();
    const client = await Client.open(`ws://127.0.0.1:${port}`);
    await client.take((m) => m.t === "version");
    return client;
  };
  const message = { t: "outbox_send", msgId: "msg-0001", runnerId: "pc-outro", sessionId: "s-remota", text: "escrita no metrô", queuedAt: 1 };
  try {
    let client = await start();
    client.send(message);
    assert.deepEqual(await client.take((m) => m.t === "msg_ack"), { t: "msg_ack", msgId: "msg-0001", ok: true, duplicate: false });
    client.send(message);
    assert.equal((await client.take((m) => m.t === "msg_ack")).duplicate, true);
    client.send({ ...message, msgId: "msg-0002", runnerId: "nao-existe" });
    assert.equal((await client.take((m) => m.t === "msg_ack")).ok, false);
    client.ws.close();
    await stopChild(hub!);

    client = await start();
    client.send(message);
    assert.equal((await client.take((m) => m.t === "msg_ack")).duplicate, true, "o Hub reiniciado ainda lembra o id");
    client.send({ ...message, msgId: "msg-0003", text: "segunda" });
    assert.equal((await client.take((m) => m.t === "msg_ack")).duplicate, false);
    // A fila durável do Hub: exatamente as duas, na ordem, com a primeira UMA vez só.
    const queued = (): string[] => (JSON.stringify(JSON.parse(readFileSync(join(home, ".jarvis", "queues.json"), "utf8"))).match(/msg-\d{4}/g) || []);
    for (const end = Date.now() + 5_000; queued().length < 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(queued(), ["msg-0001", "msg-0003"]);
    client.ws.close();
  } finally {
    if (hub) await stopChild(hub);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp é descartável */ }
  }
});
