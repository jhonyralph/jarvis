/** Provider-neutral managed-turn lifecycle shared by the embedded Hub and every remote Runner. */
import { randomUUID } from "node:crypto";
import type { ContextActor, ContextManifest, PermissionMode } from "@jarvis/protocol";

export interface TurnSessionRef { agent: string; cwd: string; }

export interface TurnUsage {
  costUsd?: number;
  costKind?: "billed" | "estimated_api_equivalent" | "subscription_included" | "tokens_only" | "unavailable";
  source?: string;
  model?: string;
  effort?: string;
  fastMode?: boolean;
  inputTokens?: number;
  cachedInputTokens?: number;
  outputTokens?: number;
  contextTokens?: number;
  contextWindowTokens?: number;
}

export interface TurnTouchedFile { path: string; action: "read" | "edit" | "write"; adds: number; dels: number; }
export interface TurnDiffRow { t: " " | "+" | "-" | "@" | string; s: string; }
export interface TurnFileDiff { path: string; name: string; rows?: TurnDiffRow[]; adds?: number; dels?: number; error?: string; }

/** Rebuild the Files menu from persisted canonical/legacy activity for every adapter. */
export function touchedFilesFromMessages(messages: Array<{ activity?: unknown[] }>): TurnTouchedFile[] {
  const calls = new Map<string, any>(); let anonymous = 0;
  for (const message of messages) for (const raw of (Array.isArray(message.activity) ? message.activity : [])) {
    const e: any = raw, t = e?.tool || e; if (!t?.path) continue;
    const key = String(t.callId || t.toolId || e.eventId || `anon:${++anonymous}`);
    const prior = calls.get(key); if (!prior || e.kind === "tool_completed" || e.kind === "tool_failed" || t.status === "completed" || t.status === "failed") calls.set(key, t);
  }
  const files = new Map<string, TurnTouchedFile>();
  for (const t of calls.values()) { const name = String(t.name || ""), action: TurnTouchedFile["action"] = name === "Write" ? "write" : /Edit$|Patch|Write/.test(name) ? "edit" : "read"; const f = files.get(t.path) || { path: t.path, action, adds: 0, dels: 0 }; if (action === "edit" || action === "write") f.action = action; f.adds += Number(t.adds) || 0; f.dels += Number(t.dels) || 0; files.set(t.path, f); }
  return [...files.values()].reverse();
}

/** Rebuild a per-file diff from provider-neutral persisted activity. Native transcript readers still
 * win when available, but this keeps Gemini/Cursor/Copilot/OpenCode/Cline/Qwen/Aider-style managed
 * sessions from losing their inline/file-panel diffs after reload. */
export function fileDiffFromMessages(messages: Array<{ activity?: unknown[] }>, path: string): TurnFileDiff {
  const name = path.split(/[\\/]/).pop() || path;
  const calls = new Map<string, any>(); let anonymous = 0;
  for (const message of messages) for (const raw of (Array.isArray(message.activity) ? message.activity : [])) {
    const e: any = raw, t = e?.tool || e; if (!t?.path || t.path !== path) continue;
    const key = String(t.callId || t.toolId || e.eventId || `anon:${++anonymous}`);
    const prior = calls.get(key);
    if (!prior || e.kind === "tool_completed" || e.kind === "tool_failed" || t.status === "completed" || t.status === "failed") calls.set(key, t);
  }
  const rows: TurnDiffRow[] = []; let adds = 0, dels = 0;
  for (const t of calls.values()) {
    adds += Number(t.adds) || 0; dels += Number(t.dels) || 0;
    if (Array.isArray(t.rows) && t.rows.length) {
      if (rows.length) rows.push({ t: "@", s: "-- alteração seguinte --" });
      for (const r of t.rows) if (r && typeof r.s === "string") rows.push({ t: String(r.t || " ") as TurnDiffRow["t"], s: r.s });
    }
  }
  if (rows.length) return { path, name, rows, adds, dels };
  if (adds || dels) return { path, name, adds, dels, error: "diff detalhado não publicado pelo adapter" };
  return { path, name, error: "sem diff publicado nesta sessão" };
}

export interface TurnStoredMessage {
  role: "user" | "assistant";
  text: string;
  ts: number;
  agent: string;
  speaker?: string;
  images?: string[];
  files?: Array<{ name: string; content?: string }>;
  activity?: unknown[];
  usage?: TurnUsage;
  contextManifest?: ContextManifest;
  /** Resposta que não chegou ao fim (turno cancelado). Persistida assim mesmo — ver attachPartialTurn. */
  interrupted?: boolean;
}

