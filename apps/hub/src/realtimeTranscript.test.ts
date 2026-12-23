import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Roda o realtime.js de verdade (o que o navegador carrega) com um WebRTC falso e confere o que vai
// para o Hub como transcrição da conversa do GPT-Live.
function load() {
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
    requestAnswer: async () => ({ sdp: "answer" }),
    tx: (message: any) => { toHub.push(message); return true; },
  });
  const event = (payload: Record<string, unknown>) => dc.onmessage({ data: JSON.stringify(payload) });
  const transcript = () => toHub.filter((m) => m.t === "gpt_live_transcript").map((m) => [m.role, m.text]);
  return { client, event, transcript, toHub };
}

test("transcrição do GPT-Live: cada fala completa vai ao Hub uma vez, na ordem", async () => {
  const { client, event, transcript, toHub } = load();
  assert.equal(await client.start(), true);
  event({ type: "input_audio_buffer.speech_started" });
  event({ type: "session.input_transcript.delta", delta: "Pode começar " });
  event({ type: "session.input_transcript.delta", delta: "a entrevista." });
  // Mesma fala por dois canais (áudio e texto): entra uma vez só.
  event({ type: "response.output_audio_transcript.delta", delta: "Claro. Fale da sua " });
  event({ type: "response.output_text.delta", delta: "Claro. Fale da sua " });
  event({ type: "response.output_audio_transcript.delta", delta: "experiência." });
  event({ type: "response.output_text.delta", delta: "experiência." });
  event({ type: "response.done" });
  assert.deepEqual(transcript(), [["user", "Pode começar a entrevista."], ["assistant", "Claro. Fale da sua experiência."]]);
  assert.ok(toHub.every((m) => m.t !== "gpt_live_transcript" || m.liveSessionId === "live_abc123"));
});

test("transcrição do GPT-Live: interrupção guarda o que já foi falado; o fim da sessão guarda o que restou", async () => {
  const { client, event, transcript } = load();
  await client.start();
  event({ type: "response.output_audio_transcript.delta", delta: "Na sua última resposta" });
  event({ type: "input_audio_buffer.speech_started" }); // usuário interrompeu
  event({ type: "session.input_transcript.delta", delta: "Espera, deixa eu completar" });
  const stopping = client.stop("user");
  event({ type: "session.closed" });
  await stopping;
  assert.deepEqual(transcript(), [["assistant", "Na sua última resposta"], ["user", "Espera, deixa eu completar"]]);
});

test("transcrição do GPT-Live: pedido delegado ao Jarvis fecha a fala do usuário antes do pedido", async () => {
  const { client, event, toHub } = load();
  await client.start();
  event({ type: "session.input_transcript.delta", delta: "salva o resumo dessa entrevista" });
  event({ type: "session.delegation.created", delegation: { id: "del_1", target: "client" } });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const kinds = toHub.map((m) => m.t);
  assert.ok(kinds.indexOf("gpt_live_transcript") >= 0 && kinds.indexOf("gpt_live_transcript") < kinds.indexOf("gpt_live_delegation"), kinds.join(","));
  assert.equal(toHub.find((m) => m.t === "gpt_live_delegation").text, "salva o resumo dessa entrevista");
});
