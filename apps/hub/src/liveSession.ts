import { randomBytes, randomUUID } from "node:crypto";

export type LivePlatform = "browser" | "android" | "ios";
export type LiveState = "starting" | "active" | "paused" | "reconnecting" | "stopping" | "stopped" | "error";
export type LiveCommand = "pause" | "resume" | "stop";
export type LiveErrorCode =
  | "live_disabled"
  | "live_owner_required"
  | "live_session_forbidden"
  | "live_runner_unavailable"
  | "live_already_active"
  | "live_ticket_expired"
  | "live_ticket_used"
  | "live_resume_invalid"
  | "live_invalid_offer"
  | "live_realtime_unavailable"
  | "live_provider_unavailable"
  | "live_native_unavailable"
  | "live_permission_required"
  | "live_network"
  | "live_interrupted"
  | "live_invalid_command";

export interface LiveOpenInput {
  requestId: string;
  ownerId: string;
  deviceId: string;
  platform: LivePlatform;
  sessionId: string;
  runnerId: string;
  /** Browser Live is already bound to the authenticated Hub socket. Native Live binds later with its ticket. */
  connectionId?: string;
  /** O app nativo sabe devolver chamadas de ferramenta ao Hub (ver nativeLiveSupportsToolCalls). */
  toolCalls?: boolean;
}

export interface LiveSessionRecord {
  schemaVersion: 1;
  liveSessionId: string;
  ownerId: string;
  deviceId: string;
  platform: LivePlatform;
  sessionId: string;
  runnerId: string;
  state: LiveState;
  openedAt: number;
  lastSeenAt: number;
  ticketExpiresAt: number;
  ticketUsed: boolean;
  resumeToken: string;
  audioFocus: boolean;
  connectionId?: string;
  toolCalls?: boolean;
  lastActivityAt: number;
}

export interface LiveOpened {
  requestId: string;
  liveSessionId: string;
  ticket: string;
  resumeToken: string;
  ticketExpiresAt: number;
  sessionId: string;
  runnerId: string;
}

export interface LiveToolCall {
  liveSessionId: string;
  requestId: string;
  callId: string;
  delegationId?: string;
  text: string;
}

export interface LiveToolResult {
  liveSessionId: string;
  requestId: string;
  callId: string;
  delegationId?: string;
  text: string;
  error: boolean;
}

export type LiveResult<T> =
  | { ok: true; value: T; changed: boolean }
  | { ok: false; errorCode: LiveErrorCode; message: string };

export interface LiveSessionControllerOptions {
  now?: () => number;
  ticketTtlMs?: number;
  idFactory?: () => string;
  ticketFactory?: () => string;
}

interface TicketRecord {
  liveSessionId: string;
  expiresAt: number;
  used: boolean;
}

interface OpenRecord {
  input: LiveOpenInput;
  opened: LiveOpened;
}

const REQUEST_RE = /^[A-Za-z0-9_-]{6,64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const MAX_TOOL_TEXT = 20_000;
const DEFAULT_TICKET_TTL_MS = 60_000;

function success<T>(value: T, changed = true): LiveResult<T> {
  return { ok: true, value, changed };
}

function failure(errorCode: LiveErrorCode, message: string): LiveResult<never> {
  return { ok: false, errorCode, message };
}

function validId(value: unknown, max = 200): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= max && ID_RE.test(value);
}

function copyRecord(record: LiveSessionRecord): LiveSessionRecord {
  return { ...record };
}

/** Estado em que a sessão Live ainda ocupa o slot (inclui abrir e encerrar). */
export function isOpenLiveState(state: LiveState): boolean { return activeState(state); }

function activeState(state: LiveState): boolean {
  return state === "starting" || state === "active" || state === "paused" || state === "reconnecting" || state === "stopping";
}

/**
 * In-memory authority for the mobile Live control plane.
 *
 * It deliberately does not know WebRTC, sockets, audio, or the Runner implementation. Those are
 * adapters around this state machine. Keeping this part pure makes the security and idempotency
 * rules testable without pretending that a native device or OpenAI is available in the Hub tests.
 */