export interface TurnReply { text: string; activity?: unknown[]; usage?: TurnUsage; }

/** O que a IA já tinha produzido quando o turno foi interrompido. */
export interface PartialTurn { text: string; activity: unknown[]; }

/** Eventos que significam "o turno só foi ACEITO", não "a IA trabalhou". Cancelar durante esta
 *  janela é o caso legítimo de devolver a mensagem ao composer: nada foi feito ainda. */
const NO_WORK_EVENT_KINDS = new Set(["accepted", "started", "cancelled", "failed", "usage"]);

/** `true` quando o turno chegou a produzir trabalho visível (texto, raciocínio, plano, ferramenta).
 *  É o que separa "parei antes de começar" (dá para desfazer o envio) de "parei no meio de uma hora
 *  de trabalho" (o histórico PRECISA sobreviver). */
export function turnProducedWork(activity: unknown[] | undefined): boolean {
  if (!Array.isArray(activity)) return false;
  return activity.some((raw) => {
    const kind = String((raw as { kind?: unknown } | null)?.kind ?? "");
    return kind !== "" && !NO_WORK_EVENT_KINDS.has(kind);
  });
}

/** Reconstrói o texto de nível raiz já publicado. Texto de SUB-AGENTE (`parentId`) fica de fora: é
 *  raciocínio interno de outra conversa, não a resposta — a mesma regra dos adapters. */
export function partialTurnFromActivity(activity: unknown[] | undefined): PartialTurn | undefined {
  if (!turnProducedWork(activity)) return undefined;
  let text = "";
  for (const raw of activity as Array<Record<string, unknown>>) {
    if (raw?.kind !== "text_delta" || raw?.parentId) continue;
    text += String(raw.text ?? "");
  }
  return { text: text.trim(), activity: (activity as unknown[]).slice() };
}

const PARTIAL_TURN = Symbol.for("jarvis.partialTurn");

/** Pendura em um erro de turno o que a IA já havia produzido, para quem trata o erro poder
 *  PERSISTIR em vez de descartar. Antes disso, cancelar um turno jogava fora a pergunta e tudo o
 *  que a IA tinha feito — incluindo horas de trabalho já concluído. */
export function attachPartialTurn(error: unknown, activity: unknown[] | undefined): void {
  const partial = partialTurnFromActivity(activity);
  if (!partial || !error || typeof error !== "object") return;
  (error as Record<symbol, unknown>)[PARTIAL_TURN] = partial;
}

export function partialTurnOf(error: unknown): PartialTurn | undefined {
  if (!error || typeof error !== "object") return undefined;
  return (error as Record<symbol, unknown>)[PARTIAL_TURN] as PartialTurn | undefined;
}

export interface TurnCtx {
  ensure(sid: string): TurnSessionRef;
  resolveAgentName(name: string): string;
  add(sid: string, msg: TurnStoredMessage): void;
  broadcast(sid: string, msg: unknown): void;
  pushSessions(): void;
  now(): number;
  runAgentTurn(sid: string, agentName: string, agentText: string, cwd: string, opts: { model?: string; effort?: string; fastMode?: boolean; turnId?: string; permissionMode?: PermissionMode }): Promise<TurnReply>;
  buildContextManifest?(input: {
    turnId: string;
    sid: string;
    agentName: string;
    cwd: string;
    showText: string;
    agentText: string;
    actor?: ContextActor;
    images?: string[];
    files?: Array<{ name: string; content?: string }>;
  }): ContextManifest;
  recordContextManifest?(manifest: ContextManifest): void;
  speak(sid: string, replyText: string, also?: string[], voiceFlowId?: string): Promise<void>;
  checkBudget?(sid: string): { blocked: boolean; message?: string };
  seen?(turnId: string): boolean;
  /** Called only after the assistant message has been durably added to the session store. */
  afterStored?(sid: string, turnId: string): void;
  afterTurn?(sid: string): void;
  /** Resolve which AI actually runs this turn. Returns a secondary (`switched:true`) when the primary
   *  is known to be out of credit and a usable fallback exists; otherwise the primary unchanged. */
  resolveAgent?(primaryAgent: string): { agent: string; model?: string; effort?: string; switched: boolean; note?: string };
  /** A credit/limit error just hit `agent`. Record the exhaustion and return a secondary AI to retry
   *  this same turn with, or null when none is usable. */
  onLimit?(agent: string, message: string): { agent: string; model?: string; effort?: string; note?: string } | null;
  /** Ephemeral, user-facing notice (NOT an error): e.g. "primary out of credit — using the secondary". */
  notice?(sid: string, message: string): void;
}

