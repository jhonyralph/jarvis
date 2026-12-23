import test from "node:test";
import assert from "node:assert/strict";
import { createGPTLiveCall, nativeLiveSupportsToolCalls } from "./liveApi.js";

test("createGPTLiveCall sends the WebRTC offer and client delegation through the Hub", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousJarvisKey = process.env.JARVIS_OPENAI_API_KEY;
  const previousTyped = process.env.JARVIS_LIVE_TYPED_TOOLS;
  const previousResponsesModel = process.env.JARVIS_LIVE_RESPONSES_MODEL;
  const previousFetch = globalThis.fetch;
  let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
  process.env.OPENAI_API_KEY = "test-key";
  delete process.env.JARVIS_OPENAI_API_KEY;
  delete process.env.JARVIS_LIVE_TYPED_TOOLS;
  delete process.env.JARVIS_LIVE_RESPONSES_MODEL;
  globalThis.fetch = (async (input, init) => {
    request = { input, init };
    return new Response(JSON.stringify({
      session: { id: "live_provider" },
      transport: { type: "webrtc", sdp: "answer-sdp" },
    }), { status: 201, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await createGPTLiveCall("offer-sdp", { policy: { sessionId: "session-1", allowedToolIds: ["jarvis_project_status"] } });
    assert.equal(result.sdp, "answer-sdp");
    assert.equal(result.sessionId, "live_provider");
    assert.equal(request?.input.toString(), "https://api.openai.com/v1/live/sessions");
    assert.equal(request?.init?.method, "POST");
    assert.equal((request?.init?.headers as Record<string, string>).authorization, "Bearer test-key");
    const body = JSON.parse(String(request?.init?.body));
    assert.equal(body.transport.sdp, "offer-sdp");
    assert.equal(body.session.model, "gpt-live-1.1");
    assert.equal(body.session.delegation.type, "client");
    assert.match(body.session.instructions, /orquestrador do sistema/);
    assert.match(body.session.instructions, /jarvis_project_status/);
    assert.match(body.session.instructions, /dispatchMode=direct/);
    assert.match(body.session.instructions, /session-1/);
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
    if (previousTyped === undefined) delete process.env.JARVIS_LIVE_TYPED_TOOLS;
    else process.env.JARVIS_LIVE_TYPED_TOOLS = previousTyped;
    if (previousResponsesModel === undefined) delete process.env.JARVIS_LIVE_RESPONSES_MODEL;
    else process.env.JARVIS_LIVE_RESPONSES_MODEL = previousResponsesModel;
  }
});

test("createGPTLiveCall publishes the Hub registry as Responses function tools when enabled", async () => {
  const previousKey = process.env.OPENAI_API_KEY;
  const previousTyped = process.env.JARVIS_LIVE_TYPED_TOOLS;
  const previousResponsesModel = process.env.JARVIS_LIVE_RESPONSES_MODEL;
  const previousFetch = globalThis.fetch;
  let request: { init?: RequestInit } | undefined;
  process.env.OPENAI_API_KEY = "test-key";
  process.env.JARVIS_LIVE_TYPED_TOOLS = "1";
  process.env.JARVIS_LIVE_RESPONSES_MODEL = "gpt-5.6-luna";
  globalThis.fetch = (async (_input, init) => {
    request = { init };
    return new Response(JSON.stringify({ transport: { sdp: "answer-sdp" } }), { status: 201 });
  }) as typeof fetch;
  try {
    await createGPTLiveCall("offer-sdp", { policy: { sessionId: "session-1", allowedToolIds: ["jarvis_project_status", "jarvis_research"] } });
    const body = JSON.parse(String(request?.init?.body));
    assert.equal(body.session.delegation.type, "responses");
    assert.equal(body.session.delegation.responses.model, "gpt-5.6-luna");
    assert.equal(body.session.delegation.responses.tool_choice, "auto");
    assert.equal(body.session.delegation.responses.parallel_tool_calls, false);
    assert.deepEqual(body.session.delegation.responses.tools.map((tool: { name: string }) => tool.name), ["jarvis_project_status", "jarvis_research"]);
    assert.equal(body.session.delegation.responses.tools[0].type, "function");
    // Regressão 2026-12-20: com strict:true a OpenAI recusava os esquemas (campos opcionais) e o Live caía.
    assert.ok(body.session.delegation.responses.tools.every((tool: { strict: boolean }) => tool.strict === false));
    assert.deepEqual(body.session.client.data_channel.allowed_client_events, [
      "session.thinking.append",
      "session.commentary.append",
      "session.close",
      "response.item.create",
      "response.create",
    ]);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    if (previousTyped === undefined) delete process.env.JARVIS_LIVE_TYPED_TOOLS;
    else process.env.JARVIS_LIVE_TYPED_TOOLS = previousTyped;
    if (previousResponsesModel === undefined) delete process.env.JARVIS_LIVE_RESPONSES_MODEL;
    else process.env.JARVIS_LIVE_RESPONSES_MODEL = previousResponsesModel;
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

function withLiveEnv(env: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const names = ["OPENAI_API_KEY", "JARVIS_LIVE_TYPED_TOOLS", "JARVIS_LIVE_RESPONSES_MODEL"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const previousFetch = globalThis.fetch;
  for (const name of names) { if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name]; }
  return run().finally(() => {
    globalThis.fetch = previousFetch;
    for (const name of names) { if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name]; }
  });
}

test("createGPTLiveCall: a OpenAI recusando as ferramentas tipadas reabre no modo de texto em vez de derrubar o Live", () => withLiveEnv(
  { OPENAI_API_KEY: "test-key", JARVIS_LIVE_TYPED_TOOLS: "1", JARVIS_LIVE_RESPONSES_MODEL: "gpt-5.6-luna" },
  async () => {
    const delegations: string[] = [];
    globalThis.fetch = (async (_input, init) => {
      const type = JSON.parse(String(init?.body)).session.delegation.type;
      delegations.push(type);
      return type === "responses"
        ? new Response(JSON.stringify({ error: { message: "delegation.responses not supported" } }), { status: 400 })
        : new Response(JSON.stringify({ transport: { sdp: "answer-sdp" } }), { status: 201 });
    }) as typeof fetch;
    const answer = await createGPTLiveCall("offer-sdp");
    assert.deepEqual(delegations, ["responses", "client"], "tentou o tipado e caiu para o de texto");
    assert.equal(answer.sdp, "answer-sdp");
    assert.equal(answer.mode, "textual_fallback");
    assert.match(answer.fallbackReason || "", /HTTP 400/);
  },
));

test("createGPTLiveCall: erro de autenticação não é mascarado pela segunda tentativa", () => withLiveEnv(
  { OPENAI_API_KEY: "test-key", JARVIS_LIVE_TYPED_TOOLS: "1", JARVIS_LIVE_RESPONSES_MODEL: "gpt-5.6-luna" },
  async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("bad key", { status: 401 }); }) as typeof fetch;
    await assert.rejects(() => createGPTLiveCall("offer-sdp"), /HTTP 401/);
    assert.equal(calls, 1);
  },
));

test("createGPTLiveCall: tipado sem modelo de backend abre no modo de texto (antes lançava erro e o Live não abria)", () => withLiveEnv(
  { OPENAI_API_KEY: "test-key", JARVIS_LIVE_TYPED_TOOLS: "1", JARVIS_LIVE_RESPONSES_MODEL: undefined },
  async () => {
    let delegation = "";
    globalThis.fetch = (async (_input, init) => { delegation = JSON.parse(String(init?.body)).session.delegation.type; return new Response(JSON.stringify({ transport: { sdp: "a" } }), { status: 201 }); }) as typeof fetch;
    const answer = await createGPTLiveCall("offer-sdp");
    assert.equal(delegation, "client");
    assert.equal(answer.mode, "textual_fallback");
    assert.match(answer.fallbackReason || "", /RESPONSES_MODEL/);
  },
));

test("nativeLiveSupportsToolCalls: só apps a partir da 0.72.0; versão ausente ou estranha conta como app antigo", () => {
  for (const version of ["0.72.0", "0.72.1", "0.100.0", "1.0.0", " 0.72.0 ", "0.72.0-sideload"]) assert.equal(nativeLiveSupportsToolCalls(version), true, version);
  for (const version of ["0.71.0", "0.9.99", "0.71.999", "", "unknown", "0.72", "v0.72.0", undefined, null, 72, {}]) assert.equal(nativeLiveSupportsToolCalls(version), false, String(version));
});