export class LiveSessionController {
  private readonly now: () => number;
  private readonly ticketTtlMs: number;
  private readonly idFactory: () => string;
  private readonly ticketFactory: () => string;
  private readonly sessions = new Map<string, LiveSessionRecord>();
  private readonly tickets = new Map<string, TicketRecord>();
  private readonly opens = new Map<string, OpenRecord>();
  private readonly toolResults = new Map<string, LiveToolResult>();

  constructor(options: LiveSessionControllerOptions = {}) {
    this.now = options.now || (() => Date.now());
    this.ticketTtlMs = Math.min(Math.max(Math.floor(options.ticketTtlMs || DEFAULT_TICKET_TTL_MS), 5_000), 5 * 60_000);
    this.idFactory = options.idFactory || (() => `live_${randomUUID().replace(/-/g, "")}`);
    this.ticketFactory = options.ticketFactory || (() => randomBytes(32).toString("base64url"));
  }

  open(input: LiveOpenInput): LiveResult<LiveOpened> {
    this.prune();
    if (!REQUEST_RE.test(input.requestId)) return failure("live_invalid_command", "requestId de Live inválido");
    if (!validId(input.ownerId) || !validId(input.deviceId, 160) || !validId(input.sessionId) || !validId(input.runnerId, 160)) {
      return failure("live_invalid_command", "identificador de Live inválido");
    }
    if (input.platform !== "browser" && input.platform !== "android" && input.platform !== "ios") return failure("live_invalid_command", "plataforma de Live inválida");
    if (input.connectionId !== undefined && !validId(input.connectionId, 160)) return failure("live_invalid_command", "conexão de Live inválida");

    const requestKey = `${input.ownerId}\u0000${input.requestId}`;
    const previous = this.opens.get(requestKey);
    if (previous) {
      const same = JSON.stringify(previous.input) === JSON.stringify(input);
      return same ? success({ ...previous.opened }, false) : failure("live_invalid_command", "requestId já foi usado com outro destino");
    }

    const existing = [...this.sessions.values()].find((session) => activeState(session.state));
    if (existing) return failure("live_already_active", "já existe uma sessão Live ativa; encerre-a antes de abrir outra");

    const now = this.now();
    const liveSessionId = this.idFactory();
    const ticket = this.ticketFactory();
    const resumeToken = this.ticketFactory();
    const ticketExpiresAt = now + this.ticketTtlMs;
    const record: LiveSessionRecord = {
      schemaVersion: 1,
      liveSessionId,
      ownerId: input.ownerId,
      deviceId: input.deviceId,
      platform: input.platform,
      sessionId: input.sessionId,
      runnerId: input.runnerId,
      state: "starting",
      openedAt: now,
      lastSeenAt: now,
      ticketExpiresAt,
      ticketUsed: false,
      resumeToken,
      audioFocus: true,
      connectionId: input.connectionId,
      ...(input.toolCalls ? { toolCalls: true } : {}),
      lastActivityAt: now,
    };
    if (input.connectionId) record.ticketUsed = true;
    const opened = { requestId: input.requestId, liveSessionId, ticket, resumeToken, ticketExpiresAt, sessionId: input.sessionId, runnerId: input.runnerId };
    this.sessions.set(liveSessionId, record);
    // Browser sessions are already bound to the authenticated Hub socket; never leave their
    // bootstrap ticket usable as an alternate native connection path.
    this.tickets.set(ticket, { liveSessionId, expiresAt: ticketExpiresAt, used: !!input.connectionId });
    this.opens.set(requestKey, { input: { ...input }, opened: { ...opened } });
    return success({ ...opened });
  }

  authenticate(ticket: string, connectionId: string): LiveResult<LiveSessionRecord> {
    this.prune();
    if (!validId(connectionId, 160) || typeof ticket !== "string" || ticket.length < 16 || ticket.length > 512) {
      return failure("live_invalid_command", "autenticação nativa de Live inválida");
    }
    const found = this.tickets.get(ticket);
    if (!found) return failure("live_ticket_expired", "ticket do Live expirou ou não existe");
    if (found.used) return failure("live_ticket_used", "ticket do Live já foi usado");
    const record = this.sessions.get(found.liveSessionId);
    if (!record || record.ticketExpiresAt <= this.now()) return failure("live_ticket_expired", "ticket do Live expirou");
    found.used = true;
    record.ticketUsed = true;
    record.connectionId = connectionId;
    record.lastSeenAt = this.now();
    return success(copyRecord(record));
  }

