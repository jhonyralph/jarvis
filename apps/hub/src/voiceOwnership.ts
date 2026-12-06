import { randomUUID } from "node:crypto";
import {
  VOICE_OWNERSHIP_SCHEMA_VERSION,
  type VoiceDeviceCapabilities,
  type VoiceDeviceKind,
  type VoiceDeviceLifecycle,
  type VoiceDeviceRecord,
  type VoiceLeaseRecord,
  type VoiceOwnershipErrorCode,
  type VoiceOwnershipState,
} from "@jarvis/protocol";

export const DEFAULT_VOICE_LEASE_TTL_MS = 10_000;

const MAX_ID_LENGTH = 160;
const MAX_LABEL_LENGTH = 120;

export interface VoiceDeviceRegistration {
  deviceId: string;
  label: string;
  kind: VoiceDeviceKind;
  runnerId?: string;
  capabilities: VoiceDeviceCapabilities;
}

export interface VoiceOwnershipStore {
  load(): VoiceOwnershipState | undefined;
  save(state: VoiceOwnershipState): void;
}

export class MemoryVoiceOwnershipStore implements VoiceOwnershipStore {
  private state?: VoiceOwnershipState;

  constructor(initial?: VoiceOwnershipState) {
    this.state = initial ? cloneState(initial) : undefined;
  }

  load(): VoiceOwnershipState | undefined {
    return this.state ? cloneState(this.state) : undefined;
  }

  save(state: VoiceOwnershipState): void {
    this.state = cloneState(state);
  }
}

export type VoiceOwnershipResult<T> =
  | { ok: true; value: T; changed: boolean }
  | { ok: false; errorCode: VoiceOwnershipErrorCode; message: string };

export type VoiceTransferAction = "already_active" | "start" | "drain" | "already_disabled";

export interface VoiceTransferPlan {
  action: VoiceTransferAction;
  targetDeviceId?: string;
  previousLease?: VoiceLeaseRecord;
  state: VoiceOwnershipState;
}

export interface VoiceOwnershipOptions {
  store?: VoiceOwnershipStore;
  now?: () => number;
  makeLeaseId?: () => string;
  leaseTtlMs?: number;
}

function cloneState(state: VoiceOwnershipState): VoiceOwnershipState {
  return {
    ...state,
    activeLease: state.activeLease ? { ...state.activeLease } : undefined,
    pendingRevocationDeviceIds: state.pendingRevocationDeviceIds ? [...state.pendingRevocationDeviceIds] : undefined,
    authorizedDeviceIds: [...state.authorizedDeviceIds],
    failoverOrder: [...state.failoverOrder],
  };
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ID_LENGTH && !/[\u0000\r\n]/.test(value);
}

function cleanLabel(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_LABEL_LENGTH) : "";
}

function defaultState(now: number): VoiceOwnershipState {
  return {
    schemaVersion: VOICE_OWNERSHIP_SCHEMA_VERSION,
    epoch: 0,
    authorizedDeviceIds: [],
    failoverEnabled: false,
    failoverOrder: [],
    updatedAt: now,
  };
}

function normalizeState(value: VoiceOwnershipState | undefined, now: number): VoiceOwnershipState {
  if (!value || value.schemaVersion !== VOICE_OWNERSHIP_SCHEMA_VERSION) return defaultState(now);
  const authorizedDeviceIds = Array.isArray(value.authorizedDeviceIds)
    ? [...new Set(value.authorizedDeviceIds.filter(validId))]
    : [];
  const failoverOrder = Array.isArray(value.failoverOrder)
    ? [...new Set(value.failoverOrder.filter((id) => validId(id) && authorizedDeviceIds.includes(id)))]
    : [];
  const pendingRevocationDeviceIds = Array.isArray(value.pendingRevocationDeviceIds)
    ? [...new Set(value.pendingRevocationDeviceIds.filter((id) => validId(id) && authorizedDeviceIds.includes(id)))]
    : [];
  const activeLease = value.activeLease && validId(value.activeLease.leaseId) && validId(value.activeLease.deviceId)
    && Number.isSafeInteger(value.activeLease.epoch) && value.activeLease.epoch >= 0
    && Number.isFinite(value.activeLease.issuedAt) && Number.isFinite(value.activeLease.expiresAt)
    && Number.isFinite(value.activeLease.lastRenewedAt)
    && value.activeLease.state !== "expired" && value.activeLease.state !== "revoked"
    && authorizedDeviceIds.includes(value.activeLease.deviceId)
    ? { ...value.activeLease }
    : undefined;
  return {
    schemaVersion: VOICE_OWNERSHIP_SCHEMA_VERSION,
    epoch: Number.isSafeInteger(value.epoch) && value.epoch >= 0 ? value.epoch : 0,
    ...(validId(value.desiredDeviceId) ? { desiredDeviceId: value.desiredDeviceId } : {}),
    ...(activeLease ? { activeLease } : {}),
    ...(pendingRevocationDeviceIds.length ? { pendingRevocationDeviceIds } : {}),
    authorizedDeviceIds,
    failoverEnabled: value.failoverEnabled === true,
    failoverOrder,
    updatedAt: Number.isFinite(value.updatedAt) ? value.updatedAt : now,
  };
}

