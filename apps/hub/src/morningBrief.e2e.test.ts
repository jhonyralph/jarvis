/**
 * E2E do resumo da manhã: a rotina criada na tela roda no Hub sem chamar IA nenhuma, grava o resumo na
 * própria sessão, e o pedido por voz devolve a versão falada.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";
import { dateKey } from "./morningBrief.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((r) => server.close(() => r()));
  return port;
}

test("resumo da manhã: rotina do Hub sem IA e pedido por voz", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-brief-e2e-")), today = dateKey(new Date());
  const reports = join(home, ".jarvis", "news", "reports", today);
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, "t.json"), JSON.stringify({ id: "r", topicId: "t", topicName: "Tecnologia", date: today, generatedAt: 1, items: [{ storyId: "s", status: "new", headline: "Manchete de teste", sentences: [], sources: [], grounded: true }] }));
  const port = await freePort();
  let hub: ChildProcess | undefined, ws: WebSocket | undefined, logs = "";
  const inbox: any[] = [];
  const take = async (match: (m: any) => boolean, ms = 20_000): Promise<any> => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = inbox.findIndex(match);
      if (i >= 0) return inbox.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("timeout; últimas: " + JSON.stringify(inbox.slice(-4)).slice(0, 1500) + "\n" + logs);
  };
  try {
    hub = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: ROOT, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: {
      ...process.env, JARVIS_AUTH: "off", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock", JARVIS_CWD: home, JARVIS_HOME: home,
      USERPROFILE: home, HOME: home, NODE_ENV: "test", JARVIS_PORT: String(port), JARVIS_ADMIN_PORT: String(await freePort()) } });
    for (const s of [hub.stdout!, hub.stderr!]) s.on("data", (b) => { logs = (logs + b).slice(-4000); });
    for (const end = Date.now() + 20_000; ;) {
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* subindo */ }
      if (Date.now() > end) throw new Error("Hub não subiu:\n" + logs);
      await new Promise((r) => setTimeout(r, 100));
    }
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.on("message", (raw) => { try { inbox.push(JSON.parse(raw.toString())); } catch { /* binário */ } });
    await take((m) => m.t === "version");
    const send = (m: unknown): void => ws!.send(JSON.stringify(m));

    send({ t: "routine_add", routine: { name: "Resumo da manhã", kind: "morning_brief", prompt: "", cron: "0 3 1 1 *", hour: 0, minute: 0 } });
    const added = (await take((m) => m.t === "routines")).routines[0];
    assert.equal(added.kind, "morning_brief");
    send({ t: "routine_run", id: added.id });
    let done: any;
    for (const end = Date.now() + 15_000; !done && Date.now() < end;) {
      send({ t: "routines" });
      const row = (await take((m) => m.t === "routines")).routines[0];
      if (row.lastOutcome) done = row; else await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(done?.lastOutcome, "ok", done?.lastError);
    send({ t: "open", sessionId: `routine-${added.id}` });
    const history = await take((m) => m.t === "history" && m.sessionId === `routine-${added.id}`);
    assert.equal(history.messages.length, 1, "só o resumo: nenhum turno de IA");
    assert.match(history.messages[0].text, /Tecnologia: Manchete de teste/);

    // Editar para voltar a ser rotina comum (o JSON só sabe mandar null).
    inbox.length = 0; // listas que sobraram da espera acima
    send({ t: "routine_update", id: added.id, patch: { kind: null, prompt: "oi" } });
    assert.equal((await take((m) => m.t === "routines")).routines[0].kind, undefined);

    send({ t: "realtime_tool_call", callId: "c1", requestId: "pedido-1", text: "resumo da manhã" });
    const spoken = await take((m) => m.t === "conversation_reply" && m.requestId === "pedido-1");
    assert.match(spoken.text, /Nas notícias: Manchete de teste\./);
    assert.doesNotMatch(spoken.text, /[*#-]/);
  } finally {
    ws?.close();
    if (hub) await stopChild(hub);
    try { rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp é descartável */ }
  }
});