  resume(liveSessionId: string, resumeToken: string, connectionId: string): LiveResult<LiveSessionRecord> {
    this.prune();
    if (!validId(liveSessionId) || !validId(connectionId, 160) || typeof resumeToken !== "string" || resumeToken.length < 16 || resumeToken.length > 512) {
      return failure("live_resume_invalid", "credencial de reconexão Live inválida");
    }
    const record = this.sessions.get(liveSessionId);
    if (!record || record.resumeToken !== resumeToken || !activeState(record.state) || record.state === "stopping") {
      return failure("live_resume_invalid", "a sessão Live não pode ser retomada");
    }
    record.connectionId = connectionId;
    record.state = "reconnecting";
    record.audioFocus = false;
    record.lastSeenAt = this.now();
    return success(copyRecord(record));
  }

  markActive(liveSessionId: string, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    if (!record.ticketUsed) return failure("live_invalid_command", "sessão Live ainda não foi autenticada");
    if (record.state === "active") return success(copyRecord(record), false);
    if (record.state !== "starting" && record.state !== "reconnecting") return failure("live_invalid_command", "sessão Live não pode ficar ativa nesse estado");
    record.state = "active";
    record.lastSeenAt = this.now();
    record.lastActivityAt = record.lastSeenAt;
    return success(copyRecord(record));
  }

  markReconnecting(liveSessionId: string, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    if (record.state === "reconnecting") return success(copyRecord(record), false);
    if (!activeState(record.state) || record.state === "stopping") return failure("live_invalid_command", "sessão Live não pode reconectar nesse estado");
    record.state = "reconnecting";
    record.audioFocus = false;
    record.lastSeenAt = this.now();
    return success(copyRecord(record));
  }

  heartbeat(liveSessionId: string, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    if (!activeState(record.state)) return failure("live_invalid_command", "sessão Live não está ativa");
    record.lastSeenAt = this.now();
    return success(copyRecord(record), false);
  }

  markError(liveSessionId: string, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    record.state = "error";
    record.audioFocus = false;
    record.lastSeenAt = this.now();
    return success(copyRecord(record));
  }

  control(liveSessionId: string, command: LiveCommand, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    const current = record.state;
    if (command === "pause") {
      if (current === "paused") return success(copyRecord(record), false);
      if (current !== "active" && current !== "reconnecting") return failure("live_invalid_command", "Live só pode ser pausado quando está ativo");
      record.state = "paused";
      record.audioFocus = false;
    } else if (command === "resume") {
      if (current === "active") return success(copyRecord(record), false);
      if (current !== "paused" && current !== "reconnecting") return failure("live_invalid_command", "Live só pode ser retomado quando está pausado");
      record.state = "active";
      record.audioFocus = true;
    } else if (command === "stop") {
      if (current === "stopped") return success(copyRecord(record), false);
      record.state = "stopped";
      record.audioFocus = false;
    } else {
      return failure("live_invalid_command", "comando de Live inválido");
    }
    record.lastSeenAt = this.now();
    return success(copyRecord(record));
  }

  /** Marks an intentional, graceful shutdown while the provider/client closes its media session. */
  beginShutdown(liveSessionId: string, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    if (record.state === "stopped" || record.state === "error") return success(copyRecord(record), false);
    if (record.state === "stopping") return success(copyRecord(record), false);
    if (!activeState(record.state)) return failure("live_invalid_command", "sessão Live não pode ser encerrada nesse estado");
    record.state = "stopping";
    record.audioFocus = false;
    record.lastSeenAt = this.now();
    return success(copyRecord(record));
  }

