import test from "node:test";
import assert from "node:assert/strict";
import { createGPTLiveCall } from "./liveApi.js";

test("createGPTLiveCall sends the WebRTC offer and client delegation through the Hub", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousJarvisKey = process.env.JARVIS_OPENAI_API_KEY;
  const previousFetch = globalThis.fetch;
  let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
  process.env.OPENAI_API_KEY = "test-key";
  delete process.env.JARVIS_OPENAI_API_KEY;
  globalThis.fetch = (async (input, init) => {
    request = { input, init };
    return new Response(JSON.stringify({
      session: { id: "live_provider" },
      transport: { type: "webrtc", sdp: "answer-sdp" },
    }), { status: 201, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await createGPTLiveCall("offer-sdp");
    assert.equal(result.sdp, "answer-sdp");
    assert.equal(result.sessionId, "live_provider");
    assert.equal(request?.input.toString(), "https://api.openai.com/v1/live/sessions");
    assert.equal(request?.init?.method, "POST");
    assert.equal((request?.init?.headers as Record<string, string>).authorization, "Bearer test-key");
    const body = JSON.parse(String(request?.init?.body));
    assert.equal(body.transport.sdp, "offer-sdp");
    assert.equal(body.session.model, "gpt-live-1.1");
    assert.equal(body.session.delegation.type, "client");
    assert.deepEqual(body.session.client.data_channel.allowed_client_events, ["session.thinking.append", "session.commentary.append", "session.close"]);
    assert.equal(body.session.idle_timeout_s, 30);
    assert.deepEqual(body.session.wake_policy, { type: "speech" });
    assert.equal(body.session.audio.output.voice, "marin");
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousJarvisKey === undefined) delete process.env.JARVIS_OPENAI_API_KEY;
    else process.env.JARVIS_OPENAI_API_KEY = previousJarvisKey;
  }
});

test("createGPTLiveCall fails closed when OpenAI returns no SDP", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "test-key";
  globalThis.fetch = (async () => new Response(JSON.stringify({ session: { id: "missing-answer" } }), { status: 200 })) as typeof fetch;
  try {
    await assert.rejects(() => createGPTLiveCall("offer-sdp"), /não trouxe o SDP/);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});

test("createGPTLiveCall never forwards the Hub key in a provider error", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = "test-key";
  globalThis.fetch = (async () => new Response("provider echoed test-key", { status: 401 })) as typeof fetch;
  try {
    await assert.rejects(() => createGPTLiveCall("offer-sdp"), (error: unknown) => {
      assert.equal(String((error as Error).message).includes("test-key"), false);
      assert.match(String((error as Error).message), /\[redacted\]/);
      return true;
    });
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});
