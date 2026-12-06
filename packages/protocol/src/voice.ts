/** Shared contracts for the single-owner voice listener and Hub orchestration. */

export const VOICE_OWNERSHIP_SCHEMA_VERSION = 1 as const;

export type VoiceDeviceKind = "hub" | "desktop" | "android";
export type VoiceDeviceLifecycle =
  | "offline"
  | "available"
  | "starting"
  | "active"
  | "draining"
  | "failed"
  | "disabled";
export type VoiceLeaseState = "starting" | "active" | "draining" | "expired" | "revoked";

export type VoiceOwnershipErrorCode =
  | "voice_device_not_found"
  | "voice_device_not_authorized"
  | "voice_device_not_capable"
  | "voice_transfer_in_progress"
  | "voice_no_failover_candidate"
  | "voice_lease_expired"
  | "voice_owner_required"
  | "voice_persistence_failed"
  | "voice_invalid_command";

export interface VoiceDeviceCapabilities {
  wake: boolean;
  capture: boolean;
  foregroundOnly: boolean;
  realtimeClient: boolean;
}

export interface VoiceDeviceRecord {
  deviceId: string;
  label: string;
  kind: VoiceDeviceKind;
  runnerId?: string;
  authorized: boolean;
  lifecycle: VoiceDeviceLifecycle;
  capabilities: VoiceDeviceCapabilities;
  lastSeenAt?: number;
  lastHeartbeatAt?: number;
  lastErrorCode?: VoiceOwnershipErrorCode;
  updatedAt: number;
}

export interface VoiceLeaseRecord {
  leaseId: string;
  deviceId: string;
  epoch: number;
  state: VoiceLeaseState;
  issuedAt: number;
  expiresAt: number;
  lastRenewedAt: number;
}

export interface VoiceOwnershipState {
  schemaVersion: typeof VOICE_OWNERSHIP_SCHEMA_VERSION;
  epoch: number;
  desiredDeviceId?: string;
  activeLease?: VoiceLeaseRecord;
  pendingRevocationDeviceIds?: string[];
  authorizedDeviceIds: string[];
  failoverEnabled: boolean;
  failoverOrder: string[];
  updatedAt: number;
}

export type VoiceOwnershipMessage =
  | {
      t: "voice_device_register";
      device: Omit<VoiceDeviceRecord, "authorized" | "lifecycle" | "lastErrorCode" | "updatedAt">;
    }
  | { t: "voice_lease_offer"; lease: VoiceLeaseRecord }
  | { t: "voice_lease_ack"; leaseId: string; epoch: number; state: "active" | "draining" }
  | { t: "voice_lease_renew"; leaseId: string; epoch: number }
  | { t: "voice_lease_revoke"; leaseId: string; epoch: number; reason: string }
  | { t: "voice_visibility"; leaseId?: string; epoch?: number; visible: boolean }
  | { t: "voice_listener_event"; leaseId: string; epoch: number; event: "wake" | "capture" | "status" }
  | { t: "voice_ownership_state"; state: VoiceOwnershipState; devices: VoiceDeviceRecord[] }
  | { t: "voice_ownership_command"; command: string; sessionId?: string }
  | { t: "voice_control_result"; ok: boolean; text: string; errorCode?: VoiceOwnershipErrorCode; state: VoiceOwnershipState; devices: VoiceDeviceRecord[] }
  | { t: "voice_state"; gate: boolean; threshold: number | null; speakers: unknown[] }
  | { t: "voice_error"; errorCode: VoiceOwnershipErrorCode; message: string };

export function isVoiceDeviceKind(value: unknown): value is VoiceDeviceKind {
  return value === "hub" || value === "desktop" || value === "android";
}

export function isVoiceLeaseState(value: unknown): value is VoiceLeaseState {
  return value === "starting" || value === "active" || value === "draining" || value === "expired" || value === "revoked";
}

export function isVoiceOwnershipErrorCode(value: unknown): value is VoiceOwnershipErrorCode {
  return typeof value === "string" && [
    "voice_device_not_found",
    "voice_device_not_authorized",
    "voice_device_not_capable",
    "voice_transfer_in_progress",
    "voice_no_failover_candidate",
    "voice_lease_expired",
    "voice_owner_required",
    "voice_persistence_failed",
    "voice_invalid_command",
  ].includes(value);
}