function failure(errorCode: VoiceOwnershipErrorCode, message: string): VoiceOwnershipResult<never> {
  return { ok: false, errorCode, message };
}

/**
 * Pure ownership state machine. It knows no WebSocket and never starts a microphone. The Hub
 * adapter is responsible for sending the returned handoff plan to a device.
 */
export class VoiceOwnershipController {
  private readonly store: VoiceOwnershipStore;
  private readonly now: () => number;
  private readonly makeLeaseId: () => string;
  private readonly leaseTtlMs: number;
  private state: VoiceOwnershipState;
  private readonly devices = new Map<string, VoiceDeviceRecord>();

  constructor(options: VoiceOwnershipOptions = {}) {
    this.now = options.now || Date.now;
    this.store = options.store || new MemoryVoiceOwnershipStore();
    this.makeLeaseId = options.makeLeaseId || (() => `vl_${randomUUID().replace(/-/g, "").slice(0, 28)}`);
    this.leaseTtlMs = Math.max(2_000, Math.floor(options.leaseTtlMs || DEFAULT_VOICE_LEASE_TTL_MS));
    let persisted: VoiceOwnershipState | undefined;
    try {
      persisted = this.store.load();
    } catch {
      // A corrupt/unavailable state must fail closed: no old lease is trusted.
      persisted = undefined;
    }
    this.state = normalizeState(persisted, this.now());
  }

  snapshot(): VoiceOwnershipState {
    return cloneState(this.state);
  }

  devicesSnapshot(): VoiceDeviceRecord[] {
    return [...this.devices.values()].map((device) => ({ ...device, capabilities: { ...device.capabilities } }));
  }

  markOffline(deviceId: string): void {
    if (!this.devices.has(deviceId)) return;
    this.updateDevice(deviceId, { lifecycle: "offline" });
  }

  /** Invalidates all leases on Hub boot. The desired device remains available for re-election. */
  reinitializeOnBoot(now = this.now()): VoiceOwnershipResult<VoiceOwnershipState> {
    const next = cloneState(this.state);
    next.epoch += 1;
    delete next.activeLease;
    if (next.pendingRevocationDeviceIds?.length) {
      const revoked = new Set(next.pendingRevocationDeviceIds);
      next.authorizedDeviceIds = next.authorizedDeviceIds.filter((id) => !revoked.has(id));
      next.failoverOrder = next.failoverOrder.filter((id) => !revoked.has(id));
      if (next.desiredDeviceId && revoked.has(next.desiredDeviceId)) delete next.desiredDeviceId;
      delete next.pendingRevocationDeviceIds;
    }
    next.updatedAt = now;
    const committed = this.commit(next);
    if (committed.ok) return committed;
    // A boot-time persistence failure must not leave the pre-restart lease trusted in memory.
    // Fail closed: the next command/re-registration can recover, but no stale listener may capture.
    const safe = defaultState(now);
    safe.epoch = Math.max(next.epoch, this.state.epoch + 1);
    safe.updatedAt = now;
    this.state = safe;
    return committed;
  }

