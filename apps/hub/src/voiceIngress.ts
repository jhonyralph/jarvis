import { randomUUID } from "node:crypto";

export const VOICE_INGRESS_SOURCE = "hub-wake" as const;
export const VOICE_TARGET_POLICY = "selected_runner_only" as const;

export type VoiceIngressSource = typeof VOICE_INGRESS_SOURCE;
export type VoiceTargetPolicy = typeof VOICE_TARGET_POLICY;
export type VoiceMode = "local" | "realtime";
export type VoiceFlowStage =
  | "wake_verify"
  | "capture"
  | "realtime_connect"
  | "local_fallback"
  | "dispatch"
  | "tts"
  | "done"
  | "error";

export type VoiceFlowErrorCode =
  | "listener_unauthorized"
  | "listener_duplicate"
  | "microphone_silent"
  | "wake_rejected"
  | "stt_unavailable"
  | "realtime_not_configured"
  | "realtime_network"
  | "realtime_protocol"
  | "runner_not_selected"
  | "runner_offline"
  | "dispatch_rejected"
  | "tts_unavailable";

export interface VoiceFlowContext {
  flowId: string;
  source: VoiceIngressSource;
  sessionId: string;
  runnerId?: string;
  stage: VoiceFlowStage;
  mode?: VoiceMode;
  recoverable: boolean;
  errorCode?: VoiceFlowErrorCode;
  startedAt: number;
  updatedAt: number;
}

export interface VoiceFlowEvent {
  ev: "voice_flow";
  flowId: string;
  source: VoiceIngressSource;
  sessionId: string;
  runnerId?: string;
  stage: VoiceFlowStage;
  mode?: VoiceMode;
  reason?: string;
  errorCode?: VoiceFlowErrorCode;
  elapsedMs?: number;
}

export interface VoiceDispatchTarget {
  policy: VoiceTargetPolicy;
  runnerId: string;
  sessionId: string;
}

export type VoiceFlowResult<T> =
  | { ok: true; value: T; changed?: boolean; duplicate?: boolean }
  | { ok: false; errorCode: VoiceFlowErrorCode; message: string };

export type ListenerLeaseResult =
  | { ok: true; listenerId: string; alreadyOwned: boolean }
  | { ok: false; errorCode: "listener_duplicate"; message: string };

export interface VoiceIngressRegistryOptions {
  now?: () => number;
  flowId?: () => string;
  maxFlows?: number;
  ttlMs?: number;
  onEvent?: (event: VoiceFlowEvent) => void;
}

export interface StartVoiceFlowInput {
  sessionId: string;
  flowId?: string;
  runnerId?: string;
  mode?: VoiceMode;
  now?: number;
}

export interface VoiceFlowTransition {
  stage: VoiceFlowStage;
  mode?: VoiceMode;
  runnerId?: string;
  recoverable?: boolean;
  errorCode?: VoiceFlowErrorCode;
  reason?: string;
  now?: number;
}

export interface VoiceTargetResolutionInput {
  selectedRunnerId?: string;
  sessionId: string;
  online: boolean;
}

const MAX_ID_LENGTH = 160;
const DEFAULT_MAX_FLOWS = 512;
const DEFAULT_FLOW_TTL_MS = 15 * 60_000;

const transitions: Record<VoiceFlowStage, readonly VoiceFlowStage[]> = {
  wake_verify: ["capture", "error"],
  capture: ["realtime_connect", "local_fallback", "dispatch", "error"],
  realtime_connect: ["local_fallback", "dispatch", "error"],
  local_fallback: ["dispatch", "error"],
  dispatch: ["tts", "done", "error"],
  tts: ["done", "error"],
  done: [],
  error: [],
};

function validId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ID_LENGTH && !/[\u0000\r\n]/.test(value);
}

function cleanReason(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\r\n\t]+/g, " ").trim();
  return text ? text.slice(0, 160) : undefined;
}

function errorResult(errorCode: VoiceFlowErrorCode, message: string): VoiceFlowResult<never> {
  return { ok: false, errorCode, message };
}

function eventFor(flow: VoiceFlowContext, now: number, reason?: string): VoiceFlowEvent {
  return {
    ev: "voice_flow",
    flowId: flow.flowId,
    source: flow.source,
    sessionId: flow.sessionId,
    ...(flow.runnerId ? { runnerId: flow.runnerId } : {}),
    stage: flow.stage,
    ...(flow.mode ? { mode: flow.mode } : {}),
    ...(reason ? { reason } : {}),
    ...(flow.errorCode ? { errorCode: flow.errorCode } : {}),
    elapsedMs: Math.max(0, now - flow.startedAt),
  };
}

