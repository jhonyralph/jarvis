/** Deterministic voice-session intents and durable preference shapes.
 *
 * This module deliberately has no WebSocket, runner or LLM dependency.  Wake/STT text can therefore
 * be classified before it becomes an agent turn, and the same rules are usable by the desktop and
 * Android clients through the Hub.
 */

export type VoiceVerbosity = "silencioso" | "essencial" | "detalhado";
export type VoiceFollowUpMode = "ao_terminar" | "periodico" | "importante" | "todos";

export interface VoiceSessionFollowUp {
  onComplete: boolean;
  important: boolean;
  intervalMinutes?: number;
  lastAnnouncedAt?: number;
  lastAnnouncedRevision?: number;
}

export interface VoicePreferenceState {
  verbosity: VoiceVerbosity;
  intervalMinutes: number;
  topic?: string;
  sessions: Record<string, VoiceSessionFollowUp>;
}

export type VoiceSessionDirective =
  | { kind: "topic"; topic: string }
  | { kind: "verbosity"; verbosity: VoiceVerbosity }
  | { kind: "follow_up"; mode: VoiceFollowUpMode; enabled: boolean; intervalMinutes?: number; sessionQuery?: string }
  | { kind: "about"; query: string }
  | { kind: "send"; query: string; text: string }
  | { kind: "none" };

export interface VoiceSessionCandidate {
  runnerId: string;
  sessionId: string;
  title: string;
  topic?: string;
}

export interface VoiceSessionResolution {
  candidate?: VoiceSessionCandidate;
  ambiguous: boolean;
  candidates: VoiceSessionCandidate[];
}

export const DEFAULT_VOICE_INTERVAL_MINUTES = 15;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function defaultVoicePreferences(): VoicePreferenceState {
  return { verbosity: "essencial", intervalMinutes: DEFAULT_VOICE_INTERVAL_MINUTES, sessions: {} };
}

export function normalizeVoiceText(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9: ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:ei |hey )?jarvis\s*/, "")
    .trim();
}

function clean(value: unknown, max = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  const result = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return result || undefined;
}

function sessionKeyFromQuery(value: string): string {
  return normalizeVoiceText(value).replace(/\s+/g, " ").trim();
}

function queryAfterSession(value: string): string | undefined {
  const match = /(?:sessao|demanda|tarefa)\s+(?:do|da|de|sobre)?\s*(.+)$/i.exec(value);
  return clean(match?.[1]);
}

function queryBeforeCompletion(value: string): string | undefined {
  const match = /(?:sessao|demanda|tarefa)\s+(?:do|da|de)?\s*(.+?)\s+(?:terminar|concluir|acabar)$/i.exec(value);
  return clean(match?.[1]);
}

function followUpQuery(value: string): string | undefined {
  return queryBeforeCompletion(value) || queryAfterSession(value);
}

function minutesFrom(value: string): number | undefined {
  const raw = value.trim();
  const number = /^\d{1,3}$/.test(raw) ? Number(raw) : ({ um: 1, uma: 1, dois: 2, duas: 2, cinco: 5, dez: 10, quinze: 15, vinte: 20, trinta: 30 } as Record<string, number>)[raw];
  return number && number >= 1 && number <= 180 ? number : undefined;
}

function parseFollowUp(text: string): VoiceSessionDirective | undefined {
  if (/^(?:pare|cancele|desative|desliga)\s+(?:de\s+)?(?:me\s+)?avisar(?:\s+(?:sobre|da|do|na|na sessao)\s+.+)?$/.test(text) || text === "nao me avise mais") {
    return { kind: "follow_up", mode: "todos", enabled: false, sessionQuery: followUpQuery(text) };
  }

  const periodic = /^(?:me\s+)?avise(?:-me)?\s+a\s+cada\s+([a-z0-9]+)\s+minutos?(?:\s+(.*))?$/.exec(text);
  if (periodic) {
    const intervalMinutes = minutesFrom(periodic[1]);
    if (!intervalMinutes) return undefined;
    return { kind: "follow_up", mode: "periodico", enabled: true, intervalMinutes, sessionQuery: periodic[2] ? followUpQuery(periodic[2]) : undefined };
  }

  const important = /^(?:me\s+)?avise(?:-me)?\s+quando\s+houver\s+(?:algo\s+)?(?:importante|significativo|significativa)(?:\s+(.+))?$/.exec(text);
  if (important) return { kind: "follow_up", mode: "importante", enabled: true, sessionQuery: important[1] ? followUpQuery(important[1]) : undefined };

  if (/^(?:me\s+)?avise(?:-me)?\s+(?:quando|assim\s+que)\s+terminar(?:\s+(.+))?$/.test(text) ||
      /^(?:me\s+)?avise(?:-me)?\s+quando\s+(?:a\s+)?(?:sessao|demanda|tarefa)\s+.+\s+(?:terminar|concluir|acabar)$/.test(text)) {
    return { kind: "follow_up", mode: "ao_terminar", enabled: true, sessionQuery: followUpQuery(text) };
  }
  return undefined;
}

