/**
 * E2E das ferramentas do dono (e-mail, tela) num Hub com login ligado, um dono e um membro.
 * O que só o Hub inteiro prova:
 *  - o job em segundo plano pedido por um MEMBRO continua como turno dele, sem a ponte do dono;
 *  - depois que uma ferramenta do dono roda, a conversa é só dele e o membro que a via sai;
 *  - um aparelho do dono parado na senha extra não recebe o que o Hub transmite aos donos;
 *  - uma aba qualquer que se anuncia como "computador" não recebe os comandos dele.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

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
  async take(match: (m: any) => boolean, label: string, ms = 20_000): Promise<any> {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = this.inbox.findIndex(match);
      if (i >= 0) return this.inbox.splice(i, 1)[0];
      await sleep(20);
    }
    throw new Error(`${this.name}: não chegou ${label}; últimas: ${JSON.stringify(this.inbox.filter((m) => m.t !== "workspace_event" && m.t !== "machines").slice(-6)).slice(0, 1800)}`);
  }
  /** Resposta da IA nesta sessão cujo texto contém `piece`. */
  answer(sessionId: string, piece: string): Promise<any> {
    return this.take((m) => m.t === "agent_event" && m.sessionId === sessionId && m.event?.kind === "completed" && String(m.event.text).includes(piece), `resposta com "${piece}" em ${sessionId}`, 30_000).then((m) => m.event.text);
  }
}

test("ferramentas do dono: só em turno dele, e o que elas trazem fica só com ele", { timeout: 150_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-owner-tools-"));
  mkdirSync(join(home, ".jarvis"), { recursive: true });
  const port = await freePort(), url = `ws://127.0.0.1:${port}`;
  const hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
    ...process.env, JARVIS_AUTH: "on", JARVIS_BROWSER: "0", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock", JARVIS_CWD: home, JARVIS_HOME: home,
    USERPROFILE: home, HOME: home, NODE_ENV: "test", JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(await freePort()) } });
  let logs = "";
  for (const s of [hub.stdout!, hub.stderr!]) s.on("data", (b) => { logs = (logs + b).slice(-6000); });
  const peers: Peer[] = [];
  const open = async (name: string): Promise<Peer> => { const p = await Peer.open(url, name); peers.push(p); return p; };
  try {
    for (const end = Date.now() + 30_000; ;) {
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* subindo */ }
      if (Date.now() > end) throw new Error("Hub não subiu:\n" + logs);
      await sleep(100);
    }
    const owner = await open("dono");
    owner.send({ t: "claim", code: readFileSync(join(home, ".jarvis", "claim-code.txt"), "utf8").trim(), label: "dono-teste" });
    const { token } = await owner.take((m) => m.t === "authed" && m.user?.role === "owner", "login do dono");
    owner.send({ t: "screen_access", on: true });
    await owner.take((m) => m.t === "screen_state" && m.aiAccess === true, "leitura da tela ligada");
    owner.send({ t: "sec_invite", role: "member", runners: ["local"], ttlSec: 3600, label: "membro" });
    const { code } = await owner.take((m) => m.t === "sec_invite_created", "convite");
    const member = await open("membro");
    member.send({ t: "redeem", code, label: "membro-teste" });
    await member.take((m) => m.t === "authed" && m.user?.role === "member", "login do membro");

    // Controle: no turno do dono a ponte existe e responde (sem listener conectado, com a explicação).
    // A sessão começa aberta aos dois, que é o normal numa máquina compartilhada.
    owner.send({ t: "open", sessionId: "s-dono" });
    owner.send({ t: "send", sessionId: "s-dono", text: "oi", msgId: "dono-000001" });
    await owner.answer("s-dono", "oi");
    member.send({ t: "open", sessionId: "s-dono" });
    await member.take((m) => m.t === "history" && m.sessionId === "s-dono" && m.messages?.length > 0, "a sessão ainda compartilhada");
    owner.send({ t: "send", sessionId: "s-dono", text: "\n```jarvis-run\necho [fixture:owner-tool] do dono\n```\n", msgId: "dono-000002" });
    assert.match(await owner.answer("s-dono", "ponte="), /ponte=aberta: .*listener/);
    // A continuação do job do dono é turno do dono.
    assert.match(await owner.answer("s-dono", "job de background"), /ponte=aberta/);
    // Uma ferramenta do dono rodou: quem não é ele sai da conversa e não volta.
    await member.take((m) => m.t === "session_access_revoked" && m.sessionId === "s-dono", "aviso de que perdeu o acesso");
    member.inbox.length = 0;
    member.send({ t: "open", sessionId: "s-dono" });
    await sleep(400);
    assert.equal(member.inbox.some((m) => m.t === "history" && m.sessionId === "s-dono" && m.messages?.length), false);

    // O caso que vazava: o job do membro termina e a sessão continua "sozinha".
    member.send({ t: "open", sessionId: "s-membro" });
    member.send({ t: "send", sessionId: "s-membro", text: "\n```jarvis-run\necho [fixture:owner-tool] do membro\n```\n", msgId: "membro-00001" });
    assert.match(await member.answer("s-membro", "ponte="), /ponte=nenhuma/);
    assert.match(await member.answer("s-membro", "job de background"), /ponte=nenhuma/);

    // Mensagem guardada no aparelho leva o modo em que foi escrita.
    owner.send({ t: "open", sessionId: "s-fila" });
    owner.send({ t: "outbox_send", msgId: "fila-000001", runnerId: "local", sessionId: "s-fila", text: "[fixture:owner-tool]", permissionMode: "plan" });
    assert.match(await owner.answer("s-fila", "ponte="), /modo=plan /);

    // Uma aba do próprio dono que se diz "computador" não vira o computador.
    const tab = await open("aba");
    tab.send({ t: "auth", token });
    await tab.take((m) => m.t === "authed", "login da aba");
    tab.send({ t: "pc_caps", commands: 1, desktop: "ok" });
    owner.send({ t: "realtime_tool_call", callId: "c1", requestId: "pedido-1", text: "aumente o volume do computador" });
    await sleep(800);
    assert.equal(tab.inbox.some((m) => m.t === "pc_command"), false);
    owner.send({ t: "screen_state" });
    assert.equal((await owner.take((m) => m.t === "screen_state", "estado da tela")).ready, false);

    // Senha extra: quem ainda não a digitou não recebe o que vai para as telas do dono.
    owner.send({ t: "set_pass", new: "senha-de-teste-123" });
    await owner.take((m) => m.t === "pass_set", "senha extra ligada");
    const locked = await open("na senha");
    locked.send({ t: "auth", token });
    await locked.take((m) => m.t === "need_pass" || m.needPass === true || m.verified === false, "pedido da senha");
    owner.inbox.length = 0;
    owner.send({ t: "screen_access", on: false });
    await owner.take((m) => m.t === "screen_state" && m.aiAccess === false, "leitura desligada");
    await sleep(300);
    assert.equal(locked.inbox.some((m) => m.t === "screen_state"), false);
    locked.send({ t: "verify", pass: "senha-de-teste-123" });
    await locked.take((m) => m.t === "authed" && m.verified === true, "senha aceita");
    owner.send({ t: "screen_access", on: true });
    await locked.take((m) => m.t === "screen_state" && m.aiAccess === true, "agora recebe");
  } catch (error) { throw new Error(`${(error as Error).stack}\n--- hub ---\n${logs}`); } finally {
    for (const p of peers) p.ws.close();
    await stopChild(hub);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp é descartável */ }
  }
});