  /** User/provider activity, intentionally separate from transport heartbeat. */
  activity(liveSessionId: string, connectionId?: string): LiveResult<LiveSessionRecord> {
    const record = this.sessions.get(liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    if (!activeState(record.state) || record.state === "stopping") return failure("live_invalid_command", "sessão Live não está disponível");
    const now = this.now();
    record.lastSeenAt = now;
    record.lastActivityAt = now;
    return success(copyRecord(record), false);
  }

  beginToolCall(call: LiveToolCall, connectionId?: string): LiveResult<{ duplicate: boolean; result?: LiveToolResult }> {
    const record = this.sessions.get(call.liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (connectionId && record.connectionId !== connectionId) return failure("live_owner_required", "conexão não pertence à sessão Live");
    if (!activeState(record.state) || record.state === "paused" || record.state === "stopping") return failure("live_invalid_command", "sessão Live não aceita ferramentas nesse estado");
    if (!REQUEST_RE.test(call.requestId) || !validId(call.callId, 160) || typeof call.text !== "string" || !call.text.trim() || call.text.length > MAX_TOOL_TEXT) {
      return failure("live_invalid_command", "chamada de ferramenta Live inválida");
    }
    const key = `${call.liveSessionId}\u0000${call.requestId}`;
    const prior = this.toolResults.get(key);
    if (prior) return success({ duplicate: true, result: { ...prior } }, false);
    record.lastSeenAt = this.now();
    record.lastActivityAt = record.lastSeenAt;
    return success({ duplicate: false });
  }

  completeToolCall(result: LiveToolResult): LiveResult<LiveToolResult> {
    const record = this.sessions.get(result.liveSessionId);
    if (!record) return failure("live_invalid_command", "sessão Live não encontrada");
    if (!REQUEST_RE.test(result.requestId) || !validId(result.callId, 160) || typeof result.text !== "string" || result.text.length > MAX_TOOL_TEXT) {
      return failure("live_invalid_command", "resultado de ferramenta Live inválido");
    }
    const key = `${result.liveSessionId}\u0000${result.requestId}`;
    const existing = this.toolResults.get(key);
    if (existing) return success({ ...existing }, false);
    const bounded = { ...result, text: result.text.slice(0, MAX_TOOL_TEXT) };
    this.toolResults.set(key, bounded);
    record.lastActivityAt = this.now();
    record.lastSeenAt = record.lastActivityAt;
    while (this.toolResults.size > 1024) this.toolResults.delete(this.toolResults.keys().next().value as string);
    return success({ ...bounded });
  }

  get(liveSessionId: string): LiveSessionRecord | undefined {
    const record = this.sessions.get(liveSessionId);
    return record ? copyRecord(record) : undefined;
  }

  forOwner(ownerId: string): LiveSessionRecord | undefined {
    const record = [...this.sessions.values()].find((item) => item.ownerId === ownerId && activeState(item.state));
    return record ? copyRecord(record) : undefined;
  }

  activeSessions(): LiveSessionRecord[] {
    return [...this.sessions.values()].filter((record) => activeState(record.state)).map(copyRecord);
  }

  active(): LiveSessionRecord | undefined {
    const record = [...this.sessions.values()].find((item) => activeState(item.state));
    return record ? copyRecord(record) : undefined;
  }

  closeAll(reason = "hub_restart"): void {
    for (const record of this.sessions.values()) {
      if (record.state !== "stopped") {
        record.state = "stopped";
        record.audioFocus = false;
        record.lastSeenAt = this.now();
      }
    }
    this.tickets.clear();
    this.opens.clear();
    this.toolResults.clear();
    void reason;
  }

  private prune(): void {
    const now = this.now();
    for (const [ticket, entry] of this.tickets) {
      if (entry.expiresAt <= now && !entry.used) this.tickets.delete(ticket);
    }
    for (const [id, record] of this.sessions) {
      if (record.state === "starting" && record.ticketExpiresAt <= now) {
        record.state = "error";
        record.audioFocus = false;
        record.lastSeenAt = now;
        this.sessions.set(id, record);
      }
    }
  }
}

export function isLiveState(value: unknown): value is LiveState {
  return typeof value === "string" && ["starting", "active", "paused", "reconnecting", "stopping", "stopped", "error"].includes(value);
}

export function isLiveCommand(value: unknown): value is LiveCommand {
  return value === "pause" || value === "resume" || value === "stop";
}