/**
 * Pure in-memory coordination for the Hub voice ingress.
 *
 * The registry deliberately does not know about WebSockets, audio, runners or providers. It only
 * owns the invariants that are easy to break when those concerns are mixed: one local listener,
 * monotonic flow stages, bounded flow memory and at-most-once dispatch acceptance.
 */
export class VoiceIngressRegistry {
  private readonly now: () => number;
  private readonly makeFlowId: () => string;
  private readonly maxFlows: number;
  private readonly ttlMs: number;
  private readonly emit?: (event: VoiceFlowEvent) => void;
  private readonly flows = new Map<string, VoiceFlowContext>();
  private listenerId?: string;

  constructor(options: VoiceIngressRegistryOptions = {}) {
    this.now = options.now || Date.now;
    this.makeFlowId = options.flowId || (() => `vf_${randomUUID().replace(/-/g, "").slice(0, 28)}`);
    this.maxFlows = Math.max(16, Math.floor(options.maxFlows || DEFAULT_MAX_FLOWS));
    this.ttlMs = Math.max(30_000, Math.floor(options.ttlMs || DEFAULT_FLOW_TTL_MS));
    this.emit = options.onEvent;
  }

  acquireListener(listenerId: string): ListenerLeaseResult {
    if (!validId(listenerId)) return { ok: false, errorCode: "listener_duplicate", message: "listenerId inválido" };
    if (this.listenerId && this.listenerId !== listenerId) {
      return { ok: false, errorCode: "listener_duplicate", message: "já existe um listener de voz ativo" };
    }
    const alreadyOwned = this.listenerId === listenerId;
    this.listenerId = listenerId;
    return { ok: true, listenerId, alreadyOwned };
  }

  releaseListener(listenerId: string): boolean {
    if (this.listenerId !== listenerId) return false;
    this.listenerId = undefined;
    return true;
  }

  activeListener(): string | undefined {
    return this.listenerId;
  }

  start(input: StartVoiceFlowInput): VoiceFlowResult<VoiceFlowContext> {
    const now = input.now ?? this.now();
    this.prune(now);
    if (!validId(input.sessionId)) return errorResult("dispatch_rejected", "sessão de voz inválida");
    if (input.flowId !== undefined && !validId(input.flowId)) return errorResult("dispatch_rejected", "flowId inválido");
    if (input.runnerId !== undefined && !validId(input.runnerId)) return errorResult("runner_not_selected", "Runner selecionado inválido");

    const flowId = input.flowId || this.makeFlowId();
    if (!validId(flowId)) return errorResult("dispatch_rejected", "não foi possível criar o flowId");
    const existing = this.flows.get(flowId);
    if (existing) {
      if (existing.sessionId !== input.sessionId || (input.runnerId && existing.runnerId && input.runnerId !== existing.runnerId)) {
        return errorResult("dispatch_rejected", "flowId já pertence a outro fluxo");
      }
      return { ok: true, value: { ...existing }, changed: false, duplicate: true };
    }

    const flow: VoiceFlowContext = {
      flowId,
      source: VOICE_INGRESS_SOURCE,
      sessionId: input.sessionId,
      ...(input.runnerId ? { runnerId: input.runnerId } : {}),
      stage: "wake_verify",
      ...(input.mode ? { mode: input.mode } : {}),
      recoverable: true,
      startedAt: now,
      updatedAt: now,
    };
    this.flows.set(flowId, flow);
    this.emit?.(eventFor(flow, now));
    this.trimToLimit();
    return { ok: true, value: { ...flow }, changed: true, duplicate: false };
  }

  get(flowId: string): VoiceFlowContext | undefined {
    const flow = this.flows.get(flowId);
    return flow ? { ...flow } : undefined;
  }