  registerDevice(input: VoiceDeviceRegistration, now = this.now()): VoiceOwnershipResult<VoiceDeviceRecord> {
    if (!validId(input.deviceId) || !cleanLabel(input.label)) return failure("voice_invalid_command", "dispositivo inválido");
    const previous = this.devices.get(input.deviceId);
    const active = this.state.activeLease?.deviceId === input.deviceId && this.state.activeLease.state === "active";
    const record: VoiceDeviceRecord = {
      deviceId: input.deviceId,
      label: cleanLabel(input.label),
      kind: input.kind,
      ...(validId(input.runnerId) ? { runnerId: input.runnerId } : {}),
      authorized: this.state.authorizedDeviceIds.includes(input.deviceId),
      lifecycle: active ? "active" : "available",
      capabilities: { ...input.capabilities },
      ...(previous?.lastErrorCode ? { lastErrorCode: previous.lastErrorCode } : {}),
      lastSeenAt: now,
      lastHeartbeatAt: previous?.lastHeartbeatAt,
      updatedAt: now,
    };
    this.devices.set(record.deviceId, record);
    return { ok: true, value: { ...record, capabilities: { ...record.capabilities } }, changed: true };
  }

  authorize(deviceId: string): VoiceOwnershipResult<VoiceOwnershipState> {
    const device = this.devices.get(deviceId);
    if (!device) return failure("voice_device_not_found", "dispositivo não registrado");
    if (!device.capabilities.wake || !device.capabilities.capture) return failure("voice_device_not_capable", "dispositivo não pode escutar");
    const next = cloneState(this.state);
    if (!next.authorizedDeviceIds.includes(deviceId)) next.authorizedDeviceIds.push(deviceId);
    next.updatedAt = this.now();
    const committed = this.commit(next);
    if (committed.ok) this.updateDevice(deviceId, { authorized: true });
    return committed;
  }

  revoke(deviceId: string): VoiceOwnershipResult<VoiceTransferPlan> {
    if (!this.devices.has(deviceId) && !this.state.authorizedDeviceIds.includes(deviceId)) return failure("voice_device_not_found", "dispositivo não registrado");
    if (this.state.activeLease?.deviceId === deviceId) {
      const active = this.state.activeLease;
      if (active.state === "draining") return failure("voice_transfer_in_progress", "há uma transferência em andamento");
      const next = cloneState(this.state);
      delete next.desiredDeviceId;
      next.activeLease = { ...active, state: "draining" };
      next.pendingRevocationDeviceIds = [...new Set([...(next.pendingRevocationDeviceIds || []), deviceId])];
      next.updatedAt = this.now();
      const committed = this.commit(next);
      return committed.ok
        ? { ok: true, value: { action: "drain", previousLease: { ...next.activeLease }, state: committed.value }, changed: true }
        : committed;
    }
    const next = cloneState(this.state);
    next.authorizedDeviceIds = next.authorizedDeviceIds.filter((id) => id !== deviceId);
    next.failoverOrder = next.failoverOrder.filter((id) => id !== deviceId);
    if (next.desiredDeviceId === deviceId) delete next.desiredDeviceId;
    next.updatedAt = this.now();
    const committed = this.commit(next);
    if (committed.ok) this.updateDevice(deviceId, { authorized: false, lifecycle: "disabled" });
    return committed.ok
      ? { ok: true, value: { action: "already_disabled", state: committed.value }, changed: committed.changed }
      : committed;
  }

  setFailover(enabled: boolean, order: string[] = this.state.failoverOrder): VoiceOwnershipResult<VoiceOwnershipState> {
    const unique = [...new Set(order)];
    if (unique.some((id) => !this.state.authorizedDeviceIds.includes(id))) return failure("voice_device_not_authorized", "a ordem contém dispositivo não autorizado");
    const next = cloneState(this.state);
    next.failoverEnabled = enabled;
    next.failoverOrder = unique;
    next.updatedAt = this.now();
    return this.commit(next);
  }

