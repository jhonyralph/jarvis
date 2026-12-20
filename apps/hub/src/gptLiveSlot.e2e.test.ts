import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";

// O slot do GPT-Live (uma sessão por vez) não pode ficar preso numa sessão que ninguém vê:
// - a MESMA janela pedindo de novo = o cliente dela já não tem sessão → o resto é encerrado e abre;
// - OUTRA janela/aparelho = erro com os dados da sessão que ocupa, e `replace:true` (confirmado na
//   tela) encerra a antiga (pedindo ao cliente dela que feche o WebRTC) e abre a nova.
// Nenhuma oferta de áudio é enviada: nada aqui fala com a OpenAI.

const root = fileURLToPath(new URL("../../../", import.meta.url));
async function port(): Promise<number> {
  const server = createServer(); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const n = (server.address() as { port: number }).port; await new Promise<void>((r) => server.close(() => r())); return n;
}

test("GPT-Live: reabrir na mesma janela limpa o resto; outra janela pergunta e substitui com replace", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-gptlive-slot-")); mkdirSync(join(home, ".jarvis"));
  const hubPort = await port(), adminPort = await port();
  let child: ChildProcess | undefined, logs = "";
  const sockets: WebSocket[] = [];
  try {
    child = spawn(process.execPath, ["--import", "tsx", "apps/hub/src/index.ts"], { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
      JARVIS_AUTH: "off", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock", JARVIS_WAKE_AGENT: "mock", JARVIS_CWD: home,
      JARVIS_HOME: home, HOME: home, USERPROFILE: home, NODE_ENV: "test", JARVIS_PORT: String(hubPort), JARVIS_ADMIN_PORT: String(adminPort),
      JARVIS_VOICE_WARMUP: "0", JARVIS_CAPACITY_SAMPLE_MS: "0", OPENAI_API_KEY: "sk-test-not-used", JARVIS_OPENAI_API_KEY: "" } });
    child.stdout?.on("data", (b) => { logs += b; }); child.stderr?.on("data", (b) => { logs += b; });
    const until = Date.now() + 15_000; let ready = false;
    while (Date.now() < until) { try { if ((await fetch(`http://127.0.0.1:${hubPort}/health`)).ok) { ready = true; break; } } catch {} await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(ready, logs);

    async function client() {
      const frames: any[] = [];
      const ws = new WebSocket(`ws://127.0.0.1:${hubPort}`); sockets.push(ws);
      ws.on("message", (raw) => { frames.push(JSON.parse(raw.toString())); });
      await new Promise<void>((r, reject) => { ws.once("open", r); ws.once("error", reject); });
      const take = async (pred: (m: any) => boolean, ms = 12_000): Promise<any> => {
        const end = Date.now() + ms;
        while (Date.now() < end) { const i = frames.findIndex(pred); if (i >= 0) return frames.splice(i, 1)[0]; await new Promise((r) => setTimeout(r, 20)); }
        throw new Error("Missing frame: " + JSON.stringify(frames.slice(-6)) + "\n" + logs.slice(-4000));
      };
      await take((m) => m.t === "version");
      return { ws, frames, take, send: (m: unknown) => ws.send(JSON.stringify(m)) };
    }

    const a = await client();
    a.send({ t: "new", agent: "mock", cwd: home });
    const hist = await a.take((m) => m.t === "history" && m.session?.agent === "mock");
    const sid = hist.sessionId;
    const open = (c: Awaited<ReturnType<typeof client>>, requestId: string, extra: Record<string, unknown> = {}) =>
      c.send({ t: "gpt_live_open", requestId, deviceId: "browser:test", sessionId: sid, runnerId: "local", ...extra });
    const answer = (c: Awaited<ReturnType<typeof client>>, requestId: string) =>
      c.take((m) => (m.t === "gpt_live_opened" || m.t === "gpt_live_open_error") && m.requestId === requestId);

    open(a, "slot_first_1");
    const first = await answer(a, "slot_first_1");
    assert.equal(first.t, "gpt_live_opened", JSON.stringify(first));

    // Mesma janela pede de novo (o cliente dela perdeu a sessão): antes ficava preso em
    // "esta conexão já possui uma sessão GPT-Live"; agora encerra o resto e abre outra.
    open(a, "slot_again_2");
    const again = await answer(a, "slot_again_2");
    assert.equal(again.t, "gpt_live_opened", JSON.stringify(again));
    assert.notEqual(again.liveSessionId, first.liveSessionId);
    await a.take((m) => m.t === "live_state" && m.liveSessionId === first.liveSessionId && m.state === "stopped" && m.reason === "replaced");

    // Outra janela: recebe o erro COM os dados de quem ocupa o slot, sem derrubar nada.
    const b = await client();
    open(b, "slot_other_3");
    const busy = await answer(b, "slot_other_3");
    assert.equal(busy.t, "gpt_live_open_error");
    assert.equal(busy.code, "live_already_active");
    assert.equal(busy.existing?.liveSessionId, again.liveSessionId);
    assert.equal(busy.existing?.platform, "browser");
    assert.equal(typeof busy.existing?.openedAt, "number");

    // Confirmado na tela: replace encerra a da janela A (que recebe o pedido de fechar o WebRTC).
    open(b, "slot_replace_4", { replace: true });
    const replaced = await answer(b, "slot_replace_4");
    assert.equal(replaced.t, "gpt_live_opened", JSON.stringify(replaced));
    await a.take((m) => m.t === "gpt_live_close_request" && m.liveSessionId === again.liveSessionId && m.reason === "replaced");
    await a.take((m) => m.t === "live_state" && m.liveSessionId === again.liveSessionId && m.state === "stopped" && m.reason === "replaced");

    // E a janela A, sem sessão agora, vê a B como ocupante (o registro antigo dela não a prende).
    open(a, "slot_after_5");
    const after = await answer(a, "slot_after_5");
    assert.equal(after.t, "gpt_live_open_error");
    assert.equal(after.code, "live_already_active");
    assert.equal(after.existing?.liveSessionId, replaced.liveSessionId);
  } finally {
    for (const ws of sockets) { try { ws.close(); } catch {} }
    if (child) await stopChild(child);
    rmSync(home, { recursive: true, force: true });
  }
});
