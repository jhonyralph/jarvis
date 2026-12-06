import test from "node:test";
import assert from "node:assert/strict";
import {
  MemoryVoiceOwnershipStore,
  VoiceOwnershipController,
} from "./voiceOwnership.js";

function device(deviceId: string, label = deviceId) {
  return {
    deviceId,
    label,
    kind: "desktop" as const,
    runnerId: deviceId,
    capabilities: { wake: true, capture: true, foregroundOnly: false, realtimeClient: false },
  };
}

function setup() {
  let now = 1_000;
  const store = new MemoryVoiceOwnershipStore();
  const controller = new VoiceOwnershipController({
    store,
    now: () => now,
    makeLeaseId: () => "lease-test",
    leaseTtlMs: 100,
  });
  return { controller, store, tick: (ms: number) => { now += ms; }, now: () => now };
}

test("register and authorize keep listener identity separate from runner identity", () => {
  const { controller } = setup();
  const registered = controller.registerDevice(device("desktop-a", "Sala"));
  assert.equal(registered.ok, true);
  assert.equal(controller.authorize("desktop-a").ok, true);
  assert.equal(controller.snapshot().authorizedDeviceIds[0], "desktop-a");
  assert.equal(controller.devicesSnapshot()[0]?.runnerId, "desktop-a");
});

test("only an authorized capable device can receive a lease", () => {
  const { controller } = setup();
  controller.registerDevice(device("desktop-a"));
  assert.deepEqual(controller.requestUse("desktop-a"), {
    ok: false,
    errorCode: "voice_device_not_authorized",
    message: "dispositivo não autorizado",
  });
  controller.authorize("desktop-a");
  const request = controller.requestUse("desktop-a");
  assert.equal(request.ok, true);
  const activated = controller.activate("desktop-a");
  assert.equal(activated.ok, true);
  if (activated.ok) assert.equal(controller.isCurrent(activated.value.leaseId, activated.value.epoch), true);
});

test("handoff drains the old lease before the new one can activate", () => {
  const { controller } = setup();
  for (const id of ["desktop-a", "desktop-b"]) {
    controller.registerDevice(device(id));
    controller.authorize(id);
  }
  controller.requestUse("desktop-a");
  const first = controller.activate("desktop-a");
  assert.equal(first.ok, true);
  const handoff = controller.requestUse("desktop-b");
  assert.equal(handoff.ok, true);
  if (first.ok && handoff.ok) {
    assert.equal(handoff.value.action, "drain");
    assert.equal(controller.activate("desktop-b").ok, false);
    assert.equal(controller.acknowledgeStop(first.value.leaseId, first.value.epoch).ok, true);
    const second = controller.activate("desktop-b");
    assert.equal(second.ok, true);
    assert.equal(controller.isCurrent(first.value.leaseId, first.value.epoch), false);
  }
});

test("old events are fenced after lease expiry and failover only uses authorized candidates", () => {
  const { controller, tick } = setup();
  controller.registerDevice(device("desktop-a"));
  controller.registerDevice(device("desktop-b"));
  controller.authorize("desktop-a");
  controller.requestUse("desktop-a");
  const first = controller.activate("desktop-a");
  assert.equal(first.ok, true);
  controller.setFailover(true, []);
  assert.deepEqual(controller.nextFailoverCandidate(), {
    ok: false,
    errorCode: "voice_no_failover_candidate",
    message: "nenhum candidato de failover está disponível",
  });
  controller.authorize("desktop-b");
  controller.setFailover(true, ["desktop-b"]);
  tick(2_001);
  assert.equal(controller.expire().ok, true);
  if (first.ok) assert.equal(controller.isCurrent(first.value.leaseId, first.value.epoch), false);
  assert.deepEqual(controller.nextFailoverCandidate(), { ok: true, value: "desktop-b", changed: false });
});