  requestUse(deviceId: string): VoiceOwnershipResult<VoiceTransferPlan> {
    const device = this.devices.get(deviceId);
    if (!device) return failure("voice_device_not_found", "dispositivo não registrado");
    if (!this.state.authorizedDeviceIds.includes(deviceId)) return failure("voice_device_not_authorized", "dispositivo não autorizado");
    if (!device.capabilities.wake || !device.capabilities.capture) return failure("voice_device_not_capable", "dispositivo não pode escutar");
    const active = this.state.activeLease;
    if (active?.state === "draining") return failure("voice_transfer_in_progress", "há uma transferência em andamento");
    if (active?.state === "active" && active.deviceId === deviceId) {
      return { ok: true, value: { action: "already_active", targetDeviceId: deviceId, previousLease: { ...active }, state: this.snapshot() }, changed: false };
    }
    const next = cloneState(this.state);
    next.desiredDeviceId = deviceId;
    if (active?.state === "active") {
      next.activeLease = { ...active, state: "draining" };
      next.updatedAt = this.now();
      const committed = this.commit(next);
      return committed.ok
        ? { ok: true, value: { action: "drain", targetDeviceId: deviceId, previousLease: { ...next.activeLease }, state: committed.value }, changed: true }
        : committed;
    }
    next.updatedAt = this.now();
    const committed = this.commit(next);
    return committed.ok
      ? { ok: true, value: { action: "start", targetDeviceId: deviceId, state: committed.value }, changed: true }
      : committed;
  }

  requestDisable(): VoiceOwnershipResult<VoiceTransferPlan> {
    const active = this.state.activeLease;
    if (!active) {
      const next = cloneState(this.state);
      next.updatedAt = this.now();
      const committed = this.commit(next);
      return committed.ok
        ? { ok: true, value: { action: "already_disabled", state: committed.value }, changed: committed.changed }
        : committed;
    }
    if (active.state === "draining") return failure("voice_transfer_in_progress", "há uma transferência em andamento");
    const next = cloneState(this.state);
    next.activeLease = { ...active, state: "draining" };
    next.updatedAt = this.now();
    const committed = this.commit(next);
    return committed.ok
      ? { ok: true, value: { action: "drain", previousLease: { ...next.activeLease }, state: committed.value }, changed: true }
      : committed;
  }

  acknowledgeStop(leaseId: string, epoch: number): VoiceOwnershipResult<VoiceOwnershipState> {
    const active = this.state.activeLease;
    if (!active || active.leaseId !== leaseId || active.epoch !== epoch) return failure("voice_lease_expired", "lease não é mais válido");
    if (active.state !== "draining") return failure("voice_invalid_command", "lease não está em draining");
    const next = cloneState(this.state);
    delete next.activeLease;
    const finalizeRevocation = next.pendingRevocationDeviceIds?.includes(active.deviceId) === true;
    if (finalizeRevocation) {
      next.authorizedDeviceIds = next.authorizedDeviceIds.filter((id) => id !== active.deviceId);
      next.failoverOrder = next.failoverOrder.filter((id) => id !== active.deviceId);
      if (next.desiredDeviceId === active.deviceId) delete next.desiredDeviceId;
      next.pendingRevocationDeviceIds = next.pendingRevocationDeviceIds!.filter((id) => id !== active.deviceId);
      if (!next.pendingRevocationDeviceIds.length) delete next.pendingRevocationDeviceIds;
    }
    next.updatedAt = this.now();
    const committed = this.commit(next);
    if (committed.ok) this.updateDevice(active.deviceId, finalizeRevocation ? { authorized: false, lifecycle: "disabled" } : { lifecycle: "available" });
    return committed;
  }

  activate(deviceId: string, now = this.now()): VoiceOwnershipResult<VoiceLeaseRecord> {
    const device = this.devices.get(deviceId);
    if (!device) return failure("voice_device_not_found", "dispositivo não registrado");
    if (!this.state.authorizedDeviceIds.includes(deviceId)) return failure("voice_device_not_authorized", "dispositivo não autorizado");
    if (!device.capabilities.wake || !device.capabilities.capture) return failure("voice_device_not_capable", "dispositivo não pode escutar");
    if (this.state.activeLease) return failure("voice_transfer_in_progress", "o lease anterior ainda não terminou");
    const next = cloneState(this.state);
    next.epoch += 1;
    const lease: VoiceLeaseRecord = {
      leaseId: this.makeLeaseId(),
      deviceId,
      epoch: next.epoch,
      state: "active",
      issuedAt: now,
      expiresAt: now + this.leaseTtlMs,
      lastRenewedAt: now,
    };
    next.desiredDeviceId = deviceId;
    next.activeLease = lease;
    next.updatedAt = now;
    const committed = this.commit(next);
    if (committed.ok) this.updateDevice(deviceId, { lifecycle: "active", lastHeartbeatAt: now });
    return committed.ok ? { ok: true, value: { ...lease }, changed: true } : committed;
  }

