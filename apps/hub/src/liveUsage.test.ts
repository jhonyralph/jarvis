import test from "node:test";
import assert from "node:assert/strict";
import { gptLiveLedgerUsage, gptLiveUsageSnapshot } from "./liveUsage.js";
import type { LiveSessionRecord } from "./liveSession.js";

function record(): LiveSessionRecord {
  return {
    schemaVersion: 1,
    liveSessionId: "live_test",
    ownerId: "owner",
    deviceId: "browser:test",
    platform: "browser",
    sessionId: "session-test",
    runnerId: "local",
    state: "active",
    openedAt: 1_000,
    lastSeenAt: 1_000,
    ticketExpiresAt: 60_000,
    ticketUsed: true,
    resumeToken: "resume-token",
    audioFocus: true,
    connectionId: "browser-test",
    lastActivityAt: 1_000,
  };
}

test("GPT-Live usage reports a duration range and no account credit", () => {
  const usage = gptLiveUsageSnapshot(record(), 61_000);
  assert.equal(usage.durationMs, 60_000);
  assert.equal(usage.standbyEstimateUsd, 0.02);
  assert.equal(usage.activeEstimateUsd, 0.05);
  assert.equal(usage.estimateKind, "duration_range");
  assert.equal(usage.creditStatus, "unavailable");
});

test("GPT-Live ledger usage is explicitly an estimate", () => {
  const usage = gptLiveLedgerUsage(gptLiveUsageSnapshot(record(), 61_000));
  assert.equal(usage.costUsd, 0.02);
  assert.equal(usage.costKind, "estimated_api_equivalent");
  assert.match(usage.source, /account credit unavailable/);
});

test("GPT-Live usage never becomes negative when the clock moves backwards", () => {
  const usage = gptLiveUsageSnapshot(record(), 500);
  assert.equal(usage.durationMs, 0);
  assert.equal(usage.standbyEstimateUsd, 0);
  assert.equal(usage.activeEstimateUsd, 0);
});
