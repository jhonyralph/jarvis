import test from "node:test";
import assert from "node:assert/strict";
import { LiveSessionController, type LiveOpenInput } from "./liveSession.js";

function fixture(overrides: Partial<LiveOpenInput> = {}): LiveOpenInput {
  return {
    requestId: "req_123456",
    ownerId: "owner",
    deviceId: "android:phone",
    platform: "android",
    sessionId: "session-1",
    runnerId: "runner-1",
    ...overrides,
  };
}

function open(controller: LiveSessionController, input = fixture()) {
  const result = controller.open(input);
  assert.equal(result.ok, true);
  return result.value;
}

test("LiveSessionController issues a one-shot owner-bound ticket", () => {
  const controller = new LiveSessionController({ idFactory: () => "live_fixed", ticketFactory: () => "ticket_fixed_123456" });
  const created = open(controller);
  assert.equal(created.liveSessionId, "live_fixed");
  assert.equal(controller.authenticate(created.ticket, "native-connection").ok, true);
  const reused = controller.authenticate(created.ticket, "other-connection");
  assert.equal(reused.ok, false);
  if (!reused.ok) assert.equal(reused.errorCode, "live_ticket_used");
});

test("opening twice for an owner is idempotent only for the same request", () => {
  const controller = new LiveSessionController({ idFactory: () => "live_one", ticketFactory: () => "ticket_one_123456" });
  const first = open(controller);
  const retry = controller.open(fixture());
  assert.equal(retry.ok, true);
  assert.equal(retry.changed, false);
  assert.equal(retry.value.ticket, first.ticket);
  const different = controller.open(fixture({ requestId: "req_654321" }));
  assert.equal(different.ok, false);
  if (!different.ok) assert.equal(different.errorCode, "live_already_active");
});

test("only one Live session may hold the global audio focus", () => {
  const controller = new LiveSessionController();
  const first = open(controller);
  assert.equal(controller.authenticate(first.ticket, "native").ok, true);
  assert.equal(controller.markActive(first.liveSessionId, "native").ok, true);
  const second = controller.open(fixture({ requestId: "req_654321", ownerId: "another-owner", deviceId: "ios:phone", platform: "ios" }));
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.errorCode, "live_already_active");
});

test("browser Live can bind its authenticated connection and report activity", () => {
  let now = 1000;
  const controller = new LiveSessionController({ now: () => now });
  const created = open(controller, fixture({ platform: "browser", connectionId: "browser-1" }));
  const stolen = controller.authenticate(created.ticket, "unexpected-native");
  assert.equal(stolen.ok, false);
  if (!stolen.ok) assert.equal(stolen.errorCode, "live_ticket_used");
  assert.equal(controller.markActive(created.liveSessionId, "browser-1").ok, true);
  now += 5000;
  const active = controller.activity(created.liveSessionId, "browser-1");
  assert.equal(active.ok, true);
  assert.equal(active.value.lastActivityAt, now);
});

test("graceful shutdown is visible and can be finalized idempotently", () => {
  const controller = new LiveSessionController();
  const created = open(controller);
  assert.equal(controller.authenticate(created.ticket, "native").ok, true);
  assert.equal(controller.markActive(created.liveSessionId, "native").ok, true);
  const stopping = controller.beginShutdown(created.liveSessionId, "native");
  assert.equal(stopping.ok, true);
  assert.equal(stopping.value.state, "stopping");
  const stopped = controller.control(created.liveSessionId, "stop", "native");
  assert.equal(stopped.ok, true);
  assert.equal(stopped.value.state, "stopped");
  const repeated = controller.control(created.liveSessionId, "stop", "native");
  assert.equal(repeated.ok, true);
  if (repeated.ok) assert.equal(repeated.changed, false);
});

test("lifecycle commands are idempotent and control audio focus", () => {
  const controller = new LiveSessionController();
  const created = open(controller);
  assert.equal(controller.authenticate(created.ticket, "native").ok, true);
  assert.equal(controller.markActive(created.liveSessionId, "native").ok, true);
  const paused = controller.control(created.liveSessionId, "pause", "native");
  assert.equal(paused.ok, true);
  assert.equal(paused.value.state, "paused");
  assert.equal(paused.value.audioFocus, false);
  const repeatedPause = controller.control(created.liveSessionId, "pause", "native");
  assert.equal(repeatedPause.ok, true);
  assert.equal(repeatedPause.changed, false);
  const resumed = controller.control(created.liveSessionId, "resume", "native");
  assert.equal(resumed.ok, true);
  assert.equal(resumed.value.state, "active");
  const stopped = controller.control(created.liveSessionId, "stop", "native");
  assert.equal(stopped.ok, true);
  assert.equal(stopped.value.state, "stopped");
  const repeatedStop = controller.control(created.liveSessionId, "stop", "native");
  assert.equal(repeatedStop.ok, true);
  assert.equal(repeatedStop.changed, false);
});

test("tool results are deduplicated by Live session and requestId", () => {
  const controller = new LiveSessionController();
  const created = open(controller);
  assert.equal(controller.authenticate(created.ticket, "native").ok, true);
  assert.equal(controller.markActive(created.liveSessionId, "native").ok, true);
  const call = { liveSessionId: created.liveSessionId, requestId: "tool_123456", callId: "call-1", delegationId: "delegation-1", text: "faça algo seguro" };
  const accepted = controller.beginToolCall(call, "native");
  assert.equal(accepted.ok, true);
  assert.equal(accepted.value.duplicate, false);
  const completed = controller.completeToolCall({ ...call, error: false });
  assert.equal(completed.ok, true);
  const duplicate = controller.beginToolCall(call, "native");
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.value.duplicate, true);
  assert.equal(duplicate.value.result?.callId, "call-1");
  assert.equal(duplicate.value.result?.delegationId, "delegation-1");
});

test("resume token replaces a lost native connection without reopening the session", () => {
  const controller = new LiveSessionController();
  const created = open(controller);
  assert.equal(controller.authenticate(created.ticket, "native-1").ok, true);
  assert.equal(controller.markActive(created.liveSessionId, "native-1").ok, true);
  const reconnecting = controller.markReconnecting(created.liveSessionId, "native-1");
  assert.equal(reconnecting.ok, true);
  assert.equal(reconnecting.value.audioFocus, false);
  const wrong = controller.resume(created.liveSessionId, "wrong_resume_token_123456", "native-2");
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.equal(wrong.errorCode, "live_resume_invalid");
  const resumed = controller.resume(created.liveSessionId, created.resumeToken, "native-2");
  assert.equal(resumed.ok, true);
  assert.equal(resumed.value.state, "reconnecting");
  assert.equal(controller.markActive(created.liveSessionId, "native-1").ok, false);
  assert.equal(controller.markActive(created.liveSessionId, "native-2").ok, true);
});

test("an expired starting ticket fails closed and Hub restart closes sessions", () => {
  let now = 10_000;
  const controller = new LiveSessionController({ now: () => now, ticketTtlMs: 5_000 });
  const created = open(controller);
  now += 6_000;
  const expired = controller.authenticate(created.ticket, "native");
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.errorCode, "live_ticket_expired");
  controller.closeAll();
  assert.equal(controller.forOwner("owner"), undefined);
});