  transition(flowId: string, change: VoiceFlowTransition): VoiceFlowResult<VoiceFlowContext> {
    const now = change.now ?? this.now();
    this.prune(now);
    const flow = this.flows.get(flowId);
    if (!flow) return errorResult("dispatch_rejected", "flowId desconhecido");
    if (flow.stage === change.stage) return { ok: true, value: { ...flow }, changed: false, duplicate: true };
    if (!transitions[flow.stage].includes(change.stage)) {
      return errorResult("dispatch_rejected", `transição inválida: ${flow.stage} → ${change.stage}`);
    }
    if (change.runnerId !== undefined && !validId(change.runnerId)) return errorResult("runner_not_selected", "Runner selecionado inválido");
    if (flow.runnerId && change.runnerId && flow.runnerId !== change.runnerId) {
      return errorResult("dispatch_rejected", "o Runner do fluxo não pode mudar");
    }
    if (change.errorCode && change.stage !== "error" && change.stage !== "local_fallback") {
      return errorResult("dispatch_rejected", "código de erro fora do estágio correspondente");
    }
    flow.stage = change.stage;
    if (change.mode) flow.mode = change.mode;
    if (change.runnerId) flow.runnerId = change.runnerId;
    if (change.recoverable !== undefined) flow.recoverable = change.recoverable;
    if (change.errorCode) flow.errorCode = change.errorCode;
    else if (change.stage !== "error") delete flow.errorCode;
    flow.updatedAt = now;
    this.emit?.(eventFor(flow, now, cleanReason(change.reason)));
    return { ok: true, value: { ...flow }, changed: true, duplicate: false };
  }

  acceptDispatch(flowId: string, target: VoiceDispatchTarget, now = this.now()): VoiceFlowResult<VoiceFlowContext> {
    const flow = this.flows.get(flowId);
    if (!flow) return errorResult("dispatch_rejected", "flowId desconhecido");
    if (target.policy !== VOICE_TARGET_POLICY || !validId(target.runnerId) || !validId(target.sessionId)) {
      return errorResult("dispatch_rejected", "destino de voz inválido");
    }
    if (target.sessionId !== flow.sessionId) return errorResult("dispatch_rejected", "a sessão do destino mudou");
    if (flow.runnerId && flow.runnerId !== target.runnerId) return errorResult("dispatch_rejected", "o Runner selecionado mudou durante o fluxo");
    if (flow.stage === "dispatch" || flow.stage === "tts" || flow.stage === "done") {
      return { ok: true, value: { ...flow }, changed: false, duplicate: true };
    }
    if (flow.stage === "error") return errorResult("dispatch_rejected", "o fluxo já terminou com erro");
    return this.transition(flowId, { stage: "dispatch", runnerId: target.runnerId, now, reason: "despacho aceito pelo Hub" });
  }

  private prune(now: number): void {
    for (const [flowId, flow] of this.flows) {
      if (now - flow.updatedAt > this.ttlMs) this.flows.delete(flowId);
    }
  }

  private trimToLimit(): void {
    while (this.flows.size > this.maxFlows) {
      const first = this.flows.keys().next().value;
      if (typeof first !== "string") break;
      this.flows.delete(first);
    }
  }
}

export function resolveVoiceTarget(input: VoiceTargetResolutionInput): VoiceFlowResult<VoiceDispatchTarget> {
  if (!validId(input.sessionId)) return errorResult("dispatch_rejected", "sessão de voz inválida");
  if (!validId(input.selectedRunnerId)) return errorResult("runner_not_selected", "nenhum Runner foi selecionado");
  if (!input.online) return errorResult("runner_offline", "o Runner selecionado está offline");
  return {
    ok: true,
    value: { policy: VOICE_TARGET_POLICY, runnerId: input.selectedRunnerId, sessionId: input.sessionId },
  };
}

export function realtimeFailureCode(configured: boolean, error?: unknown): VoiceFlowErrorCode {
  if (!configured) return "realtime_not_configured";
  const record = error && typeof error === "object" ? error as Record<string, unknown> : undefined;
  const code = String(record?.code || record?.name || "").toLowerCase();
  const message = String(error instanceof Error ? error.message : error || "").toLowerCase();
  if (/(protocol|invalid event|evento inválido|evento invalido|json|session\.updated|modalit)/i.test(`${code} ${message}`)) return "realtime_protocol";
  return "realtime_network";
}

export function isVoiceFlowStage(value: unknown): value is VoiceFlowStage {
  return typeof value === "string" && value in transitions;
}

export function isVoiceFlowErrorCode(value: unknown): value is VoiceFlowErrorCode {
  return typeof value === "string" && [
    "listener_unauthorized", "listener_duplicate", "microphone_silent", "wake_rejected", "stt_unavailable",
    "realtime_not_configured", "realtime_network", "realtime_protocol", "runner_not_selected", "runner_offline",
    "dispatch_rejected", "tts_unavailable",
  ].includes(value);
}