test("Hub boot invalidates a persisted lease but preserves desired device and epoch monotonicity", () => {
  const { controller, store } = setup();
  controller.registerDevice(device("desktop-a"));
  controller.authorize("desktop-a");
  controller.requestUse("desktop-a");
  const first = controller.activate("desktop-a");
  assert.equal(first.ok, true);
  const oldEpoch = controller.snapshot().epoch;
  const restarted = new VoiceOwnershipController({ store, now: () => 2_000, makeLeaseId: () => "lease-restarted" });
  const boot = restarted.reinitializeOnBoot(2_000);
  assert.equal(boot.ok, true);
  assert.equal(restarted.snapshot().activeLease, undefined);
  assert.equal(restarted.snapshot().desiredDeviceId, "desktop-a");
  assert.equal(restarted.snapshot().epoch > oldEpoch, true);
});

test("requesting disable drains the active listener and cannot create a second active state", () => {
  const { controller } = setup();
  controller.registerDevice(device("desktop-a"));
  controller.authorize("desktop-a");
  controller.requestUse("desktop-a");
  const lease = controller.activate("desktop-a");
  assert.equal(lease.ok, true);
  const stop = controller.requestDisable();
  assert.equal(stop.ok, true);
  if (lease.ok && stop.ok) {
    assert.equal(controller.snapshot().activeLease?.state, "draining");
    assert.equal(controller.acknowledgeStop(lease.value.leaseId, lease.value.epoch).ok, true);
    assert.equal(controller.snapshot().activeLease, undefined);
    assert.equal(controller.snapshot().desiredDeviceId, "desktop-a");
  }
});

test("revoking an active listener removes authorization only after stop acknowledgement", () => {
  const { controller } = setup();
  controller.registerDevice(device("desktop-a"));
  controller.authorize("desktop-a");
  controller.requestUse("desktop-a");
  const lease = controller.activate("desktop-a");
  assert.equal(lease.ok, true);
  const revoke = controller.revoke("desktop-a");
  assert.equal(revoke.ok, true);
  assert.deepEqual(controller.snapshot().authorizedDeviceIds, ["desktop-a"]);
  if (lease.ok) assert.equal(controller.acknowledgeStop(lease.value.leaseId, lease.value.epoch).ok, true);
  assert.deepEqual(controller.snapshot().authorizedDeviceIds, []);
  assert.equal(controller.snapshot().pendingRevocationDeviceIds, undefined);
});

test("persistence failure is explicit and does not advance ownership", () => {
  const store = {
    load: () => undefined,
    save: () => { throw new Error("disk unavailable"); },
  };
  const controller = new VoiceOwnershipController({ store, now: () => 1_000 });
  controller.registerDevice(device("desktop-a"));
  const result = controller.authorize("desktop-a");
  assert.deepEqual(result, {
    ok: false,
    errorCode: "voice_persistence_failed",
    message: "não foi possível persistir o estado de escuta",
  });
  assert.deepEqual(controller.snapshot().authorizedDeviceIds, []);
});

test("boot persistence failure fails closed instead of retaining a stale lease in memory", () => {
  const store = {
    load: () => ({
      schemaVersion: 1 as const,
      epoch: 7,
      activeLease: { leaseId: "old-lease", deviceId: "desktop-a", epoch: 7, state: "active" as const, issuedAt: 900, expiresAt: 10_000, lastRenewedAt: 900 },
      authorizedDeviceIds: ["desktop-a"],
      failoverEnabled: true,
      failoverOrder: ["desktop-a"],
      updatedAt: 900,
    }),
    save: () => { throw new Error("disk unavailable"); },
  };
  const controller = new VoiceOwnershipController({ store, now: () => 2_000 });
  const result = controller.reinitializeOnBoot(2_000);
  assert.equal(result.ok, false);
  assert.equal(controller.snapshot().activeLease, undefined);
  assert.equal(controller.snapshot().authorizedDeviceIds.length, 0);
  assert.equal(controller.snapshot().epoch >= 8, true);
});