export interface ManagedTurnInput {
  showText: string;
  agentText?: string;
  /** Optional privacy-safe text for the durable context manifest. The agent still receives
   * `agentText`; short-lived personal context can therefore remain outside Jarvis history. */
  manifestAgentText?: string;
  model?: string;
  effort?: string;
  fastMode?: boolean;
  /** Optional per-turn permission override, used by the Hub orchestrator for risky voice plans. */
  permissionMode?: PermissionMode;
  speaker?: string;
  images?: string[];
  files?: Array<{ name: string; content?: string }>;
  speak?: boolean;
  speakAlso?: string[];
  /** Optional Hub-owned voice ingress id carried through the shared TTS path. */
  voiceFlowId?: string;
  turnId?: string;
  actor?: ContextActor;
  onError(message: string, limit: boolean): void;
}

/** Reconhece erro de credito/limite na mensagem da CLI. `session limit` esta aqui porque e a
 *  redacao da Anthropic ("You've hit your session limit - resets 12:50am"): sem ela o turno caia
 *  como falha generica, sem troca para a IA secundaria e sem registro de exaustao. Os qualificadores
 *  sao enumerados de proposito — aceitar qualquer palavra antes de "limit" pegaria "time limit"
 *  (timeout) e bloquearia a IA primaria ate a meia-noite por engano. */
/** Sessoes que devem aparecer como "em progresso" para o cliente.
 *
 *  Duas fontes, e ate agora so uma era publicada: o turno normal marca a SESSAO direto; um trabalho
 *  gerenciado (Conselho, Espaco de Solucoes, Debate) e registrado pelo id da EXECUCAO e carrega a
 *  sessao junto. Como o frame `runs` transporta ids de sessao, o trabalho gerenciado simplesmente
 *  nao aparecia — a conversa ficava apagada enquanto um Conselho rodava nela.
 *
 *  Trabalho sem sessao (delegacao avulsa, que nao nasce de uma conversa) nao acende conversa
 *  nenhuma: entra como `undefined` e e ignorado aqui. */
/** Padrao de eventos por mensagem enviados na carga de historico. */
export const ACTIVITY_PAGE_DEFAULT = 40;

/** Corta o `activity` de UMA mensagem para os ultimos `cap` eventos, declarando quantos ficaram de
 *  fora em `activityOmitted`.
 *
 *  POR QUE POR MENSAGEM, e nao "so as ultimas N mensagens": medido nesta instalacao, as sessoes
 *  pesadas tem POUCAS mensagens com activity gigante — uma delas tem 20 mensagens e 11.024 eventos.
 *  Paginar por mensagem quase nao ajudaria ali (11,4 MB -> 9,3 MB), enquanto cortar dentro da
 *  mensagem leva a mesma sessao para 0,9 MB.
 *
 *  O corte e pelo FIM: os eventos recentes sao os que o cliente ainda pode receber ao vivo (e
 *  precisa deduplicar por eventId) e os que descrevem o estado final do turno. O restante volta sob
 *  demanda — nada e perdido, so nao viaja junto. */
export function trimMessageActivity<T extends { activity?: unknown }>(message: T, cap = ACTIVITY_PAGE_DEFAULT): T & { activityOmitted?: number } {
  const activity = message.activity;
  if (!Array.isArray(activity) || activity.length <= cap) return message;
  return { ...message, activity: activity.slice(-cap), activityOmitted: activity.length - cap };
}

export function mergeActiveRunSessions(turns: Iterable<string>, managed: Iterable<string | undefined>): string[] {
  const out = new Set<string>(turns);
  for (const sessionId of managed) if (sessionId) out.add(sessionId);
  return [...out];
}

export function isLimitError(message: string): boolean {
  const text = String(message || "").replace(/\s+/g, " ").trim();
  if (!text) return false;
  return /\b(rate limit|usage limit|quota|insufficient quota|credit(?:s)? (?:exhausted|limit|spent|depleted)|session limit|limit (?:reached|exceeded|hit)|(?:exceeded|reached|hit) (?:the |your )?(?:usage |rate |credit |session )?limit)\b/i.test(text);
}