  renew(leaseId: string, epoch: number, now = this.now()): VoiceOwnershipResult<VoiceLeaseRecord> {
    const active = this.state.activeLease;
    if (!active || active.leaseId !== leaseId || active.epoch !== epoch || active.state !== "active") return failure("voice_lease_expired", "lease não é mais válido");
    if (active.expiresAt <= now) {
      this.expire(now);
      return failure("voice_lease_expired", "lease expirou");
    }
    const next = cloneState(this.state);
    next.activeLease = { ...active, lastRenewedAt: now, expiresAt: now + this.leaseTtlMs };
    next.updatedAt = now;
    const committed = this.commit(next);
    if (committed.ok) this.updateDevice(active.deviceId, { lastHeartbeatAt: now, lifecycle: "active" });
    return committed.ok ? { ok: true, value: { ...next.activeLease! }, changed: true } : committed;
  }

  expire(now = this.now()): VoiceOwnershipResult<VoiceLeaseRecord | undefined> {
    const active = this.state.activeLease;
    if (!active || active.expiresAt > now) return { ok: true, value: undefined, changed: false };
    const next = cloneState(this.state);
    delete next.activeLease;
    const finalizeRevocation = next.pendingRevocationDeviceIds?.includes(active.deviceId) === true;
    if (finalizeRevocation) {
      next.authorizedDeviceIds = next.authorizedDeviceIds.filter((id) => id !== active.deviceId);
      next.failoverOrder = next.failoverOrder.filter((id) => id !== active.deviceId);
      if (next.desiredDeviceId === active.deviceId) delete next.desiredDeviceId;
      next.pendingRevocationDeviceIds = next.pendingRevocationDeviceIds!.filter((id) => id !== active.deviceId);
      if (!next.pendingRevocationDeviceIds.length) delete next.pendingRevocationDeviceIds;
    }
    next.updatedAt = now;
    const committed = this.commit(next);
    if (committed.ok) this.updateDevice(active.deviceId, finalizeRevocation ? { authorized: false, lifecycle: "disabled" } : { lifecycle: "failed", lastErrorCode: "voice_lease_expired" });
    return committed.ok ? { ok: true, value: { ...active, state: "expired" }, changed: true } : committed;
  }

  isCurrent(leaseId: string, epoch: number, now = this.now()): boolean {
    const active = this.state.activeLease;
    return !!active && active.state === "active" && active.leaseId === leaseId && active.epoch === epoch && active.expiresAt > now;
  }

  nextFailoverCandidate(): VoiceOwnershipResult<string> {
    const activeId = this.state.activeLease?.deviceId;
    const candidate = this.state.failoverOrder.find((id) => {
      const device = this.devices.get(id);
      return id !== activeId && this.state.authorizedDeviceIds.includes(id) && !!device && device.lifecycle === "available" && device.capabilities.wake && device.capabilities.capture;
    });
    return candidate ? { ok: true, value: candidate, changed: false } : failure("voice_no_failover_candidate", "nenhum candidato de failover está disponível");
  }

  private updateDevice(deviceId: string, patch: Partial<VoiceDeviceRecord>): void {
    const current = this.devices.get(deviceId);
    if (!current) return;
    this.devices.set(deviceId, { ...current, ...patch, capabilities: { ...current.capabilities }, updatedAt: this.now() });
  }

  private commit(next: VoiceOwnershipState): VoiceOwnershipResult<VoiceOwnershipState> {
    try {
      this.store.save(next);
      this.state = cloneState(next);
      return { ok: true, value: cloneState(next), changed: true };
    } catch {
      return failure("voice_persistence_failed", "não foi possível persistir o estado de escuta");
    }
  }
}