/** Parse only explicit voice-management phrases; ordinary user speech returns `none`. */
export function parseVoiceSessionDirective(input: string): VoiceSessionDirective {
  const text = normalizeVoiceText(input);
  if (!text) return { kind: "none" };

  const topic = /^(?:vamos\s+falar\s+sobre|novo\s+assunto|topico|mude\s+o\s+assunto\s+para|vamos\s+tratar\s+de)\s+(.+)$/.exec(text);
  if (topic?.[1]) return { kind: "topic", topic: clean(topic[1], 100)! };

  if (/^(?:modo\s+silencioso|fale\s+somente\s+quando\s+eu\s+pedir|so\s+fale\s+quando\s+eu\s+pedir)$/.test(text)) {
    return { kind: "verbosity", verbosity: "silencioso" };
  }
  if (/^(?:seja|fale|responda)(?:\s+mais)?\s+(?:breve|breves|objetivo|objetiva|essencial|curto|curta)$/.test(text)) {
    return { kind: "verbosity", verbosity: "essencial" };
  }
  if (/^(?:seja|fale|responda)(?:\s+mais)?\s+(?:detalhado|detalhada|verboso|verbosa|completo|completa)$/.test(text) || text === "me conte mais") {
    return { kind: "verbosity", verbosity: "detalhado" };
  }

  const sendFirst = /^(?:manda|mande|envia|envie|encaminha|encaminhe)\s+(.+?)\s+(?:para|pra)\s+(?:a\s+)?sessao\s+(?:do|da|de)?\s*(.+)$/.exec(text);
  if (sendFirst?.[1] && sendFirst[2]) return { kind: "send", text: clean(sendFirst[1], 500)!, query: clean(sendFirst[2], 120)! };
  const sendTargetFirst = /^(?:manda|mande|envia|envie|encaminha|encaminhe)\s+(?:para|pra)\s+(?:a\s+)?sessao\s+(?:do|da|de)?\s*([^:]+):\s*(.+)$/.exec(text);
  if (sendTargetFirst?.[1] && sendTargetFirst[2]) return { kind: "send", query: clean(sendTargetFirst[1], 120)!, text: clean(sendTargetFirst[2], 500)! };

  const about = /^(?:como\s+esta|me\s+atualize\s+sobre|fale\s+sobre|sobre)\s+(?:a\s+)?(?:sessao|demanda|tarefa)\s+(?:do|da|de)?\s*(.+)$/.exec(text);
  if (about?.[1]) return { kind: "about", query: clean(about[1], 120)! };

  const followUp = parseFollowUp(text);
  if (followUp) return followUp;
  return { kind: "none" };
}

export function sessionPreferenceKey(runnerId: string, sessionId: string): string {
  return `${runnerId}\u0000${sessionId}`;
}

export function normalizeVoicePreferences(input: unknown): VoicePreferenceState {
  const base = defaultVoicePreferences();
  if (!input || typeof input !== "object") return base;
  const raw = input as Record<string, unknown>;
  const verbosity = raw.verbosity === "silencioso" || raw.verbosity === "detalhado" ? raw.verbosity : "essencial";
  const interval = typeof raw.intervalMinutes === "number" && Number.isFinite(raw.intervalMinutes) ? Math.round(raw.intervalMinutes) : base.intervalMinutes;
  const sessions: Record<string, VoiceSessionFollowUp> = {};
  if (raw.sessions && typeof raw.sessions === "object") {
    for (const [key, value] of Object.entries(raw.sessions as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      sessions[key.slice(0, 240)] = {
        onComplete: row.onComplete === true,
        important: row.important === true,
        ...(typeof row.intervalMinutes === "number" && Number.isFinite(row.intervalMinutes) ? { intervalMinutes: Math.max(1, Math.min(180, Math.round(row.intervalMinutes))) } : {}),
        ...(typeof row.lastAnnouncedAt === "number" ? { lastAnnouncedAt: row.lastAnnouncedAt } : {}),
        ...(typeof row.lastAnnouncedRevision === "number" ? { lastAnnouncedRevision: row.lastAnnouncedRevision } : {}),
      };
    }
  }
  return {
    verbosity,
    intervalMinutes: Math.max(1, Math.min(180, interval)),
    ...(clean(raw.topic, 100) ? { topic: clean(raw.topic, 100) } : {}),
    sessions,
  };
}

export function resolveVoiceSessionReference(query: string, candidates: readonly VoiceSessionCandidate[]): VoiceSessionResolution {
  const wanted = sessionKeyFromQuery(query);
  if (!wanted) return { ambiguous: true, candidates: [] };
  const normalized = candidates.map((candidate) => ({ candidate, values: [candidate.title, candidate.topic, candidate.sessionId].filter(Boolean).map((value) => normalizeVoiceText(String(value))) }));
  const exact = normalized.filter((row) => row.values.some((value) => value === wanted));
  if (exact.length === 1) return { candidate: exact[0].candidate, ambiguous: false, candidates: [exact[0].candidate] };
  if (exact.length > 1) return { ambiguous: true, candidates: exact.map((row) => row.candidate) };
  const tokens = wanted.split(" ").filter((token) => token.length > 1);
  const partial = normalized.filter((row) => row.values.some((value) => tokens.every((token) => value.includes(token))));
  if (partial.length === 1) return { candidate: partial[0].candidate, ambiguous: false, candidates: [partial[0].candidate] };
  return { ambiguous: partial.length !== 0 || candidates.length > 1, candidates: partial.length ? partial.map((row) => row.candidate) : [] };
}

export function mergeVoicePreferences(current: VoicePreferenceState, change: Partial<VoicePreferenceState>): VoicePreferenceState {
  return normalizeVoicePreferences({ ...clone(current), ...change, sessions: { ...current.sessions, ...(change.sessions || {}) } });
}