export async function runManagedTurn(ctx: TurnCtx, sid: string, o: ManagedTurnInput): Promise<void> {
  if (o.turnId && ctx.seen && !ctx.seen(o.turnId)) return;
  const budget = ctx.checkBudget?.(sid);
  if (budget?.blocked) { o.onError(budget.message || "limite de custo desta sessão atingido", true); return; }
  const session = ctx.ensure(sid);
  // Decide who runs this turn: the primary unless it is known out of credit and a secondary exists.
  // A switched run uses the fallback's OWN model/effort (the requested ones targeted the primary).
  const pick = ctx.resolveAgent?.(session.agent);
  const runAgent = pick?.switched ? pick.agent : session.agent;
  const runModel = pick?.switched ? pick.model : o.model;
  const runEffort = pick?.switched ? pick.effort : o.effort;
  const runFastMode = pick?.switched ? undefined : o.fastMode;
  const agentName = ctx.resolveAgentName(runAgent);
  const turnId = o.turnId || randomUUID();
  const agentText = o.agentText ?? o.showText;
  const contextManifest = ctx.buildContextManifest?.({
    turnId, sid, agentName, cwd: session.cwd, showText: o.showText, agentText: o.manifestAgentText ?? agentText,
    actor: o.actor, images: o.images, files: o.files,
  });
  if (contextManifest) ctx.recordContextManifest?.(contextManifest);
  const userMsg: TurnStoredMessage = {
    role: "user", text: o.showText, ts: ctx.now(), agent: agentName,
    speaker: o.speaker, images: o.images, files: o.files, contextManifest,
  };
  ctx.add(sid, userMsg);
  ctx.broadcast(sid, { t: "message", message: { sessionId: sid, ...userMsg } });
  ctx.pushSessions();
  if (pick?.switched && pick.note) ctx.notice?.(sid, pick.note);

  // One attempt against a given AI, persisting the assistant message + speaking on success.
  const attempt = async (agent: string, model?: string, effort?: string, fastMode?: boolean): Promise<void> => {
    const reply = await ctx.runAgentTurn(sid, agent, agentText, session.cwd, { model, effort, fastMode, turnId, permissionMode: o.permissionMode });
    ctx.add(sid, {
      role: "assistant", text: reply.text, ts: ctx.now(), agent: ctx.resolveAgentName(agent),
      activity: reply.activity, usage: reply.usage,
    });
    ctx.pushSessions();
    ctx.afterStored?.(sid, turnId);
    ctx.afterTurn?.(sid);
    if (o.speak) await ctx.speak(sid, reply.text, o.speakAlso, o.voiceFlowId);
  };

  // Um turno que morre no meio (cancelado pela pessoa, ou derrubado por erro) ainda costuma ter
  // produzido trabalho REAL: comandos rodados, arquivos editados, texto já publicado. Guardar isso é
  // o que diferencia "parei a conversa" de "perdi a conversa" — antes, o parcial era descartado e a
  // própria pergunta era apagada logo em seguida, então o turno inteiro sumia do histórico.
  const storePartial = (error: unknown, agent: string): void => {
    const partial = partialTurnOf(error);
    if (!partial) return;
    ctx.add(sid, {
      role: "assistant", text: partial.text, ts: ctx.now(), agent: ctx.resolveAgentName(agent),
      activity: partial.activity, interrupted: true,
    });
    ctx.pushSessions();
    ctx.afterStored?.(sid, turnId);
  };

  try {
    await attempt(runAgent, runModel, runEffort, runFastMode);
  } catch (e: unknown) {
    const message = String((e as { message?: unknown } | null)?.message ?? e);
    const limit = isLimitError(message);
    // On a credit/limit error, record the exhaustion and retry ONCE with the configured secondary AI.
    if (limit && ctx.onLimit) {
      const fb = ctx.onLimit(runAgent, message);
      if (fb && fb.agent !== runAgent) {
        ctx.notice?.(sid, fb.note || `IA ${runAgent} sem crédito — refazendo com ${fb.agent}.`);
        try {
          await attempt(fb.agent, fb.model, fb.effort, undefined);
          return;
        } catch (e2: unknown) {
          const m2 = String((e2 as { message?: unknown } | null)?.message ?? e2);
          storePartial(e2, fb.agent);
          o.onError(m2, isLimitError(m2));
          return;
        }
      }
    }
    storePartial(e, runAgent);
    o.onError(message, limit);
  }
}
