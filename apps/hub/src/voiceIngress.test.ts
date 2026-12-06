import test from "node:test";
import assert from "node:assert/strict";
import {
  VoiceIngressRegistry,
  VOICE_TARGET_POLICY,
  realtimeFailureCode,
  resolveVoiceTarget,
} from "./voiceIngress.js";

function setup() {
  let now = 1_000;
  const events: unknown[] = [];
  const registry = new VoiceIngressRegistry({ now: () => now, onEvent: (event) => events.push(event) });
  return { registry, events, tick: (ms: number) => { now += ms; }, now: () => now };
}

test("um único listener recebe lease e o segundo é recusado", () => {
  const { registry } = setup();
  assert.deepEqual(registry.acquireListener("socket-a"), { ok: true, listenerId: "socket-a", alreadyOwned: false });
  assert.deepEqual(registry.acquireListener("socket-b"), {
    ok: false,
    errorCode: "listener_duplicate",
    message: "já existe um listener de voz ativo",
  });
  assert.deepEqual(registry.acquireListener("socket-a"), { ok: true, listenerId: "socket-a", alreadyOwned: true });
  assert.equal(registry.releaseListener("socket-b"), false);
  assert.equal(registry.releaseListener("socket-a"), true);
  assert.equal(registry.activeListener(), undefined);
});

test("flowId repetido devolve o fluxo conhecido sem criar outro", () => {
  const { registry, events } = setup();
  const first = registry.start({ flowId: "wf-1", sessionId: "voice", runnerId: "runner-a" });
  const second = registry.start({ flowId: "wf-1", sessionId: "voice", runnerId: "runner-a" });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (first.ok && second.ok) {
    assert.equal(first.changed, true);
    assert.equal(second.duplicate, true);
    assert.deepEqual(second.value, first.value);
  }
  assert.equal(events.length, 1, "a repetição não emite um novo início de fluxo");
});

test("transições seguem a ordem e o fallback preserva o Runner", () => {
  const { registry, events, tick, now } = setup();
  const started = registry.start({ flowId: "wf-2", sessionId: "voice", runnerId: "runner-a" });
  assert.equal(started.ok, true);
  assert.equal(registry.transition("wf-2", { stage: "capture", now: now() + 10 }).ok, true);
  tick(20);
  const fallback = registry.transition("wf-2", {
    stage: "local_fallback",
    mode: "local",
    errorCode: "realtime_network",
    reason: "endpoint indisponível",
    now: now(),
  });
  assert.equal(fallback.ok, true);
  if (fallback.ok) assert.equal(fallback.value.runnerId, "runner-a");
  const invalid = registry.transition("wf-2", { stage: "wake_verify", now: now() });
  assert.deepEqual(invalid, { ok: false, errorCode: "dispatch_rejected", message: "transição inválida: local_fallback → wake_verify" });
  assert.equal(events.some((event) => (event as { errorCode?: string }).errorCode === "realtime_network"), true);
});

test("destino sem seleção ou offline falha fechado", () => {
  assert.equal(resolveVoiceTarget({ sessionId: "voice", online: true }).ok, false);
  assert.deepEqual(resolveVoiceTarget({ selectedRunnerId: "runner-a", sessionId: "voice", online: false }), {
    ok: false,
    errorCode: "runner_offline",
    message: "o Runner selecionado está offline",
  });
});

test("despacho é aceito uma vez e a repetição devolve o estado conhecido", () => {
  const { registry, now } = setup();
  registry.start({ flowId: "wf-3", sessionId: "voice", runnerId: "runner-a" });
  assert.equal(registry.transition("wf-3", { stage: "capture", now: now() }).ok, true);
  const target = { policy: VOICE_TARGET_POLICY, runnerId: "runner-a", sessionId: "voice" } as const;
  const first = registry.acceptDispatch("wf-3", target, now());
  const second = registry.acceptDispatch("wf-3", target, now());
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (first.ok && second.ok) {
    assert.equal(first.changed, true);
    assert.equal(second.duplicate, true);
    assert.equal(second.value.stage, "dispatch");
  }
});

test("um despacho chega a TTS e termina; erro posterior não reabre o fluxo", () => {
  const { registry, now } = setup();
  registry.start({ flowId: "wf-tts", sessionId: "voice", runnerId: "runner-a" });
  registry.transition("wf-tts", { stage: "capture", now: now() });
  const target = { policy: VOICE_TARGET_POLICY, runnerId: "runner-a", sessionId: "voice" } as const;
  assert.equal(registry.acceptDispatch("wf-tts", target, now()).ok, true);
  assert.equal(registry.transition("wf-tts", { stage: "tts", runnerId: "runner-a", now: now() }).ok, true);
  assert.equal(registry.transition("wf-tts", { stage: "done", runnerId: "runner-a", now: now() }).ok, true);
  assert.deepEqual(registry.transition("wf-tts", { stage: "error", errorCode: "tts_unavailable", now: now() }), {
    ok: false,
    errorCode: "dispatch_rejected",
    message: "transição inválida: done → error",
  });
  assert.equal(registry.get("wf-tts")?.stage, "done");
});

test("classificação não revela a chave e separa configuração, rede e protocolo", () => {
  assert.equal(realtimeFailureCode(false), "realtime_not_configured");
  assert.equal(realtimeFailureCode(true, new Error("falha de conexão")), "realtime_network");
  assert.equal(realtimeFailureCode(true, new Error("evento JSON inválido do protocolo")), "realtime_protocol");
});
