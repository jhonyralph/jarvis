import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Chat de texto junto do GPT-Live (2026-12-20): roda o realtime.js de verdade com um WebRTC falso e
// confere o que vai pelo canal de dados para a OpenAI quando o dono digita/cola no composer.
function load(mode?: string) {
  const code = readFileSync(new URL("../web/realtime.js", import.meta.url), "utf8");
  const dc: any = { readyState: "open", sent: [] as any[], send(raw: string) { this.sent.push(JSON.parse(raw)); }, close() { this.readyState = "closed"; } };
  class FakePeer {
    iceGatheringState = "complete"; localDescription = { sdp: "offer" }; ontrack: unknown = null;
    createDataChannel() { return dc; } addTrack() {} async createOffer() { return { sdp: "offer" }; }
    async setLocalDescription() {} async setRemoteDescription() {} addEventListener() {} removeEventListener() {} close() {}
  }
  const window: any = {
    RTCPeerConnection: FakePeer,
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    document: { createElement: () => ({ setAttribute() {}, style: {}, pause() {}, remove() {} }), body: { appendChild() {} } },
    crypto: { randomUUID: () => `${Math.random().toString(16).slice(2)}-0000-0000-0000-000000000000` },
  };
  vm.runInNewContext(code, { window, setTimeout, clearTimeout });
  const toHub: any[] = [];
  const client = window.createJarvisRealtime({
    requestOpen: async () => ({ liveSessionId: "live_abc123" }),
    requestAnswer: async () => ({ sdp: "answer", ...(mode ? { mode } : {}) }),
    tx: (message: any) => { toHub.push(message); return true; },
  });
  const appended = () => dc.sent.filter((e: any) => e.type === "session.thinking.append");
  return { client, dc, toHub, appended };
}

test("chat do Live, modo tipado: o texto entra no contexto e a Live é chamada a responder", async () => {
  const { client, dc, toHub, appended } = load("typed_tools");
  assert.equal(await client.start(), true);
  assert.equal(client.mode(), "typed_tools");
  const r = client.injectText("Lê o study-sheet e me pergunta os anos de Node");
  assert.equal(r.ok, true);
  assert.equal(appended().length, 1);
  assert.equal(appended()[0].delegation_id, null);
  assert.match(appended()[0].content, /Mensagem digitada pelo usuário no chat; responda a ela:\nLê o study-sheet/);
  assert.equal(dc.sent[dc.sent.length - 1].type, "response.create", "no tipado ela responde na hora");
  assert.deepEqual(toHub.filter((m) => m.t === "gpt_live_transcript").map((m) => m.text), ["[chat] Lê o study-sheet e me pergunta os anos de Node"]);
});

test("chat do Live, modo de texto: só entra no contexto (response.create não é permitido nesse modo)", async () => {
  const { client, dc } = load("textual_fallback");
  await client.start();
  assert.equal(client.injectText("oi").ok, true);
  assert.equal(dc.sent.some((e: any) => e.type === "response.create"), false);
});

test("chat do Live: texto longo vai em pedaços de 1.800 e avisa o corte; anexo não dispara resposta", async () => {
  const { client, dc, appended } = load("typed_tools");
  await client.start();
  const r = client.injectText("a".repeat(4_000), { label: "Anexo \"guia.md\"", respond: false, transcript: false, note: "Documento inteiro em C:/x.md" });
  assert.equal(r.ok, true);
  assert.equal(r.truncated, false);
  const parts = appended();
  assert.equal(parts.length, 4, "3 pedaços + a nota");
  assert.match(parts[0].content, /^Anexo "guia\.md" \(parte 1\/3\):\n/);
  assert.equal(parts[2].content.endsWith("a".repeat(400)), true);
  assert.match(parts[3].content, /Documento inteiro em C:\/x\.md/);
  assert.equal(dc.sent.some((e: any) => e.type === "response.create"), false);
  const huge = client.injectText("b".repeat(20_000), { respond: false, transcript: false });
  assert.equal(huge.truncated, true);
  assert.match(appended()[appended().length - 1].content, /parte 8\/8, o resto foi cortado/);
});

test("chat do Live: sem sessão ativa ou texto vazio, não envia nada", async () => {
  const { client, dc } = load("typed_tools");
  const before = client.injectText("oi");
  assert.equal(before.ok, false);
  assert.equal(before.error, "GPT-Live não está ativo");
  await client.start();
  assert.equal(client.injectText("   ").ok, false);
  assert.equal(dc.sent.length, 0);
});
