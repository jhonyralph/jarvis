import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebSocket from "ws";
import { stopChild } from "../../../packages/core/src/fixtures/stop-child.js";

// O app nativo anterior à 0.72.0 ignora a chamada de ferramenta da OpenAI, e o Live emudece esperando
// o resultado. O Hub só pode abrir a sessão com ferramentas quando o app diz que sabe respondê-las.
// A OpenAI é simulada dentro do processo do Hub: nada aqui sai para a rede.

const root = fileURLToPath(new URL("../../../", import.meta.url));
async function port(): Promise<number> {
  const server = createServer(); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const n = (server.address() as { port: number }).port; await new Promise<void>((r) => server.close(() => r())); return n;
}

test("Live nativo: ferramentas só para app 0.72.0 em diante; app antigo abre no modo de texto", { timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "jarvis-native-live-tools-")); mkdirSync(join(home, ".jarvis"));
  const mock = join(home, "openai-mock.mjs");
  writeFileSync(mock, `const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (!String(input?.url || input).startsWith("https://api.openai.com/")) return real(input, init);
  const type = JSON.parse(String(init.body)).session.delegation.type;
  return new Response(JSON.stringify({ session: { id: "prov" }, transport: { type: "webrtc", sdp: "answer-" + type } }), { status: 201, headers: { "content-type": "application/json" } });
};
`);
  const hubPort = await port(), adminPort = await port();
  let child: ChildProcess | undefined, logs = "";
  const sockets: WebSocket[] = [];
  try {
    child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(mock).href, "apps/hub/src/index.ts"], { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
      JARVIS_AUTH: "off", JARVIS_ENABLE_MOCK: "1", JARVIS_AGENT: "mock", JARVIS_SEARCH_AGENT: "mock", JARVIS_WAKE_AGENT: "mock", JARVIS_CWD: home,
      JARVIS_HOME: home, HOME: home, USERPROFILE: home, NODE_ENV: "test", JARVIS_PORT: String(hubPort), JARVIS_ADMIN_PORT: String(adminPort),
      JARVIS_VOICE_WARMUP: "0", JARVIS_CAPACITY_SAMPLE_MS: "0", OPENAI_API_KEY: "sk-test-not-used", JARVIS_OPENAI_API_KEY: "",
      JARVIS_LIVE_TYPED_TOOLS: "1", JARVIS_LIVE_RESPONSES_MODEL: "modelo-de-teste" } });
    child.stdout?.on("data", (b) => { logs += b; }); child.stderr?.on("data", (b) => { logs += b; });
    const until = Date.now() + 15_000; let ready = false;
    while (Date.now() < until) { try { if ((await fetch(`http://127.0.0.1:${hubPort}/health`)).ok) { ready = true; break; } } catch {} await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(ready, "o Hub de teste não subiu: " + logs.slice(-2000));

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
      return { take, send: (m: unknown) => ws.send(JSON.stringify(m)) };
    }

    const web = await client();
    await web.take((m) => m.t === "version");
    web.send({ t: "new", agent: "mock", cwd: home });
    const sessionId = (await web.take((m) => m.t === "history" && m.session?.agent === "mock")).sessionId;

    let n = 0;
    /** Abre o Live como o app faz (WebView pede, socket nativo autentica e oferece áudio) e devolve o SDP. */
    async function openAs(extra: Record<string, unknown>): Promise<string> {
      const requestId = `native_tools_${++n}`;
      web.send({ t: "live_open", requestId, deviceId: "android:teste", platform: "android", sessionId, runnerId: "local", ...extra });
      const opened = await web.take((m) => (m.t === "live_opened" || m.t === "live_error") && m.requestId === requestId);
      assert.equal(opened.t, "live_opened", JSON.stringify(opened));
      const native = await client();
      native.send({ t: "live_auth", ticket: opened.ticket });
      await native.take((m) => m.t === "live_auth_ok");
      native.send({ t: "live_offer", liveSessionId: opened.liveSessionId, sdp: "offer" });
      const answer = await native.take((m) => m.t === "live_answer" || m.t === "live_error");
      assert.equal(answer.t, "live_answer", JSON.stringify(answer));
      native.send({ t: "live_close_ack", liveSessionId: opened.liveSessionId, reason: "teste" });
      await native.take((m) => m.t === "live_state" && m.liveSessionId === opened.liveSessionId && m.state === "stopped");
      return answer.sdp;
    }

    assert.equal(await openAs({ appVersion: "0.71.0" }), "answer-client", "app antigo não pode receber ferramentas");
    assert.equal(await openAs({}), "answer-client", "sem versão informada vale como app antigo");
    assert.equal(await openAs({ appVersion: "0.72.0" }), "answer-responses", "app novo recebe as ferramentas");
  } finally {
    for (const ws of sockets) { try { ws.close(); } catch {} }
    if (child) await stopChild(child);
    rmSync(home, { recursive: true, force: true });
  }
});
