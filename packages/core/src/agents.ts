/**
 * Agnostic agent layer. Adding an agent = one adapter + register it; routing never
 * changes. capabilities() is discovered from the provider/CLI surface that actually runs:
 *   - claude-code: the picker exposes Claude Code aliases only; Anthropic's Models API is used only
 *     to annotate context windows, not to dump every API model into the CLI picker.
 *   - codex: `codex debug models` (JSON catalog); efforts are PER-MODEL
 *     (supported_reasoning_levels). If live discovery fails, the picker is empty/config-only; stale
 *     ~/.codex/models_cache.json and pinned mirrors are deliberately ignored.
 * Results cache ~1h; an explicit sync busts the cache.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { platform, homedir, tmpdir } from "node:os";
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { open as openAsync, readdir as readdirAsync, access as accessAsync, stat as statAsync } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { toolFileStat } from "./native.js";
import { writeJsonAtomic } from "./persist.js";
import { childProcessEnv } from "./secret-vault.js";
import {
  LIMITED_CAPABILITIES,
  descriptorProblems,
  type AgentCapabilities,
  type AgentDescriptor,
  type AgentEvent,
  type EventSequencer,
  type CostKind,
  type ExecutionState,
  type ModelDescriptor,
  type ModelValidationResult,
  type ModelSource,
  type PermissionMode,
  type ProviderExecutionEvent,
  type SessionContinuity,
  type SupportLevel,
} from "./agent-contract.js";
import { codexChildRolloutsAsync, type CodexChildRollout } from "./codex-executions.js";
import { codexRolloutToolEvents, codexToolItemEvents } from "./codex-activity.js";
export { codexCommandActivity } from "./codex-activity.js";
import { estimateCodexCost } from "./codex-pricing.js";
import { BACKGROUND_JOB_STEERING } from "./background-jobs.js";
import { ensurePermissionBridge } from "./permission-bridge.js";
import { ensureTaskBridge } from "./task-bridge.js";
import { assistantBridgeMcpServer, CLAUDE_ASSISTANT_ALLOWED_TOOLS, codexAssistantMcpArgs, type AssistantToolsAccess } from "./tool-bridge.js";
import { browserBridgeMcpServer, codexBrowserMcpArgs, CLAUDE_BROWSER_ALLOWED_TOOLS, type BrowserToolsAccess } from "./browser-agent.js";
import { EXECUTION_ADAPTER_PROFILES, EXECUTION_ADAPTER_IDS, mapProviderExecutionFixture, type ExecutionAdapterId } from "./execution-adapters.js";

/** Effective unattended execution policy. The historical default is full access; operators can
 * opt into each provider's own sandbox/approval behavior without changing adapter code. */
/** Accept a canonical or legacy permission-mode string; return the canonical value, or undefined
 * when unrecognized. Legacy: full_access/full-access → bypass; provider_default/provider-default →
 * manual (each CLI's own "ask" default). */
export function normalizePermissionMode(value?: string): PermissionMode | undefined {
  switch (value) {
    case "manual": case "accept_edits": case "plan": case "auto": case "bypass": return value;
    case "full_access": case "full-access": return "bypass";
    case "provider_default": case "provider-default": return "manual";
    default: return undefined;
  }
}

/** Effective unattended execution policy. The historical default is full access (bypass); operators
 * opt into a provider's own approval behavior via JARVIS_AGENT_PERMISSION_MODE, and a per-turn
 * SendOpts.permissionMode (the UI picker) overrides it. */
export function agentPermissionMode(value = process.env.JARVIS_AGENT_PERMISSION_MODE): PermissionMode {
  return normalizePermissionMode(value) ?? "bypass";
}

/** The mode that actually governs a turn: an explicit per-turn choice wins, else the global default. */
export function effectivePermissionMode(opts?: SendOpts): PermissionMode {
  return normalizePermissionMode(opts?.permissionMode) ?? agentPermissionMode();
}

/** Canonical → provider argv. Pure and total: every provider maps every canonical mode to the
 * closest argv it can express. Providers that can't express an intermediate mode degrade toward the
 * MORE restrictive option (their own "ask" default), never silently to bypass; the UI only offers
 * modes in each adapter's `supportedPermissionModes`, so degradation is a safety net, not the normal
 * path. The Jarvis-managed subagent sandbox is enforced separately (managedAdapterSecurityArgs) and
 * is never routed through here. */
export function permissionArgs(agent: string, mode: PermissionMode): string[] {
  const bypass = mode === "bypass";
  switch (agent) {
    case "claude-code":
      return ["--permission-mode", ({ manual: "manual", accept_edits: "acceptEdits", plan: "plan", auto: "auto", bypass: "bypassPermissions" } as const)[mode]];
    case "codex":
      if (bypass) return ["--dangerously-bypass-approvals-and-sandbox"];
      if (mode === "plan") return ["--sandbox", "read-only"];
      if (mode === "accept_edits") return ["--sandbox", "workspace-write"];
      if (mode === "auto") return ["--ask-for-approval", "on-request"];
      return []; // manual → Codex's own default approval (asks)
    case "gemini": return bypass ? ["--yolo"] : [];
    case "cursor": return bypass ? ["--force"] : [];
    case "copilot": return bypass ? ["--yolo"] : []; // --no-ask-user stays in buildCopilotArgs
    case "opencode": return bypass ? ["--auto"] : [];
    case "cline": return ["--auto-approve", bypass ? "true" : "false"];
    case "qwen": return ["--approval-mode", bypass ? "yolo" : "default"];
    case "continue": return bypass ? ["--auto"] : [];
    case "kiro": return bypass ? ["--trust-all-tools"] : [];
    case "aider": return bypass ? ["--yes-always"] : [];
    default: return [];
  }
}

const effectiveCaps = (caps: AgentCapabilities): AgentCapabilities => ({ ...caps, permissionMode: agentPermissionMode() });
const claudeInputContext = (u: any): number | undefined => {
  if (!u) return undefined;
  const n = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  return n || undefined;
};
function cliErrorMessage(value: unknown, fallback: string): string {
  const raw = String(value || fallback).trim();
  if (!raw) return fallback;
  if (!raw.includes("\n") && raw.length <= 2_000) return raw;
  for (const line of raw.split(/\r?\n/).reverse()) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const o = JSON.parse(line);
      if (o?.type === "result" && o.result) return String(o.result).slice(0, 2_000);
      const text = o?.message?.content?.find?.((b: any) => b?.type === "text" && b.text)?.text;
      if (text) return String(text).slice(0, 2_000);
    } catch { /* keep scanning */ }
  }
  const api = raw.match(/API Error:[^\r\n]+/i)?.[0];
  return (api || raw).slice(0, 2_000);
}

/** For a file tool_use, extract the real path, +/- counts and this edit's diff rows, live. */
function fileToolStat(name: string, input: any): { path?: string; adds?: number; dels?: number; rows?: unknown[] } {
  try { return toolFileStat(name, input); } catch { return {}; }
}

/** Flatten a Claude message `content` (string | block[]) into plain text for pattern matching. */
function claudeContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b: any) => (typeof b === "string" ? b : b?.type === "text" ? String(b.text || "") : "")).join("\n");
}

// Claude subagents are ASYNC BY DEFAULT (`run_in_background` defaults to true). The Agent/Task
// tool_result then comes back in ~40ms carrying only a HANDLE ("Async agent launched successfully…
// agentId: <id>") — the subagent itself keeps running for minutes and only reports back later via a
// <task-notification>. Treating that handshake as the child's terminal state closed every background
// subagent seconds after spawn, so the Trabalhos panel showed zero active work while the chat was
// legitimately still waiting on them.
// Anchored on purpose: a SYNCHRONOUS subagent reporting on agent code could easily mention
// "agentId:" in prose, and a false positive here would leave a finished child open forever.
const CLAUDE_ASYNC_LAUNCH = /async agent launched|^\s*agentId:\s*\S+/im;

/** True when an Agent/Task tool_result is only the async launch handshake, not the subagent's result. */
export function isClaudeAsyncAgentLaunch(content: unknown): boolean {
  return CLAUDE_ASYNC_LAUNCH.test(claudeContentText(content));
}

const TASK_NOTIFICATION_STATES: Record<string, ExecutionState> = {
  completed: "succeeded", success: "succeeded", succeeded: "succeeded",
  failed: "failed", error: "failed",
  stopped: "cancelled", cancelled: "cancelled", canceled: "cancelled", killed: "cancelled",
};

/**
 * The real terminal signal for an async Claude subagent. It arrives as an injected user turn and
 * carries `<tool-use-id>`, which is exactly the providerId the spawn was registered under.
 */
export function parseClaudeTaskNotification(content: unknown): { providerId: string; state: ExecutionState; summary?: string }[] {
  const text = claudeContentText(content);
  if (!text.includes("<task-notification>")) return [];
  const out: { providerId: string; state: ExecutionState; summary?: string }[] = [];
  for (const block of text.split("<task-notification>").slice(1)) {
    const body = block.split("</task-notification>")[0] || block;
    const providerId = body.match(/<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/)?.[1];
    if (!providerId) continue; // without the tool_use id we cannot address the node — ignore it.
    const raw = (body.match(/<status>\s*([^<]*?)\s*<\/status>/)?.[1] || "").toLowerCase();
    const state = TASK_NOTIFICATION_STATES[raw];
    if (!state) continue; // unknown / non-terminal status: leave the child running rather than guess.
    const summary = body.match(/<summary>\s*([\s\S]*?)\s*<\/summary>/)?.[1];
    out.push({ providerId, state, summary: summary ? summary.slice(0, 2_000) : undefined });
  }
  return out;
}

/** O mesmo sinal terminal, mas como o `claude -p --output-format stream-json` o publica DENTRO do
 *  processo: `{"type":"system","subtype":"task_notification","tool_use_id":…,"status":"completed"}`.
 *  Medido no CLI 2.1.288 (JRV-42): nos streams medidos o aviso de subagente em segundo plano veio
 *  SÓ nesta forma — nenhuma linha `user` com `<task-notification>` —, então sem ler esta linha o nó
 *  do subagente ficava "rodando" até o fim do turno e virava `unknown` mesmo tendo terminado bem. */
export function parseClaudeSystemTaskNotification(o: any): { providerId: string; state: ExecutionState; summary?: string } | undefined {
  if (o?.type !== "system" || o.subtype !== "task_notification" || !o.tool_use_id) return undefined;
  const state = TASK_NOTIFICATION_STATES[String(o.status || "").toLowerCase()];
  if (!state) return undefined;
  return { providerId: String(o.tool_use_id), state, summary: o.summary ? String(o.summary).slice(0, 2_000) : undefined };
}

// ---------------------------------------------------------------------------
// JRV-42 — um processo `claude -p` NÃO é um turno só.
//
// Medido no CLI 2.1.288 (sessão nativa 6b84d10e, 2026-10-19, e reproduzido com haiku): quando o turno
// anterior acabou com shell/Monitor em segundo plano ainda registrado, o `--resume` seguinte começa
// processando o aviso velho ("didn't finish before the previous session ended") como um MINI-TURNO
// sem chamada de API — `system/init`, depois um `result` com `num_turns: 0`, `usage` zerado e
// `origin.kind: "task-notification"` — e só então abre um SEGUNDO `system/init` e roda o pedido real.
// Também quando um subagente em segundo plano termina, a CLI roda outro turno no mesmo processo e
// emite um `result` por turno (`result_index` 0, 1, …).
//
// Daí as três regras desta contabilidade:
//  1. `result` anuncia fim, mas uma linha de turno NOVO depois dele (init/assistant/user/stream_event)
//     desfaz o anúncio — ver StreamLineSignal. O teardown que a CLI emite depois do `result` final
//     (`system` task_updated/task_notification/background_tasks_changed) não é turno novo.
//  2. O texto e o uso valem para TODOS os turnos do processo; o último `result` dá o total.
//  3. `total_cost_usd` é ACUMULADO da sessão nativa (a CLI restaura o `cost-state` do transcript no
//     `--resume`: 0,0419 → 0,0462 na medição). O custo do turno é o total menos o restaurado.

/** Texto que a CLI injeta, com `model: "<synthetic>"`, no lugar de uma resposta que nunca houve. */
const CLAUDE_SYNTHETIC_NO_RESPONSE = "No response requested.";

/** Linha que só existe quando a CLI COMEÇOU um turno novo no mesmo processo (ver regra 1 acima). */
function isClaudeTurnStartLine(o: any): boolean {
  if (o?.type === "system") return o.subtype === "init";
  return o?.type === "assistant" || o?.type === "user" || o?.type === "stream_event";
}

const finiteNumber = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** Custo de UM turno a partir do acumulado da sessão nativa. Sem o restaurado não há como saber —
 *  devolver o acumulado como se fosse do turno é o defeito que esta função existe para matar. Total
 *  MENOR que o restaurado significa que a CLI começou do zero (não restaurou): o total é o turno. */
export function claudeTurnCost(total: unknown, restored: unknown): number | undefined {
  const t = finiteNumber(total), r = finiteNumber(restored);
  if (t === undefined || r === undefined) return undefined;
  const d = t - r;
  if (d >= -1e-9) return Math.max(0, d);
  return t;
}

/** Acumula UM processo `claude -p` linha a linha e diz a runStream quando o turno acabou. Pura: não
 *  emite eventos nem toca disco — o adaptador continua cuidando de atividade, sessão e subagentes. */
export class ClaudeTurnAccount {
  private parts: string[] = [];
  private current = "";
  private ended = false;
  private outputSum = 0;
  private sawOutput = false;
  private lastCall: any;
  private lastIteration: any;
  private lastResultText = "";
  /** Quantos `result` o processo emitiu. */
  results = 0;
  /** `total_cost_usd` do mini-turno SEM chamada de API do início do processo: é exatamente o custo
   *  que a CLI restaurou da sessão — melhor fonte possível para a base do custo do turno. */
  restoredCost?: number;
  /** `total_cost_usd` do último `result` (acumulado da sessão nativa). */
  totalCost?: number;
  /** Erro do ÚLTIMO `result` (um turno posterior que deu certo apaga o erro de um anterior). */
  error = "";
  /** Tarefas em segundo plano ainda vivas (workflow, Monitor, comando em 2º plano), pela lista que a CLI
   *  publica em `background_tasks_changed`. Com elas, o `result` NÃO é o fim do processo (ver "held"). */
  backgroundTasks = 0;

  line(o: any): StreamLineSignal {
    if (!o || typeof o !== "object") return;
    let signal: StreamLineSignal = undefined;
    if (this.ended && isClaudeTurnStartLine(o)) { this.ended = false; signal = "resumed"; }
    if (o.type === "system" && o.subtype === "background_tasks_changed") {
      const before = this.backgroundTasks;
      this.backgroundTasks = Array.isArray(o.tasks) ? o.tasks.length : 0;
      // Acabaram as tarefas depois do fim anunciado: volta o prazo normal (a CLI deve abrir o turno
      // da notificação ou sair; se não fizer nenhum dos dois, aí sim está pendurada).
      if (before > 0 && this.backgroundTasks === 0 && this.ended) signal = true;
    }
    // Cada `init` abre um turno da CLI. Com subagente em segundo plano a CLI segura os `result` e
    // solta todos juntos no fim (medido) — então a fronteira entre os textos é o `init`, não o `result`.
    if (o.type === "system" && o.subtype === "init" && this.current) { this.parts.push(this.current); this.current = ""; }
    if (o.type === "assistant" && !o.parent_tool_use_id) {
      const m = o.message || {};
      const synthetic = m.model === "<synthetic>";
      // Contexto = a ÚLTIMA chamada de API REAL do thread principal. Mensagem sintética (limite de
      // sessão, "No response requested.") vem com uso zerado e não pode apagar a leitura anterior.
      if (!synthetic && claudeInputContext(m.usage)) this.lastCall = m.usage;
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b?.type !== "text" || !b.text) continue;
        if (synthetic && String(b.text).trim() === CLAUDE_SYNTHETIC_NO_RESPONSE) continue;
        this.current += b.text;
      }
    } else if (o.type === "result") {
      const first = this.results === 0;
      this.results++;
      const total = finiteNumber(o.total_cost_usd);
      if (first && Number(o.num_turns) === 0 && total !== undefined) this.restoredCost = total;
      if (total !== undefined) this.totalCost = total;
      const out = finiteNumber(o.usage?.output_tokens);
      if (out !== undefined) { this.outputSum += out; this.sawOutput = true; }
      // `usage.iterations` traz a última chamada de API do turno (medido: bate com a última mensagem
      // do assistente). `usage` em si é a SOMA das chamadas — nunca é tamanho de contexto.
      const iterations = o.usage?.iterations;
      const lastIteration = Array.isArray(iterations) ? iterations[iterations.length - 1] : undefined;
      if (claudeInputContext(lastIteration)) this.lastIteration = lastIteration;
      if (this.current) { this.parts.push(this.current); this.current = ""; }
      if (o.result) this.lastResultText = String(o.result);
      this.error = o.is_error ? cliErrorMessage(o.result, "claude error") : "";
      this.ended = true;
      // Workflow/Monitor/comando em 2º plano: a CLI publica o `result` NA HORA e segue viva esperando
      // essas tarefas (medido 04/11: result aos 7,5 s, tarefa terminou aos 80,8 s, novo turno e saída
      // sozinha aos 83,4 s). Tratar como fim derrubava o processo 60 s depois — e o workflow junto.
      return this.backgroundTasks > 0 ? "held" : true;
    }
    return signal;
  }

  /** Texto do processo: cada turno da CLI vira um parágrafo; sem texto nenhum, cai no `result`. */
  get text(): string {
    const parts = this.current ? [...this.parts, this.current] : this.parts;
    return parts.join("\n\n") || this.lastResultText;
  }

  /** Tamanho do contexto: última chamada real; nunca a soma do turno (era o 1.967.066 do log). */
  get contextTokens(): number | undefined {
    return claudeInputContext(this.lastCall) ?? claudeInputContext(this.lastIteration);
  }

  get outputTokens(): number | undefined {
    return this.sawOutput ? this.outputSum : finiteNumber(this.lastCall?.output_tokens);
  }

  /** Custo do turno; `restoredFromTranscript` só é usado quando o processo não revelou a base. */
  turnCost(restoredFromTranscript?: number): number | undefined {
    return claudeTurnCost(this.totalCost, this.restoredCost ?? restoredFromTranscript);
  }
}

const CLAUDE_PROJECTS_DIR = process.env.JARVIS_CLAUDE_DIR || join(homedir(), ".claude", "projects");
/** Nome do diretório de projeto que o Claude Code dá a um cwd (medido: `C:\Users\…\jrv42\cwd` →
 *  `C--Users-…-jrv42-cwd`). */
export function claudeProjectDirName(cwd: string): string { return cwd.replace(/[^a-zA-Z0-9]/g, "-"); }

const COST_STATE_MARK = "\"cost-state\"";
/** Custo acumulado que a CLI vai RESTAURAR ao retomar a sessão `nativeId`: o `totalCostUSD` do último
 *  `cost-state` do transcript. A CLI só grava esse registro quando o processo sai sozinho — processo
 *  derrubado não grava, e a CLI restaura o anterior; por isso a leitura é do ÚLTIMO, onde quer que
 *  esteja, e não "da cauda". Lê de trás para frente em blocos, ASSÍNCRONO (transcript de dezenas de MB
 *  é normal aqui e leitura síncrona grande já derrubou o Hub — INC-02/03), com teto.
 *  - número: o restaurado;  - 0: arquivo lido inteiro sem `cost-state` (a CLI começa do zero);
 *  - undefined: arquivo não encontrado ou teto atingido antes de achar (base desconhecida). */
export async function claudeRestoredCostFromFile(file: string, nativeId?: string, capBytes = 32 * 1024 * 1024, chunkBytes = 1024 * 1024): Promise<number | undefined> {
  let fh: Awaited<ReturnType<typeof openAsync>> | undefined;
  try { fh = await openAsync(file, "r"); } catch { return undefined; }
  try {
    let end = (await fh.stat()).size, scanned = 0;
    let carry = Buffer.alloc(0);
    while (end > 0) {
      if (scanned >= capBytes) return undefined;
      const start = Math.max(0, end - chunkBytes);
      const chunk = Buffer.alloc(end - start);
      const { bytesRead } = await fh.read(chunk, 0, chunk.length, start);
      scanned += bytesRead;
      const buf = carry.length ? Buffer.concat([chunk.subarray(0, bytesRead), carry]) : chunk.subarray(0, bytesRead);
      // Só linhas COMPLETAS: o começo do bloco pode ser o meio de uma linha que continua no bloco
      // anterior do arquivo — ele vira `carry` e é lido junto com esse bloco na próxima volta.
      const firstNl = start === 0 ? -1 : buf.indexOf(0x0a);
      const complete = start === 0 ? buf : firstNl < 0 ? Buffer.alloc(0) : buf.subarray(firstNl + 1);
      if (complete.includes(COST_STATE_MARK)) {
        const lines = complete.toString("utf8").split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes(COST_STATE_MARK)) continue;
          try {
            const o = JSON.parse(lines[i]);
            const total = finiteNumber(o?.totalCostUSD);
            if (o?.type === "cost-state" && total !== undefined && (!nativeId || !o.sessionId || o.sessionId === nativeId)) return total;
          } catch { /* linha torta: segue procurando */ }
        }
      }
      carry = start === 0 ? Buffer.alloc(0) : firstNl < 0 ? buf : buf.subarray(0, firstNl + 1);
      end = start;
    }
    return 0;
  } catch {
    return undefined;
  } finally {
    await fh.close().catch(() => { /* já fechado */ });
  }
}

/** Ver claudeRestoredCostFromFile. Acha o transcript pelo nome que a CLI usa; se o cwd veio grafado de
 *  outro jeito, procura `<id>.jsonl` diretório a diretório (um `access` por projeto, assíncrono). */
export async function claudeRestoredCost(cwd: string, nativeId: string, projectsDir = CLAUDE_PROJECTS_DIR): Promise<number | undefined> {
  const name = `${nativeId}.jsonl`;
  let file: string | undefined = join(projectsDir, claudeProjectDirName(cwd), name);
  try { await accessAsync(file); } catch {
    file = undefined;
    try {
      for (const dir of await readdirAsync(projectsDir, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const candidate = join(projectsDir, dir.name, name);
        try { await accessAsync(candidate); file = candidate; break; } catch { /* não é aqui */ }
      }
    } catch { /* sem diretório de projetos */ }
  }
  return file ? claudeRestoredCostFromFile(file, nativeId) : undefined;
}

// one-shot prompts (search / summary / digest / voice-intent) run in this dir so their
// throwaway `claude -p` sessions land somewhere the native-session import excludes —
// otherwise every digest/summary/warmup shows up as a "ping"/"Painel de status" session.
const ONESHOT_CWD = join(homedir(), ".jarvis", "oneshot");
try { mkdirSync(ONESHOT_CWD, { recursive: true }); } catch { /* ignore */ }

export interface AgentReply {
  text: string;
  usage?: {
    costUsd?: number;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    contextTokens?: number;
    contextWindowTokens?: number;
    costKind?: CostKind;
    source?: string;
    model?: string;
    effort?: string;
    fastMode?: boolean;
    /** CLI process timing (ms), when the adapter streams: spawn->first output line ("slow to
     *  START" — CLI/MCP cold start) vs. first line->final result ("slow to WORK" — real generation/
     *  tool-loop time). Splits the turn's opaque total into a diagnosable pair. */
    spawnMs?: number;
    workMs?: number;
  };
}

/** A model + the effort levels IT supports (efforts can differ per model). */
export interface ModelInfo {
  id: string;
  label?: string;
  efforts: string[];
  defaultEffort?: string;
  context?: number; // max input tokens (context window) — for the usage gauge
  effortsVerified?: boolean;
  contextVerified?: boolean;
  selectable?: boolean;
  source?: ModelSource;
}

/** One account-limit window. `pct` is used percent; `remainingPct` is derived for clear UI copy. */
export interface UsageWindow { pct: number; remainingPct?: number; resetsAt?: string; }
/** Account-level plan usage, if the agent exposes it (Claude: /api/oauth/usage). */
export interface AgentUsage {
  fiveHour?: UsageWindow;
  sevenDay?: UsageWindow;
  extra?: Array<{ label: string } & UsageWindow>;
  label?: string;
  source?: string;
  /** Valor da última consulta que deu certo, servido porque a de agora falhou (ver `fetchedAt`). */
  stale?: boolean;
  /** Quando estes números foram lidos do provedor (ISO). */
  fetchedAt?: string;
  /** Por que não há número fresco (só com `stale`). */
  staleReason?: string;
}

/** Quanto tempo o limite do plano do Claude fica em cache. As janelas (5 h, semana) mudam devagar, e
 *  o endpoint é MUITO restrito: medido em 28/10, ~6 consultas próximas = 429 com bloqueio de 5 min. */
export const CLAUDE_USAGE_TTL_MS = 120_000;
/** Até quando um valor antigo ainda serve no lugar de "erro" (com a idade à mostra). */
export const CLAUDE_USAGE_STALE_MAX_MS = 6 * 60 * 60_000;

function usageWindowFromUsed(usedPercent: unknown, resetsAt?: string): UsageWindow | undefined {
  const raw = Number(usedPercent);
  if (!Number.isFinite(raw)) return undefined;
  const pct = Math.min(100, Math.max(0, raw));
  return { pct, remainingPct: Math.min(100, Math.max(0, 100 - pct)), resetsAt };
}

export interface AgentCaps {
  models: ModelInfo[];
  defaultModel?: string;
  autoModel?: boolean;
  modelMigrations?: Record<string, string>;
}

export interface SendOpts {
  model?: string;
  effort?: string;
  /** Per-turn permission mode chosen in the UI; overrides the global JARVIS_AGENT_PERMISSION_MODE.
   *  Canonical values; legacy strings are normalized (see normalizePermissionMode). */
  permissionMode?: PermissionMode;
  /** Request the provider's faster execution tier for this turn when the adapter supports it. */
  fastMode?: boolean;
  /** Abort the underlying agent process (user hit "parar"). Rejects the send with ABORTED. */
  signal?: AbortSignal;
  /** Provider-neutral continuity for CLIs without a safely addressable native session. The current
   * user message is not included; adapters prepend this bounded history only when they declare
   * `sessionContinuity: jarvis_history`. */
  history?: Array<{ role: "user" | "assistant"; text: string }>;
  /** Janela de contexto do modelo deste turno, em tokens, quando o catálogo publica (`ModelInfo.context`).
   *  Só os adaptadores de `sessionContinuity: jarvis_history` usam, para dimensionar o `history` acima
   *  pela janela REAL em vez do teto fixo. Ausente = teto fixo conservador (ver withManagedHistory):
   *  boa parte destes CLIs declara `autoModel` sem janela nenhuma, e inventar orçamento estoura o turno. */
  contextWindowTokens?: number;
  /** Stable Jarvis turn id used by the canonical event envelope; never forwarded to a provider. */
  turnId?: string;
  /** Fail-closed execution boundary used only by Jarvis-managed child workflows. Adapters must
   * reject this option unless they can enforce the requested workspace policy for this invocation. */
  managed?: { workspaceAccess: "read_only" | "isolated_write"; preventCommits: true };
  /** Skip loading MCP servers for this call. Set by Jarvis's internal analysis oneShots (routing,
   * summary, decision-detection…): they are pure text-in/text-out and never invoke MCP tools, so
   * paying the MCP server startup/handshake on every one is wasted latency + cost. Adapters that
   * can't honor it ignore it (best-effort). */
  noMcp?: boolean;
  /** BRW-IDE-00 F2 — ponte MCP `jarvisbrowser` deste turno (só turno do DONO numa máquina com browser).
   *  O adaptador só pluga; quem aplica os níveis é o endpoint (token morre com o turno). */
  browserTools?: BrowserToolsAccess;
  /** Ponte MCP `jarvisassistant` deste turno: ferramentas do dono na máquina do Hub (e-mail…). */
  assistantTools?: AssistantToolsAccess;
}

function codexFastModeArgs(opts?: SendOpts): string[] {
  const tier = safeIdent(process.env.JARVIS_CODEX_FAST_SERVICE_TIER) || "priority";
  return opts?.fastMode ? ["--enable", "fast_mode", "-c", `service_tier="${tier}"`] : [];
}

function usageWithFast<T extends AgentReply["usage"]>(usage: T, opts?: SendOpts): T {
  return usage && opts?.fastMode ? ({ ...usage, fastMode: true } as T) : usage;
}

type ManagedInvocation = NonNullable<SendOpts["managed"]>;

/**
 * Provider argv that enforces a Jarvis-managed child boundary. This is deliberately pure so the
 * exact security contract is testable without spawning a billable CLI. Unknown/uncertified agents
 * fail closed; the internal mock is available only when its caller explicitly enables the fixture.
 */
export function managedAdapterSecurityArgs(agent: string, managed: ManagedInvocation, allowTestMock = false): string[] {
  if (!managed || managed.preventCommits !== true || (managed.workspaceAccess !== "read_only" && managed.workspaceAccess !== "isolated_write")) {
    throw new Error(`política de execução gerenciada inválida para ${agent}`);
  }
  if (agent === "claude-code") {
    const tools = managed.workspaceAccess === "read_only"
      ? "Read,Glob,Grep,WebFetch,WebSearch"
      : "Read,Glob,Grep,Edit,Write,NotebookEdit,WebFetch,WebSearch";
    // Safe mode removes hooks/MCP/plugins; neither allowlist admits Bash, Task or Agent.
    return ["--safe-mode", "--permission-mode", "dontAsk", "--tools", tools];
  }
  if (agent === "codex") {
    if (managed.workspaceAccess !== "read_only") throw new Error("Codex gerenciado com escrita ainda não possui bloqueio de commit certificável");
    return ["--sandbox", "read-only"];
  }
  if (agent === "aider") {
    if (managed.workspaceAccess !== "isolated_write") throw new Error("Aider gerenciado não possui modo somente leitura certificado");
    return ["--no-auto-commits"];
  }
  if (agent === "mock" && allowTestMock && managed.workspaceAccess === "read_only") return [];
  throw new Error(`o adapter ${agent} ainda não possui sandbox gerenciado certificado`);
}

/** Reject stale/foreign picker values before spawning a potentially billable CLI turn. */
export function validateModelSelection(caps: AgentCaps, opts?: SendOpts): void {
  if (!opts?.model || !caps.models.length) return;
  const model = caps.models.find((m) => m.id === opts.model);
  if (!model) throw new Error(`modelo '${opts.model}' não existe no catálogo atual deste agente`);
  if (model.selectable === false) throw new Error(`modelo '${opts.model}' ainda não foi validado para seleção`);
  if (opts.effort && model.efforts.length && !model.efforts.includes(opts.effort)) throw new Error(`esforço '${opts.effort}' não é suportado por ${opts.model}`);
}

// ---------------------------------------------------------------------------
// Catalog sync. When a provider ships new models, settings that PIN a concrete model id
// (summary/voice/routines) can end up referencing an id that no longer exists — which then
// silently degrades to the provider default, or hard-throws in managed/routine/council paths
// (validateModelSelection). resolveClosestModel picks the nearest surviving model "by family"
// (shared distinctive name tokens, newest version) and reconciles the pinned effort onto the
// closest level the replacement supports. Pure + deterministic (no Date/random) so it is testable
// and never invents an id — it only ever returns something already in the fresh catalog.

/** Canonical low→high reasoning ladder, used to reconcile a pinned effort onto a model that no
 *  longer offers it. Superset of every adapter's own ladder (Claude, Codex per-model). */
const EFFORT_LADDER = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "ultracode"];
/** Distinctive lowercase name tokens of a model id, dropping pure version numbers
 *  ("gpt-5.6-sol" → ["gpt","sol"]; "5.6" is not a family token). */
const modelWords = (id: string): string[] =>
  id.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).filter((w) => !/^\d+(?:\.\d+)?$/.test(w));
/** First numeric version in an id ("gpt-5.6-sol" → 5.6), for "newest of the same family" ranking. */
const modelVersion = (id: string): number => { const m = id.toLowerCase().match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : 0; };
/** Family closeness of `cand` to `oldId`: sum of shared name tokens weighted by rarity across the
 *  catalog — a token present in every model ("gpt", "claude") counts ≈0; a unique variant ("sol") counts 1. */
function familyScore(oldId: string, cand: ModelInfo, catalog: ModelInfo[]): number {
  const want = new Set(modelWords(oldId));
  let score = 0;
  for (const w of modelWords(cand.id)) {
    if (!want.has(w)) continue;
    const df = catalog.reduce((n, m) => n + (modelWords(m.id).includes(w) ? 1 : 0), 0) || 1;
    score += 1 / df;
  }
  return score;
}
/** Reconcile a pinned effort onto a model's supported ladder: keep if offered, else the nearest
 *  level by ladder index (ties → the model's own default). Undefined effort ("auto") stays auto. */
function closestEffort(oldEffort: string | undefined, model: ModelInfo): string | undefined {
  const efforts = model.efforts || [];
  if (!oldEffort || !efforts.length) return oldEffort && efforts.includes(oldEffort) ? oldEffort : undefined;
  if (efforts.includes(oldEffort)) return oldEffort;
  const target = EFFORT_LADDER.indexOf(oldEffort);
  if (target < 0) return model.defaultEffort || efforts[0];
  let best = model.defaultEffort && efforts.includes(model.defaultEffort) ? model.defaultEffort : efforts[0];
  let bestD = Infinity;
  for (const e of efforts) {
    const idx = EFFORT_LADDER.indexOf(e); if (idx < 0) continue;
    const d = Math.abs(idx - target);
    if (d < bestD) { best = e; bestD = d; }
  }
  return best;
}

export interface ModelRemap { model?: string; effort?: string; changed: boolean; reason?: string; }

/** Keep a pinned (model, effort) if it still exists in the fresh catalog, otherwise return the
 *  closest surviving replacement by family. Leaves "auto" (no model) and an empty catalog untouched. */
export function resolveClosestModel(oldModel: string | undefined, oldEffort: string | undefined, caps: AgentCaps): ModelRemap {
  const models = (caps.models || []).filter((m) => m.selectable !== false);
  if (!oldModel) return { model: oldModel, effort: oldEffort, changed: false };
  if (!models.length) return { model: oldModel, effort: oldEffort, changed: false, reason: "catálogo vazio — mantido" };
  const migrated = caps.modelMigrations?.[oldModel];
  if (migrated) {
    const target = models.find((m) => m.id === migrated);
    if (target) {
      const effort = closestEffort(oldEffort, target);
      return { model: target.id, effort, changed: target.id !== oldModel || effort !== oldEffort, reason: `migração do catálogo: ${oldModel} → ${target.id}` };
    }
  }
  const exact = models.find((m) => m.id === oldModel);
  if (exact) {
    const effort = closestEffort(oldEffort, exact);
    return { model: exact.id, effort, changed: effort !== oldEffort, reason: effort !== oldEffort ? `esforço '${oldEffort}' → '${effort}'` : undefined };
  }
  const ranked = [...models].sort((a, b) => {
    const fs = familyScore(oldModel, b, models) - familyScore(oldModel, a, models);
    if (fs) return fs;
    return modelVersion(b.id) - modelVersion(a.id);
  });
  const hasFamilySignal = familyScore(oldModel, ranked[0], models) > 0;
  const pick = hasFamilySignal
    ? (ranked.find((m) => m.selectable !== false) || ranked[0])
    : (models.find((m) => m.id === caps.defaultModel) || ranked.find((m) => m.selectable !== false) || ranked[0]);
  const effort = closestEffort(oldEffort, pick);
  return { model: pick.id, effort, changed: true, reason: `modelo '${oldModel}' não existe mais → '${pick.id}'` };
}

/** Thrown when a run is cancelled via its AbortSignal — distinct from a real failure, so the
 *  caller can treat it as "cancelled by the user" (no error toast, no error notification). */
export const ABORTED = "__aborted__";

/** model/effort are identifiers the user picks from the agent's OWN catalog — pass them to the CLI
 *  only if they look like one. Cheap allowlist: keeps a malformed or hostile value out of the argv
 *  (defence in depth — with shell:false there is no shell to inject, but a junk value still errors). */
const safeIdent = (v?: string): string | undefined =>
  (typeof v === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(v) ? v : undefined);

/** Provider/model slugs commonly contain `/`, `:` or `@`. They are argv entries (shell:false), but
 * control characters and option-looking values are still rejected to prevent accidental flag
 * injection or malformed billable requests when a provider has no enumerable catalog. */
export function safeProviderValue(v?: string): string | undefined {
  return typeof v === "string" && !v.startsWith("-") && /^[A-Za-z0-9._:/@+-]{1,160}$/.test(v) ? v : undefined;
}

/** Gemini model ids may arrive from the API as `models/<id>`, while the CLI expects `<id>`. */
export function normalizeGeminiModel(value?: string): string | undefined {
  const raw = typeof value === "string" ? value.trim().replace(/^models\//i, "") : "";
  return safeProviderValue(raw);
}

export function geminiSettingsPath(home = homedir()): string {
  return join(home, ".gemini", "settings.json");
}

/** Read the configured Gemini CLI model without treating configuration as proof that it works. */
export function geminiConfiguredModel(settingsText?: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fromEnv = normalizeGeminiModel(env.GEMINI_MODEL);
  if (fromEnv) return fromEnv;
  const text = settingsText ?? (() => { try { return readFileSync(geminiSettingsPath(), "utf8"); } catch { return ""; } })();
  try {
    const value = JSON.parse(text);
    return normalizeGeminiModel(value?.model?.name ?? value?.model);
  } catch { return undefined; }
}

/** Credential evidence is deliberately weaker than a successful canary; the probe remains explicit. */
export function geminiAuthConfigured(home = homedir(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (String(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || "").trim()) return true;
  try {
    const value = JSON.parse(readFileSync(join(home, ".gemini", "oauth_creds.json"), "utf8"));
    return [value?.access_token, value?.refresh_token].some((token) => typeof token === "string" && token.trim().length > 0);
  } catch { /* try Vertex/ADC evidence below */ }
  const project = String(env.GOOGLE_CLOUD_PROJECT || env.DEVSHELL_PROJECT_ID || "").trim();
  const location = String(env.GOOGLE_CLOUD_LOCATION || "").trim();
  const vertex = /^(1|true|yes)$/i.test(String(env.GOOGLE_GENAI_USE_VERTEXAI || "").trim());
  const cloudShell = /^(1|true|yes)$/i.test(String(env.CLOUD_SHELL || "").trim()) || !!String(env.DEVSHELL_PROJECT_ID || "").trim();
  const configuredCredential = String(env.GOOGLE_APPLICATION_CREDENTIALS || "").trim();
  const adcCandidates = [
    configuredCredential,
    join(String(env.APPDATA || join(home, "AppData", "Roaming")), "gcloud", "application_default_credentials.json"),
    join(home, ".config", "gcloud", "application_default_credentials.json"),
  ].filter(Boolean);
  const hasAdcFile = adcCandidates.some((path) => existsSync(path));
  // Vertex can also resolve ADC from a metadata server, so an explicit project/location
  // configuration is enough to expose Gemini; the canary remains the authority for activity.
  return !!project && (cloudShell || (!!location && (vertex || hasAdcFile)));
}

/** Keep only Gemini API models that can actually generate content; embeddings/vision-only entries do not belong in the picker. */
export function parseGeminiApiModels(payload: unknown): ModelInfo[] {
  const rows = (payload as any)?.models;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const row of rows) {
    const methods = Array.isArray(row?.supportedGenerationMethods) ? row.supportedGenerationMethods : [];
    if (!methods.some((method: unknown) => String(method).toLowerCase() === "generatecontent")) continue;
    const id = normalizeGeminiModel(row?.name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const context = Number(row?.inputTokenLimit ?? row?.input_token_limit);
    out.push({
      id,
      label: typeof row?.displayName === "string" && row.displayName.trim() ? row.displayName.trim() : id,
      efforts: [],
      effortsVerified: false,
      context: Number.isFinite(context) && context > 0 ? context : undefined,
      contextVerified: Number.isFinite(context) && context > 0,
      selectable: true,
      source: "api",
    });
  }
  return out;
}

/** Headless, non-interactive canary. It uses plan approval and never inherits Jarvis bypass mode. */
export function geminiProbeArgs(model: string): string[] {
  const args = ["--output-format", "json", "--approval-mode", "plan", "--skip-trust"];
  if (model !== "auto") args.push("--model", model);
  args.push("--prompt", "Responda exatamente: OK.");
  return args;
}

export function parseGeminiProbeOutput(output: string): { text: string; activeModel?: string; error?: string } {
  const raw = String(output || "").trim();
  const objects: any[] = [];
  for (const line of raw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
    try { const parsed = JSON.parse(line); if (parsed && typeof parsed === "object") objects.push(parsed); } catch { /* one JSON object may span the whole output */ }
  }
  if (!objects.length && raw) {
    try { const parsed = JSON.parse(raw); if (parsed && typeof parsed === "object") objects.push(parsed); } catch { /* plain CLI output is handled below */ }
  }
  const errors = objects.find((value) => value?.type === "error" || (value?.error && !value?.response && !value?.result));
  if (errors) return { text: "", error: String(errors.error?.message || errors.message || errors.error || "Gemini CLI retornou erro") };
  const activeModel = objects.map((value) => normalizeGeminiModel(value?.model || value?.modelVersion || value?.stats?.model || Object.keys(value?.stats?.models || {})[0])).find(Boolean);
  for (const value of [...objects].reverse()) {
    const candidate = value?.response ?? value?.result ?? value?.text ?? value?.message?.content ?? value?.message;
    const text = textOf(candidate).trim();
    if (text) return { text, activeModel };
  }
  return raw ? { text: raw, activeModel } : { text: "", error: "Gemini CLI não devolveu uma resposta" };
}

async function fetchGeminiApiModels(apiKey: string): Promise<ModelInfo[]> {
  const found = new Map<string, ModelInfo>();
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
    url.searchParams.set("pageSize", "1000");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    timer.unref?.();
    try {
      const response = await fetch(url, { headers: { "x-goog-api-key": apiKey }, signal: controller.signal });
      if (!response.ok) throw new Error(`Gemini models.list HTTP ${response.status}`);
      const payload = await response.json();
      for (const model of parseGeminiApiModels(payload)) found.set(model.id, model);
      pageToken = typeof (payload as any)?.nextPageToken === "string" ? (payload as any).nextPageToken : "";
      if (!pageToken) break;
    } finally { clearTimeout(timer); }
  }
  return [...found.values()];
}

/** Complete Aider argv composition, kept pure to prove a managed invocation never inherits the
 * global unattended `--yes-always` switch. */
export function buildAiderInvocationArgs(messageFile: string, opts?: SendOpts, unattendedBypass = effectivePermissionMode(opts) === "bypass"): string[] {
  const args = ["--message-file", messageFile, "--no-stream", "--no-pretty"];
  if (opts?.managed) args.push(...managedAdapterSecurityArgs("aider", opts.managed));
  else if (unattendedBypass) args.push("--yes-always");
  const model = safeProviderValue(opts?.model); if (model) args.push("--model", model);
  return args;
}

/** Bounded, session-isolated continuity for CLIs that have no addressable native resume id. */
const DEFAULT_MANAGED_CONTEXT_CHARS = 16_000;
/** Chars por token, em média, para texto pt/en. Só serve para traduzir a janela do modelo em
 *  orçamento de caracteres — é estimativa, e é por isso que a fatia abaixo é conservadora. */
const CHARS_PER_TOKEN = 3.5;
/** Fatia da janela que o HISTÓRICO pode ocupar. O resto é do prompt do sistema, da mensagem atual,
 *  das definições de ferramenta e — principalmente — da RESPOSTA. Estourar a janela faz o turno
 *  falhar inteiro, então aqui se erra para o lado de sobrar. */
const HISTORY_WINDOW_SHARE = 0.35;

/**
 * Orçamento de histórico em caracteres, derivado da janela REAL do modelo quando ela é conhecida.
 *
 * Por que não é sempre derivado: os agentes que usam histórico gerenciado (aider e os adaptadores
 * genéricos) em boa parte declaram `models: []` / `autoModel`, ou seja **não publicam janela**.
 * Inventar um orçamento grande para um modelo pequeno não "aproveita melhor a janela": faz o turno
 * estourar e falhar. Sem janela conhecida, mantém-se o teto fixo histórico — conservador de propósito.
 */
export function managedHistoryBudgetChars(contextWindowTokens?: number, fallbackChars = DEFAULT_MANAGED_CONTEXT_CHARS): number {
  const floorCap = Number.isFinite(fallbackChars) && fallbackChars >= 1_000 ? Math.floor(fallbackChars) : DEFAULT_MANAGED_CONTEXT_CHARS;
  const windowTokens = Number(contextWindowTokens);
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return floorCap;
  const derived = Math.floor(windowTokens * CHARS_PER_TOKEN * HISTORY_WINDOW_SHARE);
  // Nunca ENCOLHE abaixo do teto fixo por causa de uma janela minúscula mal reportada, e nunca deixa
  // de crescer quando a janela é de verdade grande (16k chars numa janela de 258k tokens usava ~6%).
  return Math.max(floorCap, derived);
}

export function withManagedHistory(
  text: string,
  history?: SendOpts["history"],
  opts?: number | { maxChars?: number; contextWindowTokens?: number },
): string {
  if (!history?.length) return text;
  const envChars = Number(process.env.JARVIS_MANAGED_CONTEXT_CHARS) || DEFAULT_MANAGED_CONTEXT_CHARS;
  // Forma numérica preservada: já havia chamador/teste passando o teto direto.
  const explicit = typeof opts === "number" ? opts : opts?.maxChars;
  const cap = explicit !== undefined
    ? (Number.isFinite(explicit) && explicit >= 1_000 ? Math.floor(explicit) : DEFAULT_MANAGED_CONTEXT_CHARS)
    : managedHistoryBudgetChars(typeof opts === "number" ? undefined : opts?.contextWindowTokens, envChars);
  const rows = history
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
    .map((m) => `${m.role === "user" ? "Usuário" : "Assistente"}: ${m.text.trim()}`);
  const selected: string[] = [];
  let used = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (used + row.length + 2 > cap) break;
    selected.unshift(row); used += row.length + 2;
  }
  if (!selected.length) return text;
  // Turno cortado tem de APARECER. Antes o histórico era truncado em silêncio: o modelo recebia um
  // começo de conversa que não era o começo, sem nenhuma pista de que faltava coisa, e respondia como
  // se aquilo fosse tudo. Dizer "faltam N turnos" é barato e muda a resposta — ele passa a pedir o
  // que falta em vez de preencher a lacuna com suposição.
  const omitted = rows.length - selected.length;
  const header = omitted > 0
    ? `Contexto anterior desta conversa Jarvis (não repita respostas já dadas). ATENÇÃO: os ${omitted} turno(s) mais antigos foram omitidos por limite de contexto — se precisar deles, peça em vez de supor:`
    : "Contexto anterior desta conversa Jarvis (não repita respostas já dadas):";
  return `${header}\n${selected.join("\n\n")}\n\nMensagem atual do usuário:\n${text}`;
}

/** Kill a spawned process AND its children. On Windows a shell:true spawn wraps the real CLI in
 *  cmd.exe, and killing only the wrapper orphans the agent (it keeps running, and keeps costing) —
 *  taskkill /T takes the whole tree. Elsewhere a plain kill is enough. */
function killTree(p: { pid?: number; kill: (s?: NodeJS.Signals) => boolean }): void {
  try {
    if (platform() === "win32" && p.pid) spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true });
    else p.kill("SIGTERM");
  } catch { /* already gone */ }
}
/** Wire an AbortSignal to a child: kill the tree on abort, and clean up the listener on close.
 *  Returns a fn that reports whether the run ended because it was aborted. */
function wireAbort(p: { pid?: number; kill: (s?: NodeJS.Signals) => boolean }, signal?: AbortSignal): () => boolean {
  if (!signal) return () => false;
  if (signal.aborted) { killTree(p); return () => true; }
  const onAbort = () => killTree(p);
  signal.addEventListener("abort", onAbort, { once: true });
  return () => { signal.removeEventListener("abort", onAbort); return signal.aborted; };
}

/** Live activity while an agent works (for the streaming UI). */
export interface StreamEvent {
  kind: "text" | "tool" | "thinking" | "plan";
  text?: string; // for kind:"text" — a chunk of the reply
  name?: string; // for kind:"tool" — the tool name (Bash, Edit, Read…)
  summary?: string; // for kind:"tool" — a human one-liner (e.g. "Editando foo.ts")
  detail?: string; // for kind:"tool" — the FULL command/args (untruncated), shown when the row is expanded
  argsKey?: string; // for kind:"tool" — hash of name + full args, equal only for the very same call
  toolId?: string; parentId?: string; // sub-agent linkage (Task/Agent → its nested tools)
  path?: string; adds?: number; dels?: number; rows?: any[]; // file tools: touched path + diff
  status?: "started" | "completed" | "failed";
  error?: string;
  providerEvent?: string;
}
export type ProviderProgressEvent = StreamEvent | ProviderExecutionEvent;
export type OnEvent = (ev: ProviderProgressEvent) => void;
export function isProviderExecutionEvent(ev: ProviderProgressEvent): ev is ProviderExecutionEvent { return ev.kind.startsWith("execution_"); }

export interface AgentEventBridge {
  accepted(): AgentEvent;
  started(): AgentEvent;
  provider(ev: StreamEvent): AgentEvent;
  usage(usage: NonNullable<AgentReply["usage"]>): AgentEvent;
  completed(text: string): AgentEvent;
  failed(message: string, errorCode?: string): AgentEvent;
  cancelled(reason?: string): AgentEvent;
}

/** Single provider-progress → canonical-event boundary used by both Hub and Runner. */
/** Teto de tamanho para o `error` de uma ferramenta que falhou.
 *
 *  POR QUE: esse campo era o UNICO da atividade sem limite, e vai inline na mensagem da sessao —
 *  ou seja, viaja para o cliente toda vez que o historico carrega. Medido numa instalacao real: um
 *  unico `tool_failed` com 1,14 MB, 26 deles somando 3,96 MB numa mensagem de 4,31 MB, numa sessao
 *  de 18,1 MB com apenas 21 mensagens. `detail` e `summary` ja saem cortados na origem; este nao.
 *
 *  Corta o MEIO, nao a cauda: o comeco traz o tipo do erro e a cauda costuma trazer a causa real
 *  (a ultima linha do stack, a mensagem do processo). Guardar so o inicio jogaria fora justamente o
 *  que se procura ao abrir um erro. */
export const TOOL_ERROR_MAX_CHARS = 8_000;
const TOOL_ERROR_HEAD = 5_000;
const TOOL_ERROR_TAIL = 2_500;

export function boundToolError(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value);
  if (text.length <= TOOL_ERROR_MAX_CHARS) return text;
  const omitidos = text.length - TOOL_ERROR_HEAD - TOOL_ERROR_TAIL;
  return `${text.slice(0, TOOL_ERROR_HEAD)}\n\n[... ${omitidos} caracteres omitidos pelo Jarvis: erro de ferramenta acima de ${TOOL_ERROR_MAX_CHARS} caracteres ...]\n\n${text.slice(-TOOL_ERROR_TAIL)}`;
}

export function createAgentEventBridge(turnId: string, sequencer: EventSequencer): AgentEventBridge {
  let anonymousTool = 0;
  const tool = (ev: StreamEvent) => ({
    callId: ev.toolId || `${turnId}:tool:${++anonymousTool}`,
    name: ev.name || "Tool",
    summary: ev.summary || ev.name || "Ferramenta",
    detail: ev.detail, argsKey: ev.argsKey,
    status: ev.status || "started" as const,
    parentId: ev.parentId, path: ev.path, adds: ev.adds, dels: ev.dels, rows: ev.rows,
    // Unico campo da atividade sem teto ate aqui — e o que mais pesa no historico. Ver boundToolError.
    error: boundToolError(ev.error),
  });
  return {
    accepted: () => sequencer.next("accepted"),
    started: () => sequencer.next("started"),
    provider: (ev) => {
      if (ev.kind === "text") return sequencer.next("text_delta", { text: ev.text || "", providerEvent: ev.providerEvent, parentId: ev.parentId });
      if (ev.kind === "thinking") return sequencer.next("thinking", { text: ev.text, providerEvent: ev.providerEvent, parentId: ev.parentId });
      if (ev.kind === "plan") return sequencer.next("plan", { text: ev.text, providerEvent: ev.providerEvent, parentId: ev.parentId });
      const t = tool(ev), kind = t.status === "failed" ? "tool_failed" : t.status === "completed" ? "tool_completed" : "tool_started";
      return sequencer.next(kind, { tool: t, providerEvent: ev.providerEvent, parentId: ev.parentId });
    },
    usage: (usage) => sequencer.next("usage", { usage: { ...usage, costKind: usage.costKind || "unavailable", source: usage.source || "provider did not identify usage source" } }),
    completed: (text) => sequencer.next("completed", { text }),
    failed: (message, errorCode) => sequencer.next("failed", { text: message, errorCode }),
    cancelled: (reason) => sequencer.next("cancelled", { text: reason }),
  };
}

export interface AgentAdapter {
  readonly name: string;
  capabilities(): Promise<AgentCaps>;
  available(): Promise<boolean>;
  send(sessionId: string, text: string, cwd: string, opts?: SendOpts, onEvent?: OnEvent): Promise<AgentReply>;
  /** Stateless one-off prompt (no session, no context) — used by cross-session search. */
  oneShot?(text: string, opts?: SendOpts): Promise<AgentReply>;
  /** The underlying native session id (e.g. the real claude session), if bound. */
  nativeSessionId?(sessionId: string): string | undefined;
  /** Entrega `text` ao turno que ESTÁ rodando nesta sessão, sem interrompê-lo (a IA lê na próxima
   *  pausa entre ferramentas). false = não há turno aceitando mensagem agora — quem chamou segue o
   *  caminho de sempre (fila ou interromper e juntar). */
  inject?(sessionId: string, text: string): boolean;
  /** Synchronous declaration used by per-turn context manifests. */
  sessionContinuity?(): SessionContinuity;
  /** Persisted managed->native bindings, used to detect accidental shared provider threads. */
  nativeSessionBindings?(): Array<[managedSessionId: string, nativeSessionId: string]>;
  /** Forget a session's native binding (on delete), so a reused id won't resume it. */
  forgetSession?(sessionId: string): void;
  /** Account plan usage (5h / weekly windows), if the agent exposes it. */
  usage?(): Promise<AgentUsage | null>;
  /** Versioned support/capability snapshot. Legacy adapters without it are always limited. */
  descriptor?(): Promise<AgentDescriptor>;
  /** Drop any cached model catalog so the next capabilities() re-discovers models live. Adapters
   *  without a capabilities cache can omit this. Used by the "sincronizar modelos" flow. */
  invalidateCapabilities?(): void;
  /** Explicitly validate a provider model with a short, provider-side canary on this machine. */
  validateModel?(model?: string): Promise<ModelValidationResult>;
}

export interface NativeSessionCollision {
  nativeSessionId: string;
  managedSessionIds: string[];
}

export function findNativeSessionCollisions(bindings: Iterable<[string, string]>): NativeSessionCollision[] {
  const owners = new Map<string, string[]>();
  for (const [managedId, nativeId] of bindings) {
    if (!managedId || !nativeId) continue;
    const list = owners.get(nativeId) || [];
    list.push(managedId);
    owners.set(nativeId, list);
  }
  return [...owners.entries()]
    .filter(([, managedSessionIds]) => new Set(managedSessionIds).size > 1)
    .map(([nativeSessionId, managedSessionIds]) => ({ nativeSessionId, managedSessionIds: [...new Set(managedSessionIds)].sort() }));
}

export function assertNativeSessionBinding(bindings: Iterable<[string, string]>, managedSessionId: string, nativeSessionId: string): void {
  const conflict = [...bindings].find(([owner, native]) => native === nativeSessionId && owner !== managedSessionId);
  if (conflict) throw new Error(`colisão de sessão nativa: ${nativeSessionId} já pertence à sessão Jarvis ${conflict[0]}`);
}

export type AgentRegistryDescription = Array<
  { name: string; modelControl?: AgentCapabilities["modelControl"] }
  & AgentCaps
  & Partial<Pick<AgentDescriptor, "label" | "support" | "reason" | "cli" | "capabilities" | "execution" | "discoveredAt">>
>;

export class AgentRegistry {
  private byName = new Map<string, AgentAdapter>();
  private describeCache?: { at: number; value: AgentRegistryDescription };
  private describeRefresh?: Promise<AgentRegistryDescription>;
  constructor(private defaultName: string) {}
  register(a: AgentAdapter): this {
    this.byName.set(a.name, a);
    return this;
  }
  get(name?: string): AgentAdapter {
    const selected = name || this.defaultName;
    const a = this.byName.get(selected);
    if (!a) throw new Error(`agente não registrado: '${selected}'`);
    return a;
  }
  has(name: string): boolean { return this.byName.has(name); }
  names(): string[] {
    return [...this.byName.keys()];
  }
  /** Agent used for cross-session search reasoning (JARVIS_SEARCH_AGENT, else claude-code, else default). */
  searchAgent(): AgentAdapter {
    const pref = process.env.JARVIS_SEARCH_AGENT;
    if (pref && this.byName.has(pref)) return this.byName.get(pref)!;
    return this.byName.get("claude-code") || this.get();
  }
  private async computeDescribe(): Promise<AgentRegistryDescription> {
    return Promise.all([...this.byName.values()].map(async (a) => {
      const caps = await a.capabilities();
      if (!a.descriptor) return { name: a.name, ...caps, support: "limited" as const, reason: "adapter sem descriptor canônico" };
      const d = await a.descriptor();
      const problems = descriptorProblems(d);
      return { name: a.name, ...caps, modelControl: d.capabilities.modelControl, label: d.label, support: problems.length ? "limited" as const : d.support, reason: problems.length ? `descriptor inválido: ${problems.join("; ")}` : d.reason, cli: d.cli, capabilities: d.capabilities, execution: d.execution, discoveredAt: d.discoveredAt };
    }));
  }

  private async refreshDescribeCache(): Promise<AgentRegistryDescription> {
    if (this.describeRefresh) return this.describeRefresh;
    this.describeRefresh = this.computeDescribe()
      .then((value) => {
        this.describeCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => { this.describeRefresh = undefined; });
    return this.describeRefresh;
  }

  /** Backward-compatible UI catalog enriched with the canonical descriptor.
   *  Cached stale-while-revalidate: UI reads stay fast, while stale catalogs are rechecked in the
   *  background. Use refresh() for an explicit blocking revalidation. */
  async describe(): Promise<AgentRegistryDescription> {
    const now = Date.now();
    const freshMs = Math.max(5_000, Number(process.env.JARVIS_AGENT_CATALOG_FRESH_MS || 10 * 60_000));
    const staleMs = Math.max(freshMs, Number(process.env.JARVIS_AGENT_CATALOG_STALE_MS || 60 * 60_000));
    if (this.describeCache) {
      const age = now - this.describeCache.at;
      if (age < freshMs) return this.describeCache.value;
      if (age < staleMs) {
        void this.refreshDescribeCache().catch(() => { /* keep stale cache */ });
        return this.describeCache.value;
      }
    }
    return this.refreshDescribeCache();
  }

  /** Synchronous non-blocking catalog for UI boot. It returns the last validated catalog when present,
   *  otherwise a minimal selectable skeleton and warms the real catalog in the background. */
  describeSnapshot(): AgentRegistryDescription {
    if (this.describeCache) return this.describeCache.value;
    void this.refreshDescribeCache().catch(() => { /* snapshot remains minimal */ });
    return this.names().map((name) => ({
      name,
      models: [],
      autoModel: true,
      support: "unverified" as const,
      reason: "catálogo carregando em segundo plano",
    }));
  }
  /** Bust every adapter's cached model catalog, then re-discover live. Returns the fresh UI catalog
   *  with `preferred` (the user's current agent) first, so the client can update it before the rest. */
  async refresh(preferred?: string): Promise<Awaited<ReturnType<AgentRegistry["describe"]>>> {
    for (const a of this.byName.values()) a.invalidateCapabilities?.();
    this.describeCache = undefined;
    const desc = await this.refreshDescribeCache();
    return preferred ? [...desc].sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred)) : desc;
  }
  setDefault(name: string): void {
    if (this.byName.has(name)) this.defaultName = name;
  }
  get default(): string {
    return this.defaultName;
  }
  nativeBindingCollisions(): Array<NativeSessionCollision & { agent: string }> {
    return [...this.byName.values()].flatMap((adapter) =>
      findNativeSessionCollisions(adapter.nativeSessionBindings?.() || []).map((collision) => ({ agent: adapter.name, ...collision }))
    );
  }
}

// ---------------------------------------------------------------------------

async function mockOwnerToolCall(access?: AssistantToolsAccess): Promise<string> {
  if (!access) return "nenhuma";
  const res = await fetch(access.url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${access.token}` }, body: JSON.stringify({ op: "call", tool: "screen_windows", args: {} }) });
  return `aberta: ${((await res.json()) as { content?: Array<{ text?: string }> }).content?.[0]?.text}`;
}
export class MockAgentAdapter implements AgentAdapter {
  readonly name = "mock";
  sessionContinuity(): SessionContinuity { return "jarvis_history"; }
  async capabilities(): Promise<AgentCaps> {
    return { models: [] };
  }
  async available(): Promise<boolean> {
    return process.env.JARVIS_ENABLE_MOCK === "1" || process.env.NODE_ENV === "test";
  }
  async send(_sid: string, text: string, cwd = process.cwd(), opts?: SendOpts, onEvent?: OnEvent): Promise<AgentReply> {
    if (opts?.managed) managedAdapterSecurityArgs(this.name, opts.managed, process.env.JARVIS_ENABLE_MOCK === "1");
    let reply = text.includes("[fixture:decision]")
      ? "Qual caminho seguir? [fixture:decision]"
      : `Recebi: "${text}". (agente mock — Hub/chat/voz OK.)`;
    // O que este turno recebeu do Hub: o modo e a ponte com as ferramentas do dono (chamada de verdade).
    if (text.includes("[fixture:owner-tool]")) reply += ` modo=${opts?.permissionMode || "padrão"} ponte=${await mockOwnerToolCall(opts?.assistantTools)}`;
    const replayFixture = text.includes("[fixture:replay]") || text.includes("[fixture:replay-long]");
    if (replayFixture) {
      const path = join(cwd, "fixture-replay.ts");
      onEvent?.({ kind: "thinking", text: "Preparando replay durável" });
      onEvent?.({ kind: "tool", name: "Read", summary: "Lendo fixture-replay.ts (parte 1)", toolId: "replay-read-1", path, status: "started" });
      onEvent?.({ kind: "tool", name: "Read", summary: "Lendo fixture-replay.ts (parte 2)", toolId: "replay-read-2", path, status: "started" });
    }
    if (text.includes("[fixture:slow]") || replayFixture) {
      await new Promise<void>((resolve, reject) => {
        if (opts?.signal?.aborted) { reject(new Error(ABORTED)); return; }
        const timer = setTimeout(resolve, text.includes("[fixture:replay-long]") ? 15_000 : 5_000);
        opts?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new Error(ABORTED)); }, { once: true });
      });
    }
    if (text.includes("[fixture:child]")) {
      onEvent?.({ kind: "execution_spawn", providerId: "mock-child-1", node: { title: "Subprocesso fixture", role: "auditor", kind: "agent" } });
      onEvent?.({ kind: "execution_activity", providerId: "mock-child-1", event: { kind: "thinking", text: "Analisando fixture", providerEvent: "mock.child.thinking" } });
      onEvent?.({ kind: "execution_activity", providerId: "mock-child-1", event: { kind: "tool", name: "Read", summary: "Lendo fixture", toolId: "mock-child-tool-1", status: "completed", providerEvent: "mock.child.tool" } });
      onEvent?.({ kind: "execution_activity", providerId: "mock-child-1", event: { kind: "text", text: "Resultado publicado do subprocesso", providerEvent: "mock.child.text" } });
      onEvent?.({ kind: "execution_state", providerId: "mock-child-1", state: "succeeded", summary: "Fixture concluída" });
    }
    onEvent?.({ kind: "thinking" });
    onEvent?.({ kind: "tool", name: "FixtureTool", summary: "Validando fluxo de progresso", toolId: "mock-tool-1" });
    onEvent?.({ kind: "text", text: reply });
    return { text: reply, usage: { inputTokens: 1, outputTokens: 1, costKind: "tokens_only", source: "mock fixture" } };
  }
  async oneShot(text = ""): Promise<AgentReply> {
    if (text.includes("[fixture:stage]")) {
      return { text: '{"draft":"refino remoto confirmado","say":"","needsUpgrade":false,"reason":""}' };
    }
    if (text.includes("[fixture:decision]")) {
      return { text: '{"questions":[{"header":"Escopo","question":"Qual caminho seguir?","multi":false,"options":[{"label":"Continuar","desc":"Executa o próximo passo."}]}]}' };
    }
    return { text: '{"answer":"(busca mock — defina JARVIS_SEARCH_AGENT=claude-code para busca real)","matches":[],"action":null}' };
  }
  async descriptor(): Promise<AgentDescriptor> {
    return makeDescriptor({ id: this.name, label: "Mock (testes)", command: "internal", support: "limited", reason: "adapter interno de testes; não é uma IA de produção", capabilities: { ...LIMITED_CAPABILITIES, stream: "delta", tools: true, thinking: true, usage: true, remote: true, toolLifecycle: "full", sessionContinuity: "jarvis_history" }, caps: await this.capabilities() });
  }
}

/** Linha de entrada do `claude --input-format stream-json`: uma mensagem do usuário. */
export function claudeUserLine(text: string): string {
  return JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }) + "\n";
}
/** Turno com entrada viva? Desligável (JARVIS_CLAUDE_MIDTURN=0). Comando "/..." segue como texto puro:
 *  o tratamento de comandos e skills pela entrada JSON não foi verificado. */
export function claudeMidTurnInput(text: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.JARVIS_CLAUDE_MIDTURN !== "0" && !text.trimStart().startsWith("/");
}

/** Token OAuth do Claude Code. O CLI regrava o arquivo ao renovar o token: lido no meio da escrita, o
 *  JSON vem cortado — uma segunda leitura logo depois pega o arquivo inteiro. */
async function readClaudeOauthToken(): Promise<string | undefined> {
  const file = join(homedir(), ".claude", ".credentials.json");
  for (let attempt = 0; ; attempt++) {
    try { return JSON.parse(readFileSync(file, "utf8"))?.claudeAiOauth?.accessToken; }
    catch (e) {
      if (attempt >= 2 || (e as NodeJS.ErrnoException)?.code === "ENOENT") throw new Error(`claude: não consegui ler ~/.claude/.credentials.json — ${String((e as Error)?.message || e)}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  }
}

/** Native Claude Code, headless. Requires `claude` logged in. */
export class ClaudeCodeAdapter implements AgentAdapter {
  readonly name = "claude-code";
  // jarvis sessionId -> real claude session_id. Persisted so a UI-created session keeps
  // resuming the SAME underlying claude session across Hub restarts (no orphans; and it
  // shows up under `claude --resume`).
  private sessionsFile = join(homedir(), ".jarvis", "claude-sessions.json");
  private sessions = this.loadSessions();
  /** Turnos rodando que ainda aceitam mensagem (entrada aberta até o primeiro `result`). */
  private live = new Map<string, LiveInput>();
  /** Fala nova do dono entra no turno em andamento (VOZ-01 "A"): ver claudeMidTurnInput. */
  inject(sessionId: string, text: string): boolean {
    const input = this.live.get(sessionId);
    if (!input || !text.trim()) return false;
    try { input.write(claudeUserLine(text)); return true; } catch { return false; }
  }
  private loadSessions(): Map<string, string> {
    try { return new Map(Object.entries(JSON.parse(readFileSync(this.sessionsFile, "utf8")))); } catch { return new Map(); }
  }
  private saveSessions(): void {
    try { writeJsonAtomic(this.sessionsFile, Object.fromEntries(this.sessions)); } catch { /* ignore */ }
  }
  nativeSessionId(sessionId: string): string | undefined {
    return this.sessions.get(sessionId);
  }
  sessionContinuity(): SessionContinuity { return "native_id"; }
  nativeSessionBindings(): Array<[string, string]> { return [...this.sessions.entries()]; }
  private bindSession(sessionId: string, nativeSessionId: string): void {
    assertNativeSessionBinding(this.sessions, sessionId, nativeSessionId);
    if (this.sessions.get(sessionId) === nativeSessionId) return;
    this.sessions.set(sessionId, nativeSessionId);
    this.saveSessions();
  }
  forgetSession(sessionId: string): void {
    if (this.sessions.delete(sessionId)) this.saveSessions();
  }
  private usageCache?: { at: number; data: AgentUsage | null };
  /** Plan usage (5h / weekly windows) from the Claude OAuth usage endpoint. Cached ~30s. */
  /** Última consulta boa, para servir no lugar de "erro" quando o provedor recusa (429, rede). */
  private usageLastGood?: { at: number; data: AgentUsage };
  /** O provedor mandou esperar (429 + retry-after): até aqui, nem tenta — cada tentativa estende o bloqueio. */
  private usageBlockedUntil = 0;
  /** Vários aparelhos abrindo o painel juntos fazem UMA consulta. */
  private usageInflight?: Promise<AgentUsage | null>;

  async usage(): Promise<AgentUsage | null> {
    if (this.usageCache && Date.now() - this.usageCache.at < CLAUDE_USAGE_TTL_MS) return this.usageCache.data;
    if (!this.usageInflight) this.usageInflight = this.fetchUsage().finally(() => { this.usageInflight = undefined; });
    return this.usageInflight;
  }

  /** Falhou agora: devolve o último valor bom (marcado `stale`, com a idade) ou repassa o erro. */
  private usageStaleOr(error: Error): AgentUsage {
    const good = this.usageLastGood;
    if (good && Date.now() - good.at < CLAUDE_USAGE_STALE_MAX_MS) return { ...good.data, stale: true, fetchedAt: new Date(good.at).toISOString(), staleReason: error.message };
    throw error;
  }

  private async fetchUsage(): Promise<AgentUsage | null> {
    if (Date.now() < this.usageBlockedUntil) {
      const min = Math.max(1, Math.ceil((this.usageBlockedUntil - Date.now()) / 60_000));
      return this.usageStaleOr(new Error(`claude: o provedor limitou as consultas de limites — nova tentativa em ${min} min`));
    }
    try { return await this.fetchUsageNow(); }
    catch (e: any) { return this.usageStaleOr(e instanceof Error ? e : new Error(String(e))); }
  }

  private async fetchUsageNow(): Promise<AgentUsage | null> {
    // Falha NÃO é cacheada e NÃO vira `null` silencioso: quem chama distingue "o provedor respondeu
    // e não tem limite a informar" de "não consegui perguntar". Engolir os dois no mesmo `null`
    // fazia o painel afirmar "nenhum limite foi reportado pelo provedor" quando a verdade era um
    // token vencido, uma rede fora ou — medido nesta máquina — um proxy de TLS com certificado
    // auto-assinado. A mensagem errada mandava procurar o problema no lugar errado.
    let data: AgentUsage | null = null;
    const token = await readClaudeOauthToken();
    if (!token) throw new Error("claude: sem token OAuth em ~/.claude/.credentials.json (faça login no Claude Code)");
    let res: Response;
    try {
      res = await fetch("https://api.anthropic.com/api/oauth/usage", {
        headers: { authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "oauth-2025-04-20" },
      });
    } catch (e: any) {
      // `fetch failed` sozinho não diz nada; a causa (DNS, TLS, recusa) é que orienta o conserto.
      throw new Error(`claude: falha ao consultar limites — ${String(e?.cause?.message || e?.message || e)}`);
    }
    if (res.status === 429) {
      // Bloqueio do provedor (medido: retry-after=300). Respeitar evita estender o bloqueio a cada abertura do painel.
      const after = Number(res.headers.get("retry-after"));
      this.usageBlockedUntil = Date.now() + Math.min(30 * 60_000, (Number.isFinite(after) && after > 0 ? after : 300) * 1000);
      throw new Error(`claude: o provedor limitou as consultas de limites — nova tentativa em ${Math.ceil((this.usageBlockedUntil - Date.now()) / 60_000)} min`);
    }
    if (res.status === 401) throw new Error("claude: token do Claude vencido — renova sozinho no próximo uso do Claude Code");
    if (!res.ok) throw new Error(`claude: provedor respondeu ${res.status} ao consultar limites`);
    const j: any = await res.json();
    const win = (w: any): UsageWindow | undefined => w ? usageWindowFromUsed(w.utilization, w.resets_at) : undefined;
    data = { fiveHour: win(j.five_hour), sevenDay: win(j.seven_day) };
    const extra: Array<{ label: string } & UsageWindow> = [];
    for (const [k, label] of [["seven_day_opus", "Semanal · Opus"], ["seven_day_sonnet", "Semanal · Sonnet"]] as const) { const w = win(j[k]); if (w) extra.push({ label, ...w }); }
    if (extra.length) data.extra = extra;
    // Resposta válida porém sem nenhuma janela é ausência de informação, não "plano zerado".
    if (!data.fiveHour && !data.sevenDay && !data.extra?.length) data = null;
    this.usageCache = { at: Date.now(), data };
    if (data) this.usageLastGood = { at: Date.now(), data };
    return data;
  }
  private capsCache?: { at: number; caps: AgentCaps };
  private bin =
    existsSync(join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude"))
      ? join(homedir(), ".local", "bin", process.platform === "win32" ? "claude.exe" : "claude")
      : "claude";

  async capabilities(): Promise<AgentCaps> {
    if (this.capsCache && Date.now() - this.capsCache.at < 3_600_000) return this.capsCache.caps;
    // --effort ladder (low..max) + Claude-Code "ultracode" pseudo-level.
    const efforts = ["low", "medium", "high", "xhigh", "max", "ultracode"];
    const aliases = ["fable", "opus", "sonnet", "haiku"];
    const aliasModels = (contextByAlias: Record<string, number | undefined> = {}): ModelInfo[] =>
      aliases.map((id) => ({
        id,
        label: id,
        efforts,
        defaultEffort: "high",
        context: contextByAlias[id],
        effortsVerified: false,
        contextVerified: Number.isFinite(contextByAlias[id]),
        source: "cli" as const,
      }));
    let models: ModelInfo[] = aliasModels();
    try {
      const token = JSON.parse(readFileSync(join(homedir(), ".claude", ".credentials.json"), "utf8"))?.claudeAiOauth?.accessToken;
      if (!token) throw new Error("no token");
      const res = await fetch("https://api.anthropic.com/v1/models?limit=1000", {
        headers: { authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "anthropic-beta": "oauth-2025-04-20" },
      });
      const json: any = await res.json();
      const apiModels: ModelInfo[] = (json?.data || []).map((m: any) => ({ id: m.id, label: m.display_name, efforts, defaultEffort: "high", context: m.max_input_tokens, effortsVerified: false, contextVerified: Number.isFinite(m.max_input_tokens), source: "api" as const }));
      const famCtx = (fam: string) => {
        const c = apiModels.filter((m) => m.id.includes(fam)).map((m) => m.context || 0);
        return c.length ? Math.max(...c) : undefined;
      };
      models = aliasModels(Object.fromEntries(aliases.map((id) => [id, famCtx(id)])));
    } catch { /* keep the CLI alias catalog without API annotations */ }
    const configured = safeIdent(process.env.ANTHROPIC_MODEL);
    if (configured && !models.some((m) => m.id === configured)) {
      models.unshift({ id: configured, label: configured, efforts, defaultEffort: "high", effortsVerified: false, contextVerified: false, source: "config" });
    }
    const caps: AgentCaps = { models, defaultModel: configured || "opus" };
    this.capsCache = { at: Date.now(), caps };
    return caps;
  }
  invalidateCapabilities(): void { this.capsCache = undefined; }

  async available(): Promise<boolean> {
    try {
      const r = await runRaw(this.bin, ["--version"], homedir(), "");
      const token = JSON.parse(readFileSync(join(homedir(), ".claude", ".credentials.json"), "utf8"))?.claudeAiOauth?.accessToken;
      return r.code === 0 && !!token;
    } catch {
      return false;
    }
  }

  async descriptor(): Promise<AgentDescriptor> {
    const caps = await this.capabilities();
    const version = await cliVersion(this.bin);
    const installed = !!version;
    let authenticated = false;
    try { authenticated = !!JSON.parse(readFileSync(join(homedir(), ".claude", ".credentials.json"), "utf8"))?.claudeAiOauth?.accessToken; } catch { /* no credentials */ }
    const support: SupportLevel = !installed ? "not_installed" : !authenticated ? "unauthenticated" : "complete";
    return makeDescriptor({
      id: this.name, label: "Claude Code", command: this.bin, version, support,
      reason: support === "not_installed" ? "CLI claude não encontrado" : support === "unauthenticated" ? "execute claude login nesta máquina" : undefined,
      capabilities: {
        permissionMode: agentPermissionMode(), supportedPermissionModes: ["manual", "plan", "bypass"], stream: "delta", tools: true, thinking: true, plans: false, subagents: true,
        nativeSessions: true, nativeResume: true, files: true, diffs: true, usage: true,
        cost: "estimated_api_equivalent", attachments: ["text", "file", "image"],
        commands: true, skills: true, mcp: true, oneShot: true, remote: true,
        modelCatalog: "runtime", modelControl: "per_turn", sessionContinuity: "native_id", toolLifecycle: "start_only", fastMode: true,
      },
      caps, source: "cli",
    });
  }

  async send(sessionId: string, text: string, cwd: string, opts?: SendOpts, onEvent?: OnEvent): Promise<AgentReply> {
    validateModelSelection(await this.capabilities(), opts);
    const mapped = this.sessions.get(sessionId);
    // native imported sessions ("claude:<uuid>") resume the underlying real claude session
    const prev = mapped || (sessionId.startsWith("claude:") ? sessionId.slice("claude:".length) : undefined);
    if (prev) assertNativeSessionBinding(this.sessions, sessionId, prev);
    const fmt = onEvent ? ["--output-format", "stream-json", "--verbose"] : ["--output-format", "json"];
    // The prompt goes over STDIN, not as a "-p <value>" argv value — confirmed by direct testing:
    // text starting with "-" (a dash-led sentence, or the "--- arquivo anexado:" attachment marker)
    // gets misread as a CLI flag when passed inline (`-p "-verbose x"` silently printed the CLI's
    // version and never ran the prompt). A "--" terminator (`-p -- "-verbose x"`) dodges THAT crash
    // but breaks --output-format stream-json the moment the turn uses any tool — verified directly:
    // it silently falls back to plain markdown output, which agents.ts's JSON.parse(line) then
    // silently discards, so every tool-using turn would come back empty. Stdin has neither problem,
    // and as a bonus removes the CLI's own "no stdin data received in 3s" wait on every turn.
    const args = ["-p", ...fmt];
    // Entrada viva (VOZ-01 "A"): o prompt vai como mensagem JSON e a entrada fica aberta até o turno
    // anunciar o fim, para `inject` entregar uma fala nova no meio do turno. Testado no CLI (28/10): a
    // mensagem entra na próxima pausa entre ferramentas, no MESMO turno (um `result` só).
    const midTurn = !!onEvent && claudeMidTurnInput(text);
    if (midTurn) args.push("--input-format", "stream-json");
    // Cleanup for a per-turn temp mcp-config (manual-mode approval bridge); no-op otherwise.
    let permCleanup: (() => void) | undefined;
    if (opts?.managed) args.push(...managedAdapterSecurityArgs(this.name, opts.managed));
    else {
      const fastBare = opts?.fastMode === true;
      // Non-managed turns only: teach the agent to hand long tasks to Jarvis's durable background jobs
      // (the Hub parses the ```jarvis-run block from the reply). Managed/subagent turns are isolated.
      // Claude --bare is intentionally lean and is mutually exclusive with prompt/MCP extras.
      if (fastBare) args.push("--bare");
      if (!fastBare && process.env.JARVIS_BG_JOBS !== "off") args.push("--append-system-prompt", BACKGROUND_JOB_STEERING);
      const mode = effectivePermissionMode(opts);
      args.push(...permissionArgs("claude-code", mode));
      // Pontes MCP por sessão — a "configuração zero por IA" do plano de conexões: TAREFAS
      // (jarvis_task_search/get/create → cofre de conexões do Hub) sempre que o Hub publicar o
      // endpoint; aprovação manual só no modo manual (sem a ponte o CLI auto-nega todo tool). Um
      // único mcp-config temporário por turno serve as duas; nunca em turnos managed/subagente.
      const mcpServers: Record<string, unknown> = {};
      if (process.env.JARVIS_TASK_URL && process.env.JARVIS_TASK_TOKEN) {
        const taskBridgePath = ensureTaskBridge().replace(/\\/g, "/");
        mcpServers.jarvistask = { command: "node", args: [taskBridgePath], env: { JARVIS_TASK_URL: process.env.JARVIS_TASK_URL, JARVIS_TASK_TOKEN: process.env.JARVIS_TASK_TOKEN, JARVIS_TASK_SESSION: sessionId } };
      }
      if (opts?.browserTools) mcpServers.jarvisbrowser = browserBridgeMcpServer(opts.browserTools);
      if (opts?.assistantTools) mcpServers.jarvisassistant = assistantBridgeMcpServer(opts.assistantTools);
      if (mode === "manual" && process.env.JARVIS_PERM_URL && process.env.JARVIS_PERM_TOKEN) {
        const bridgePath = ensurePermissionBridge().replace(/\\/g, "/");
        mcpServers.jarvisperm = { command: "node", args: [bridgePath], env: { JARVIS_PERM_URL: process.env.JARVIS_PERM_URL, JARVIS_PERM_TOKEN: process.env.JARVIS_PERM_TOKEN, JARVIS_PERM_SESSION: sessionId } };
      }
      if (!fastBare && Object.keys(mcpServers).length) {
        const cfgPath = join(tmpdir(), `jarvismcp_${randomUUID()}.json`);
        writeFileSync(cfgPath, JSON.stringify({ mcpServers }));
        permCleanup = () => { try { unlinkSync(cfgPath); } catch { /* already gone */ } };
        args.push("--mcp-config", cfgPath);
        if (mcpServers.jarvisperm) args.push("--permission-prompt-tool", "mcp__jarvisperm__approve");
        // Browser: fora do modo manual as ferramentas valem sem perguntar (o nível do Jarvis é a
        // permissão delas); no manual cada chamada passa pela aprovação do dono, como qualquer tool.
        // Idem para as do dono: enviar e-mail pede confirmação no Hub em QUALQUER modo.
        const allowed = [mcpServers.jarvisbrowser && CLAUDE_BROWSER_ALLOWED_TOOLS, mcpServers.jarvisassistant && CLAUDE_ASSISTANT_ALLOWED_TOOLS].filter(Boolean);
        if (allowed.length && mode !== "manual") args.push("--allowedTools", allowed.join(","));
      }
    }
    const model = safeIdent(opts?.model), effort = safeIdent(opts?.effort);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort === "ultracode" ? "xhigh" : effort); // ultracode -> xhigh
    if (prev) args.unshift("--resume", prev);

    // input_tokens sozinho é só o delta NÃO-cacheado (poucas centenas mesmo com a janela quase
    // cheia). O medidor de contexto precisa da SOMA: fresh + cache_creation + cache_read — senão
    // marca ~0% quando a sessão está de fato ~95% cheia (claudeInputContext). Mas é a soma de UMA
    // chamada de API — a última —, nunca a do turno inteiro (ver ClaudeTurnAccount.contextTokens).

    // `total_cost_usd` é acumulado da sessão nativa (JRV-42). Sessão nova começa do zero; retomada
    // começa do `cost-state` que a CLI restaura do transcript — lido ANTES do spawn, porque é esse o
    // valor que a CLI vai carregar (e o processo novo ainda não escreveu nada).
    const restoredCost = prev ? await claudeRestoredCost(cwd, prev).catch(() => undefined) : 0;
    const turnUsage = (costUsd: number | undefined, contextTokens: number | undefined, outputTokens: number | undefined, timing: { spawnMs?: number; workMs?: number } = {}): AgentReply["usage"] => usageWithFast({
      costUsd, inputTokens: contextTokens, contextTokens, outputTokens,
      costKind: costUsd === undefined ? "unavailable" : "estimated_api_equivalent",
      source: costUsd === undefined
        ? "Claude Code result.total_cost_usd é acumulado da sessão e o custo restaurado não foi encontrado — custo do turno indisponível"
        : "Claude Code result.total_cost_usd − custo restaurado da sessão (por turno)",
      model: opts?.model, ...timing,
    }, opts);

    try {
    if (onEvent) {
      // streaming: emit tool/text activity live; accumulate the final reply + usage.
      let sessionOut = "";
      // Texto, uso, custo e o sinal de fim de turno de TODOS os turnos da CLI neste processo (JRV-42).
      const account = new ClaudeTurnAccount();
      const taskIds = new Set<string>();
      // Spawned async and still unresolved: launched, but no <task-notification> seen yet.
      const asyncTaskIds = new Set<string>();
      // Timing: the "result" NDJSON line carries the FINAL text/cost — everything a caller needs.
      // Whatever happens between that line and the OS process actually closing (runStream() only
      // resolves on close) is pure CLI-shutdown tail (MCP client teardown, telemetry flush, etc.)
      // with zero information value to the turn. We still await the real close below (unchanged
      // behavior — see the note before shipping an early-resolve optimization), but log the split
      // so a slow "termina rápido mas ainda demora para fechar" report can be diagnosed with numbers
      // instead of guesses.
      const tSpawn = Date.now();
      let tFirstLine = 0, tResult = 0;
      let liveInput: LiveInput | undefined;
      const closeLive = (): void => {
        if (!liveInput) return;
        if (this.live.get(sessionId) === liveInput) this.live.delete(sessionId);
        liveInput.end();
        liveInput = undefined;
      };
      try {
      await runStream(this.bin, args, cwd, midTurn ? claudeUserLine(text) : text, (line) => {
        if (!tFirstLine) tFirstLine = Date.now();
        let o: any;
        try { o = JSON.parse(line); } catch { return; }
        const signal = account.line(o);
        // O turno anunciou o fim: fecha a entrada (senão o CLI esperaria mais mensagens). Fala que
        // chegar depois disto vai pelo caminho de sempre (`inject` devolve false).
        if (signal === true || signal === "held") closeLive();
        if (o.type === "system" && o.subtype === "task_started" && o.is_backgrounded && taskIds.has(String(o.tool_use_id || ""))) {
          asyncTaskIds.add(String(o.tool_use_id));
        }
        // Terminal do subagente em segundo plano, na forma que o stream-json publica (ver
        // parseClaudeSystemTaskNotification). Aviso velho de processo anterior traz um tool_use_id
        // que este processo não lançou — fica de fora pelo `taskIds`.
        const systemDone = parseClaudeSystemTaskNotification(o);
        if (systemDone && taskIds.has(systemDone.providerId)) {
          onEvent({ kind: "execution_state", providerId: systemDone.providerId, state: systemDone.state, summary: systemDone.summary });
          asyncTaskIds.delete(systemDone.providerId);
        }
        if (o.type === "system" && o.subtype === "init" && o.session_id) {
          sessionOut = o.session_id;
          if (sessionOut && this.sessions.get(sessionId) !== sessionOut) {
            this.bindSession(sessionId, sessionOut);
          }
        }
        else if (o.type === "assistant") {
          // Sub-agent (Task) turns carry a top-level parent_tool_use_id; their text is the
          // sub-agent's own reasoning, NOT the parent answer — surface it but don't accumulate it.
          const parentId = o.parent_tool_use_id || undefined;
          // Texto e contexto do thread principal são acumulados em `account` (sub-agente é outro contexto).
          for (const b of o.message?.content || []) {
            if (b.type === "text" && b.text) onEvent({ kind: "text", text: b.text, parentId });
            else if (b.type === "tool_use") {
              const st = fileToolStat(b.name, b.input);
              if (!parentId && b.id && (b.name === "Task" || b.name === "Agent")) {
                taskIds.add(b.id);
                onEvent({ kind: "execution_spawn", providerId: b.id, node: { title: String(b.input?.description || b.input?.subagent_type || "Subagente Claude").slice(0, 200), role: b.input?.subagent_type, prompt: b.input?.prompt, kind: "agent" } });
              }
              onEvent({ kind: "tool", name: b.name, summary: toolSummary(b.name, b.input), detail: toolDetail(b.name, b.input), argsKey: toolArgsKey(b.name, b.input), toolId: b.id, parentId, path: st.path, adds: st.adds, dels: st.dels, rows: st.rows as any });
            }
            else if (b.type === "thinking") onEvent({ kind: "thinking", parentId });
          }
        } else if (o.type === "user") {
          const content = o.message?.content;
          for (const b of Array.isArray(content) ? content : []) if (b?.type === "tool_result" && taskIds.has(String(b.tool_use_id || ""))) {
            const failed = !!b.is_error;
            // An async launch handshake is NOT the subagent's terminal state — it only says the
            // agent started. Closing here would strand the node as "succeeded" seconds after spawn,
            // and transition() treats terminal states as final, so no later activity could reopen it.
            if (!failed && isClaudeAsyncAgentLaunch(b.content)) { asyncTaskIds.add(String(b.tool_use_id)); continue; }
            onEvent({ kind: "execution_state", providerId: String(b.tool_use_id), state: failed ? "failed" : "succeeded", summary: failed ? String(b.content || "subagente falhou") : undefined });
          }
          // The async subagent's real terminal signal arrives later, as an injected user turn.
          for (const done of parseClaudeTaskNotification(content)) {
            if (!taskIds.has(done.providerId)) continue;
            onEvent({ kind: "execution_state", providerId: done.providerId, state: done.state, summary: done.summary });
            asyncTaskIds.delete(done.providerId);
          }
        } else if (o.type === "result") {
          if (o.session_id) {
            sessionOut = o.session_id;
            if (sessionOut && this.sessions.get(sessionId) !== sessionOut) {
              this.bindSession(sessionId, sessionOut);
            }
          }
          tResult = Date.now();
        }
        // `true` no `result` dá ao claude o mesmo prazo de saída que o codex — sem ele a espera pelo
        // `close` era ilimitada e um neto segurando o pipe pendurava o turno para sempre (9c4222e).
        // `"resumed"` quando a CLI abre OUTRO turno depois de um `result`: aquele `result` não era o
        // fim (o mini-turno do aviso velho no `--resume`), e o prazo armado por ele mataria o real.
        return signal;
      }, opts?.signal, undefined, midTurn ? (input) => { liveInput = input; this.live.set(sessionId, input); } : undefined);
      } finally { closeLive(); }
      // The turn ended while async subagents were still unresolved. The tracker will mark them
      // `unknown`; say WHY, since Claude keeps their transcript and they can be resumed.
      for (const providerId of asyncTaskIds) {
        onEvent({ kind: "execution_state", providerId, state: "unknown", summary: "subagente assíncrono ainda sem task-notification quando o turno encerrou — transcript preservado, pode ser retomado" });
      }
      const tClose = Date.now();
      if (tResult) {
        const tail = tClose - tResult;
        // A resposta (texto+custo) já estava pronta em tResult; result->fechou é só o encerramento
        // do processo do CLI. Um valor alto aqui é o sinal exato de "terminou rápido mas ainda ficou
        // rodando" — o marcador ⚠ facilita achar essas linhas em hub.log com um grep.
        console.warn(`[claude-cli]${tail > 2000 ? " ⚠" : ""} spawn->1a-linha=${tFirstLine ? tFirstLine - tSpawn : -1}ms spawn->result=${tResult - tSpawn}ms result->fechou=${tail}ms total=${tClose - tSpawn}ms (sessão ${sessionId})`);
      }
      // Mesma regra do caminho do Codex (abaixo): um erro NO FIM do stream nao pode descartar uma
      // resposta que ja chegou inteira. A CLI da Claude marca `is_error` quando corta o turno por
      // limite de sessao, e o texto ja produzido esta em `finalText` — falhar aqui apagava trabalho
      // concluido e mostrava a notificacao da CLI como se fosse a causa da falha.
      // Ainda falha quando nao ha conteudo, ou quando o unico conteudo E a propria mensagem de erro
      // (sem texto, `account.text` cai para o `result` — ver ClaudeTurnAccount) — ai um "sucesso" seria mentira.
      const finalText = account.text, streamError = account.error;
      const usableText = finalText.trim();
      if (streamError && (!usableText || usableText === streamError.trim())) throw new Error(streamError);
      if (sessionOut) this.bindSession(sessionId, sessionOut);
      const usage = account.results
        ? turnUsage(account.turnCost(restoredCost), account.contextTokens, account.outputTokens, { spawnMs: tFirstLine ? tFirstLine - tSpawn : undefined, workMs: tFirstLine && tResult ? tResult - tFirstLine : undefined })
        : undefined;
      return { text: finalText, usage };
    }

    const raw = await run(this.bin, args, cwd, text, opts?.signal);
    const json = JSON.parse(raw);
    if (json.is_error) throw new Error(cliErrorMessage(json.result, "claude error"));
    if (json.session_id) this.bindSession(sessionId, json.session_id);
    return {
      text: json.result ?? "",
      usage: turnUsage(claudeTurnCost(json.total_cost_usd, restoredCost), claudeInputContext(Array.isArray(json.usage?.iterations) ? json.usage.iterations[json.usage.iterations.length - 1] : undefined) ?? claudeInputContext(json.usage), finiteNumber(json.usage?.output_tokens)),
    };
    } finally { if (permCleanup) permCleanup(); }
  }

  async oneShot(text: string, opts?: SendOpts): Promise<AgentReply> {
    validateModelSelection(await this.capabilities(), opts);
    const args = ["-p", "--output-format", "json"]; // prompt via stdin — see send()
    if (opts?.fastMode) args.push("--bare");
    args.push(...(opts?.managed ? managedAdapterSecurityArgs("claude-code", opts.managed) : permissionArgs("claude-code", effectivePermissionMode(opts))));
    if (opts?.noMcp && !opts?.fastMode) args.push("--strict-mcp-config"); // no --mcp-config ⇒ load zero MCP servers
    if (opts?.model) args.push("--model", opts.model);
    if (opts?.effort) args.push("--effort", opts.effort === "ultracode" ? "xhigh" : opts.effort);
    opts?.signal?.throwIfAborted();
    const raw = await run(this.bin, args, ONESHOT_CWD, text, opts?.signal); // stateless + isolated cwd
    const json = JSON.parse(raw);
    if (json.is_error) throw new Error(cliErrorMessage(json.result, "claude error"));
    return { text: json.result ?? "", usage: usageWithFast({ costUsd: json.total_cost_usd, inputTokens: claudeInputContext(json.usage), contextTokens: claudeInputContext(json.usage), outputTokens: json.usage?.output_tokens, costKind: "estimated_api_equivalent", source: "Claude Code result.total_cost_usd (one-shot: sessão nova, o total é o turno)", model: opts?.model }, opts) };
  }
}

/** Codex reports TOKENS, never a price — so estimate a cost and the "custo" column works for Codex
 *  exactly like Claude (both render as ~$, i.e. approximate). Rates come from the PER-MODEL table in
 *  `codex-pricing.ts` (see `docs/research/astra-6-teardown.md` item A): a single global rate could not
 *  tell `gpt-6-astra` apart from `gpt-5.6-sol`, and could not express Astra's long-context surcharge
 *  or its fast-tier multiplier. A model with no defensible price yields NO cost (`tokens_only`) rather
 *  than a silent ~8x under-report; `JARVIS_CODEX_PRICE_*` still overrides everything, flatly.
 *  `input_tokens` already includes the cached prefix — it's the FULL turn input, which is exactly the
 *  context-window figure the usage gauge needs (same role as Claude's fresh+cache_creation+cache_read
 *  sum). The cost is billed on the per-turn DELTA, while the long-context threshold is tested against
 *  the turn's real prompt size (`last_token_usage`), which is what the provider actually surcharges. */
/** Uma leitura de contexto acima deste múltiplo da janela não é contexto — é total cumulativo
 *  vazando. Folga de 2× em vez de 1× porque provedor perto do limite às vezes reporta um pouco
 *  acima; o lixo que isto barra errava por milhares de vezes, não por alguns por cento. */
const CONTEXT_WINDOW_SANITY_FACTOR = 2;
/** Tamanho REAL do prompt do turno, ou `undefined` quando não há como medir. Nunca um palpite. */
export function codexPromptTokens(telemetry?: CodexTelemetry): number | undefined {
  const measured = Number(telemetry?.last?.input_tokens);
  if (!Number.isFinite(measured) || measured <= 0) return undefined;
  const windowTokens = Number(telemetry?.contextWindow);
  if (Number.isFinite(windowTokens) && windowTokens > 0 && measured > windowTokens * CONTEXT_WINDOW_SANITY_FACTOR) return undefined;
  return measured;
}

export function codexUsage(u: any, previous?: any, telemetry?: CodexTelemetry, opts?: SendOpts): AgentReply["usage"] | undefined {
  if (!u) return undefined;
  const input = Math.max(0, (u.input_tokens || 0) - (previous?.input_tokens || 0));
  const cached = Math.max(0, (u.cached_input_tokens || 0) - (previous?.cached_input_tokens || 0));
  const output = Math.max(0, (u.output_tokens || 0) - (previous?.output_tokens || 0));
  if (!input && !output) return undefined;
  // `contextTokens` responde UMA pergunta: quanto da JANELA está em uso agora. Só o `last_token_usage`
  // do rollout mede isso. O fallback antigo (`telemetry?.last?.input_tokens || input`) caía no DELTA do
  // total CUMULATIVO — e, sem snapshot anterior (todo restart do Hub), `input` É o total inteiro.
  // Resultado medido no ledger desta instalação: "contexto" de 46 M, 905 M e 1,15 BILHÃO de tokens,
  // sempre junto de `contextWindowTokens` nulo. Os dois sintomas têm a MESMA raiz: o rollout gigante
  // que fazia a telemetria estourar deixava `telemetry` indefinido, tirando a janela E a medida real.
  // Pior, esse número inflado entrava no cálculo de preço como `promptTokens` e cruzava o limiar de
  // contexto longo, cobrando sobretaxa em turno que não era longo (5 registros assim nesta máquina).
  // Sem base real é melhor NÃO declarar contexto do que declarar um valor impossível — o medidor
  // mostra "sem dado", e qualquer portão de auto-compactação não dispara em cima de lixo.
  const measuredPrompt = codexPromptTokens(telemetry);
  const model = telemetry?.model || opts?.model;
  const estimate = estimateCodexCost({
    inputTokens: input, cachedInputTokens: cached, outputTokens: output,
    promptTokens: measuredPrompt, model, fastMode: opts?.fastMode === true,
  });
  return {
    costUsd: estimate.costUsd, inputTokens: input || undefined, cachedInputTokens: cached || undefined,
    contextTokens: measuredPrompt, contextWindowTokens: telemetry?.contextWindow, outputTokens: output || undefined,
    costKind: estimate.costUsd === undefined ? "tokens_only" : "estimated_api_equivalent",
    source: `codex exec --json token delta × ${estimate.source}`, model,
  };
}

export interface CodexTelemetry {
  total?: any;
  last?: any;
  contextWindow?: number;
  model?: string;
  rateLimits?: any;
}

/** Extract the latest effective model, context and rate-limit snapshot from a Codex rollout. */
export function codexTelemetryFromLines(lines: string[]): CodexTelemetry | undefined {
  return applyCodexTelemetry({}, lines);
}

function applyCodexTelemetry(out: CodexTelemetry, lines: string[]): CodexTelemetry | undefined {
  for (const line of lines) {
    // Tool output/images can dwarf the metadata. Do not deserialize them just to discard them.
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue;
    let row: any; try { row = JSON.parse(line); } catch { continue; }
    if (row?.type === "turn_context" && row.payload?.model) out.model = String(row.payload.model);
    const p = row?.type === "event_msg" ? row.payload : undefined;
    if (p?.type === "token_count") {
      if (p.info) {
        out.total = p.info.total_token_usage || out.total;
        out.last = p.info.last_token_usage || out.last;
        out.contextWindow = Number(p.info.model_context_window) || out.contextWindow;
      }
      // `rate_limits` é irmão de `info`, não filho — e existe em linhas que NÃO trazem `info`
      // nenhum. Exigir `info` aqui descartava a linha inteira e, com ela, os limites da conta.
      out.rateLimits = p.rate_limits || out.rateLimits;
    }
  }
  return out.total || out.model || out.rateLimits ? out : undefined;
}

export async function codexRolloutFiles(dir = join(homedir(), ".codex", "sessions")): Promise<string[]> {
  const found: Array<{ path: string; mtime: number }> = [];
  const walk = async (d: string): Promise<void> => {
    let entries;
    try { entries = await readdirAsync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const path = join(d, e.name);
      if (e.isDirectory()) await walk(path);
      else if (/\.jsonl$/i.test(e.name)) {
        // Stat ONCE per file, outside sort. The former comparator did synchronous disk I/O
        // O(n log n) times on the same thread that serves HTTP and WebSocket heartbeats.
        try { found.push({ path, mtime: (await statAsync(path)).mtimeMs }); } catch { /* removed during scan */ }
      }
    }
  };
  await walk(dir);
  return found.sort((a, b) => b.mtime - a.mtime).map((f) => f.path);
}

async function codexThreadFile(threadId?: string): Promise<string | undefined> {
  const files = await codexRolloutFiles(); return threadId ? files.find((p) => p.includes(threadId)) : files[0];
}

/**
 * Teto de leitura da telemetria de uma thread. O rollout de uma conversa longa chega a centenas de
 * MB — aqui apareceu um de 718 MB — e ler o arquivo INTEIRO num `readFileSync(...,"utf8")` é o pior
 * dos dois mundos: aloca tudo, trava o event loop e AINDA volta `undefined`, porque passar de 512 MB
 * estoura o limite de string do V8 (`ERR_STRING_TOO_LONG`) e o `catch` engole. Isto roda no começo de
 * TODO turno do codex (ver `beforeTelemetry`), então era uma pausa garantida por turno.
 *
 * Como `codexTelemetryFromLines` é "o último vence", a CAUDA já responde o que o painel precisa.
 * Mantemos a leitura inteira para arquivo normal (preserva campo que só aparece no começo, p.ex. o
 * `model` do primeiro `turn_context`) e caímos para a cauda só no caso patológico — onde hoje a
 * resposta era nada.
 */
const THREAD_TELEMETRY_FULL_READ_MAX_BYTES = 8 * 1024 * 1024;
const THREAD_TELEMETRY_TAIL_BYTES = 2 * 1024 * 1024;

/**
 * Teto de tamanho de rollout para APOSENTAR a thread (INC-03, 2026-10-17).
 *
 * O rollout do Codex é um diário APPEND-ONLY: cada turno é anexado e nada é removido. Compactar
 * reduz o CONTEXTO, não o arquivo — medido nesta instalação, um rollout com **101 eventos
 * `compacted`** chegou a 733 MB. Então nenhuma política de contexto encolhe este arquivo; a única
 * coisa que encolhe é começar uma thread NOVA.
 *
 * O teto é alto de propósito: aposentar uma thread custa a memória interna do modelo (ele passa a
 * ter só o resumo que o Jarvis injeta), então isso só vale a pena no caso patológico, não numa
 * conversa grande e saudável.
 */
const CODEX_ROLLOUT_ROTATE_BYTES = Math.max(32 * 1024 * 1024, Number(process.env.JARVIS_CODEX_ROLLOUT_ROTATE_BYTES) || 256 * 1024 * 1024);
/** Rollout da thread quando ele já passou do teto de aposentadoria; `undefined` = segue utilizável.
 *  `resolve` é injetável só para teste — em produção é sempre o catálogo real de rollouts. */
export async function codexRolloutOversized(
  threadId?: string,
  capBytes = CODEX_ROLLOUT_ROTATE_BYTES,
  resolve: (id: string) => string | undefined | Promise<string | undefined> = codexThreadFile,
): Promise<{ path: string; size: number } | undefined> {
  if (!threadId) return undefined;
  const path = await resolve(threadId);
  if (!path) return undefined;
  try {
    const size = (await statAsync(path)).size;
    return size > capBytes ? { path, size } : undefined;
  } catch { return undefined; }
}

export async function codexThreadTelemetry(threadId?: string, file?: string): Promise<CodexTelemetry | undefined> {
  file ||= await codexThreadFile(threadId);
  if (!file) return undefined;
  try {
    let size = 0;
    try { size = (await statAsync(file)).size; } catch { return undefined; }
    const lines = await readTailLines(file, size > THREAD_TELEMETRY_FULL_READ_MAX_BYTES
      ? THREAD_TELEMETRY_TAIL_BYTES : THREAD_TELEMETRY_FULL_READ_MAX_BYTES);
    return await codexTelemetryFromLinesAsync(lines);
  } catch { return undefined; }
}

/** Uma leitura de `rate_limits` só serve para o painel se tiver ALGUMA janela. */
export function codexHasPlanWindow(rateLimits: any): boolean {
  return !!(rateLimits && (rateLimits.primary || rateLimits.secondary));
}

/**
 * Os limites do plano são da CONTA, não de uma conversa — então servem de qualquer rollout recente
 * que os publique. Pegar cegamente o rollout mais recente (o que `codexThreadFile()` faz, e é certo
 * para contexto/custo de UMA thread) falhava justamente quando nada estava rodando: o Jarvis faz
 * one-shots o tempo todo (título, roteamento, sumário) em `~/.jarvis/oneshot`, e esses rollouts
 * ficam no topo por mtime trazendo `rate_limits` com `primary`/`secondary` NULOS — sem janela
 * nenhuma. Resultado: o painel só mostrava os limites enquanto um turno de verdade era o arquivo
 * mais novo, e ficava "consultando o provedor…" o resto do tempo.
 *
 * Anda do mais recente para trás até achar um rollout com janela, lendo só a CAUDA de cada arquivo
 * (o `token_count` mais novo está no fim, e um rollout pode ter dezenas de MB) e com teto de
 * arquivos — varredura ampla de rollouts já travou o event loop deste Hub antes.
 */
const PLAN_SCAN_MAX_FILES = 40;
const PLAN_TAIL_BYTES = 256 * 1024;
/** Além disto a leitura descreve uma janela que já virou — a maior é a semanal. Mostrar "99% usado"
 *  de duas semanas atrás como se fosse hoje é pior que não mostrar nada. */
const PLAN_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

async function readTailLines(path: string, bytes = PLAN_TAIL_BYTES): Promise<string[]> {
  let fd: Awaited<ReturnType<typeof openAsync>> | undefined;
  try {
    fd = await openAsync(path, "r");
    const size = (await fd.stat()).size;
    const len = Math.min(size, bytes);
    if (!len) return [];
    const buf = Buffer.allocUnsafe(len);
    let read = 0;
    while (read < len) {
      const { bytesRead } = await fd.read(buf, read, len - read, size - len + read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    // A primeira linha pode estar cortada ao meio quando não lemos o arquivo inteiro.
    const lines = buf.subarray(0, read).toString("utf8").split(/\r?\n/);
    return len < size ? lines.slice(1) : lines;
  } catch { return []; }
  finally { if (fd !== undefined) try { await fd.close(); } catch { /* já fechado */ } }
}

async function codexTelemetryFromLinesAsync(lines: string[]): Promise<CodexTelemetry | undefined> {
  let out: CodexTelemetry | undefined;
  for (let i = 0; i < lines.length; i += 128) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    out = applyCodexTelemetry(out || {}, lines.slice(i, i + 128));
  }
  return out;
}

export async function codexPlanTelemetry(files?: string[], now = Date.now()): Promise<CodexTelemetry | undefined> {
  files ||= await codexRolloutFiles();
  for (const file of files.slice(0, PLAN_SCAN_MAX_FILES)) {
    let mtime = 0;
    try { mtime = (await statAsync(file)).mtimeMs; } catch { continue; }
    if (now - mtime > PLAN_MAX_AGE_MS) break;   // a lista vem ordenada: daqui para trás só piora
    const t = await codexTelemetryFromLinesAsync(await readTailLines(file));
    if (codexHasPlanWindow(t?.rateLimits)) return t;
  }
  return undefined;
}

/** Observed tool activity appended to the rollout; I/O and batching belong to the caller. */
export function codexActivityEventsFromLines(lines: string[], sinceMs?: number): StreamEvent[] {
  const events: StreamEvent[] = [];
  for (const line of lines) {
    if (!line.includes('"patch_apply_end"') && !line.includes('"item_completed"') && !line.includes('"web_search_end"')) continue;
    let row: any; try { row = JSON.parse(line); } catch { continue; }
    const at = Date.parse(String(row?.timestamp || ""));
    if (sinceMs && Number.isFinite(at) && at < sinceMs) continue;
    events.push(...codexRolloutToolEvents(row));
  }
  return events;
}

/** Compatibility entry point for consumers requesting only file changes. */
export function codexPatchEventsFromLines(lines: string[], sinceMs?: number): StreamEvent[] {
  return codexActivityEventsFromLines(lines, sinceMs).filter(e => e.providerEvent === "patch_apply_end" || e.providerEvent === "codex_rollout.FileChange");
}

/**
 * Read only bytes appended since `offset`; avoids rereading a potentially large rollout every
 * polling tick. A truncated/replaced file safely restarts from byte zero.
 *
 * Teto de UMA leitura. Esta função é incremental por natureza (lê do `offset` até o fim), mas tem dois
 * caminhos degenerados que pedem o arquivo TODO numa só alocação: `offset = 0`, quando o turno adota o
 * `patchFile` pela primeira vez, e `reset`, quando o arquivo encolheu (truncado/rotacionado). Com um
 * rollout de centenas de MB isso virava "alocar centenas de MB, falhar na decodificação, jogar fora" a
 * cada tique de 750 ms do acompanhamento de atividade — ~1 GB/s de churn com o event loop travado, que
 * é o que explicava o Hub com ~1 GB de RSS e o congelamento (INC-02).
 *
 * Quem consome isto (`codexActivityEventsFromLines`) só quer o que foi anexado AGORA e filtra por
 * `sinceMs`, então pular o atraso que não vai ser usado não perde nada. Marcamos `reset` no salto para
 * o chamador descartar o `patchCarry` e recriar o `StringDecoder`: a janela começa num byte arbitrário,
 * possivelmente no meio de um caractere e no meio de uma linha — e a primeira linha parcial morre no
 * `JSON.parse` do consumidor, que já ignora linha inválida.
 */
export const ROLLOUT_APPEND_MAX_BYTES = 8 * 1024 * 1024;

/** Exportada para o teste de regressão: a aritmética de `offset`/`reset` aqui é o que decide se um
 *  evento de patch aparece, duplica ou desaparece — e o salto de janela é novo. */
export async function codexRolloutAppend(path: string, offset: number): Promise<{ data: Buffer; offset: number; reset: boolean }> {
  let fd: Awaited<ReturnType<typeof openAsync>> | undefined;
  try {
    fd = await openAsync(path, "r");
    const size = (await fd.stat()).size;
    const shrank = size < offset;
    let start = shrank ? 0 : offset;
    const skipped = size - start > ROLLOUT_APPEND_MAX_BYTES;
    if (skipped) start = size - ROLLOUT_APPEND_MAX_BYTES;
    const reset = shrank || skipped;
    if (size <= start) return { data: Buffer.alloc(0), offset: size, reset };
    const buf = Buffer.allocUnsafe(size - start);
    let read = 0;
    while (read < buf.length) {
      const { bytesRead: n } = await fd.read(buf, read, buf.length - read, start + read);
      if (!n) break;
      read += n;
    }
    return { data: buf.subarray(0, read), offset: start + read, reset };
  } catch { return { data: Buffer.alloc(0), offset, reset: false }; }
  finally { if (fd !== undefined) try { await fd.close(); } catch { /* best-effort telemetry */ } }
}

export function codexPlanUsage(t?: CodexTelemetry): AgentUsage | null {
  const rl = t?.rateLimits; if (!rl) return null;
  const windows: Array<{ label: string; usage: UsageWindow; minutes?: number }> = [];
  for (const [label, value] of [["Principal", rl.primary], ["Secundário", rl.secondary]] as const) {
    const usage = value ? usageWindowFromUsed(value.used_percent, value.resets_at ? new Date(Number(value.resets_at) * 1000).toISOString() : undefined) : undefined;
    if (usage) windows.push({ label, usage, minutes: Number(value.window_minutes) || undefined });
  }
  const result: AgentUsage = { label: rl.plan_type ? `Codex · ${rl.plan_type}` : "Codex", source: "Codex rollout token_count.rate_limits", extra: [] };
  for (const w of windows) { if (w.minutes === 300) result.fiveHour = w.usage; else if (w.minutes === 10080) result.sevenDay = w.usage; else result.extra!.push({ label: `${w.label}${w.minutes ? ` · ${w.minutes} min` : ""}`, ...w.usage }); }
  if (!result.extra?.length) delete result.extra;
  // `rate_limits` presente mas com todas as janelas nulas (é o que os one-shots do Jarvis gravam)
  // não é "um plano sem uso": é ausência de informação. Devolver o objeto vazio faria o painel dizer
  // "sem dados" como se o provedor tivesse respondido algo — `null` deixa o chamador tentar outro
  // rollout e a UI dizer a verdade.
  if (!result.fiveHour && !result.sevenDay && !result.extra?.length) return null;
  return result;
}

/** Map ONE codex `--json` item to the StreamEvents Jarvis renders (SAME vocabulary Claude emits, so
 *  the live flow is identical) plus, for an agent_message, the assistant text to accumulate. Pure +
 *  exported so the mapping is unit-tested without spawning codex. `isCompleted` = the item came from
 *  `item.completed` (vs `item.started`); reasoning/agent_message only surface once completed, tool
 *  actions surface on first sighting (the caller dedupes started+completed by item id). Unknown item
 *  types return no events (forward-compatible with future codex item kinds). */
export function codexItemToEvents(it: any, isCompleted: boolean): { events: StreamEvent[]; text?: string } {
  const type = it?.type; if (!type) return { events: [] };
  const failed = isCompleted && (it?.status === "failed" || Number(it?.exit_code) > 0 || !!it?.error);
  const status: StreamEvent["status"] = isCompleted ? (failed ? "failed" : "completed") : "started";
  if (type === "agent_message") {
    if (!isCompleted) return { events: [] };
    const txt = String(it.text ?? "").trim();
    return txt ? { events: [{ kind: "text", text: txt }], text: txt } : { events: [] };
  }
  if (type === "reasoning") return isCompleted ? { events: [{ kind: "thinking" }] } : { events: [] };
  const tools = codexToolItemEvents(it, isCompleted);
  if (tools.length) return { events: tools };
  if (type === "mcp_tool_call" || type === "custom_tool_call" || type === "tool_call" || type === "function_call") {
    const tn = String(it.name ?? it.tool ?? it.tool_name ?? "ferramenta");
    return { events: [{ kind: "tool", name: tn, summary: "Ferramenta: " + tn.slice(0, 60), toolId: it.id, status, error: failed ? String(it?.error || "ferramenta falhou") : undefined }] };
  }
  if (type === "web_search") return { events: [{ kind: "tool", name: "WebSearch", summary: "Pesquisando: " + String(it.query ?? "").slice(0, 60), toolId: it.id, status, error: failed ? String(it?.error || "pesquisa falhou") : undefined }] };
  return { events: [] }; // unknown item type — ignore
}

/** The user's own default model from ~/.codex/config.toml (`model = "…"`), if set. Only the TOP-LEVEL
 *  key counts — a `model` under a `[profile.x]`/`[projects.y]` table belongs to that table, not the
 *  default. Pass `tomlText` in tests; reads the real config when omitted. */
export function codexConfigModel(tomlText?: string): string | undefined {
  try {
    const text = tomlText ?? readFileSync(join(homedir(), ".codex", "config.toml"), "utf8");
    const topLevel = text.split(/^\s*\[/m)[0]; // everything before the first [table]
    return /^\s*model\s*=\s*"([^"]+)"/m.exec(topLevel)?.[1];
  } catch { return undefined; }
}

/** Garante que o modelo escolhido pela pessoa em `~/.codex/config.toml` apareca na lista, mesmo
 *  quando o catalogo da CLI nao o publica.
 *
 *  POR QUE: o catalogo vem de `codex debug models`, e uma CLI desatualizada simplesmente nao lista
 *  um modelo recem-lancado. Ate aqui, `model = "..."` no config so era honrado SE o catalogo
 *  confirmasse — entao o modelo escolhido explicitamente sumia do seletor sem nenhuma explicacao, e
 *  "Sincronizar modelos" nao ajudava, porque a sincronizacao rele o MESMO catalogo.
 *
 *  Entra como `source: "config"`, sem esforcos nem contexto verificados: e uma escolha declarada
 *  pela pessoa, nao um fato confirmado pelo provedor — e a UI ja distingue as duas coisas. */
export function withConfiguredModel(models: ModelInfo[], cfgModel?: string): ModelInfo[] {
  if (!cfgModel || models.some((m) => m.id === cfgModel)) return models;
  return [{ id: cfgModel, label: cfgModel, efforts: [], effortsVerified: false, contextVerified: false, source: "config" }, ...models];
}

/** Native OpenAI Codex, headless (`codex exec`). Requires `codex login`. */
export class CodexAdapter implements AgentAdapter {
  readonly name = "codex";
  private started = new Set<string>();
  private capsCache?: { at: number; caps: AgentCaps };
  // jarvis sessionId -> real codex thread_id. Persisted (same pattern as ClaudeCodeAdapter) so a
  // Jarvis session actually RESUMES the same codex thread on the next turn — before this, every
  // turn ran a stateless fresh `exec` with no continuity, and each one left its own untracked
  // native rollout file on disk that `allSessions()` could never dedupe (no id was ever reported
  // back to Jarvis), showing up as a phantom duplicate session in the list.
  private sessionsFile = join(homedir(), ".jarvis", "codex-sessions.json");
  private sessions = this.loadSessions();
  private loadSessions(): Map<string, string> {
    try { return new Map(Object.entries(JSON.parse(readFileSync(this.sessionsFile, "utf8")))); } catch { return new Map(); }
  }
  private saveSessions(): void {
    try { writeJsonAtomic(this.sessionsFile, Object.fromEntries(this.sessions)); } catch { /* ignore */ }
  }
  nativeSessionId(sessionId: string): string | undefined {
    return this.sessions.get(sessionId);
  }
  sessionContinuity(): SessionContinuity { return "native_id"; }
  nativeSessionBindings(): Array<[string, string]> { return [...this.sessions.entries()]; }
  private bindSession(sessionId: string, nativeSessionId: string): void {
    assertNativeSessionBinding(this.sessions, sessionId, nativeSessionId);
    if (this.sessions.get(sessionId) === nativeSessionId) return;
    this.sessions.set(sessionId, nativeSessionId);
    this.saveSessions();
  }
  forgetSession(sessionId: string): void {
    if (this.sessions.delete(sessionId)) this.saveSessions();
  }

  async capabilities(): Promise<AgentCaps> {
    if (this.capsCache && Date.now() - this.capsCache.at < 3_600_000) return this.capsCache.caps;
    const mapCatalog = (arr: any[]): { models: ModelInfo[]; modelMigrations: Record<string, string> } => {
      const items = arr || [];
      const modelMigrations = Object.fromEntries(items
        .filter((m) => m?.slug && m?.upgrade?.model)
        .map((m) => [m.slug, m.upgrade.model]));
      const models = items
        .filter((m) => m.visibility === "list" && !m.upgrade)
        .map((m) => ({ id: m.slug, label: m.display_name, efforts: (m.supported_reasoning_levels || []).map((e: any) => e.effort), defaultEffort: m.default_reasoning_level, context: m.context_window || m.max_context_window, effortsVerified: true, contextVerified: !!(m.context_window || m.max_context_window), source: "cli" as const }))
        .filter((m) => !!m.id);
      return { models, modelMigrations };
    };
    const cfgModel = codexConfigModel();
    let models: ModelInfo[] = [];
    let modelMigrations: Record<string, string> = {};
    try {
      const out = await run("codex", ["debug", "models"], homedir(), "");
      ({ models, modelMigrations } = mapCatalog(JSON.parse(out.slice(out.indexOf("{"))).models));
    } catch { /* catalogo indisponivel: sobra o que a pessoa configurou, logo abaixo */ }
    // O modelo do config.toml SEMPRE aparece — inclusive quando a CLI ainda nao o publica.
    models = withConfiguredModel(models, cfgModel);
    // The UI always resolves a concrete model and passes `-m` — so THIS default is what actually
    // runs. Honor the user's own `model = "…"` in ~/.codex/config.toml when it names a live or
    // explicitly configured model; otherwise leave the picker on auto instead of inventing a fallback.
    const defaultModel = (cfgModel && models.find((m) => m.id === cfgModel)) ? cfgModel : undefined;
    const caps: AgentCaps = { models, defaultModel, autoModel: !defaultModel, modelMigrations };
    this.capsCache = { at: Date.now(), caps };
    return caps;
  }
  invalidateCapabilities(): void { this.capsCache = undefined; }

  async available(): Promise<boolean> {
    try {
      // Measured (codex-cli 0.144.4): `login status` exits 0 with an EMPTY stdout and prints
      // "Logged in using ChatGPT" to stderr. Read both, and trust the exit code for success.
      const r = await runRaw("codex", ["login", "status"], homedir(), "");
      return r.code === 0 && /logged in|authenticated|active/i.test(r.stdout + r.stderr);
    } catch {
      return false; // binary not installed / not on PATH
    }
  }

  // Cache curto pelo mesmo motivo do ClaudeCodeAdapter: o popover de uso reabre a cada clique e a
  // busca ordena TODOS os rollouts por mtime (milhares nesta instalação) antes de ler qualquer um.
  private planCache?: { at: number; data: AgentUsage | null };
  private planPending?: Promise<AgentUsage | null>;
  async usage(): Promise<AgentUsage | null> {
    if (this.planCache && Date.now() - this.planCache.at < 30_000) return this.planCache.data;
    // UI and periodic refresh can arrive together while disk I/O is pending. Share one scan.
    if (this.planPending) return this.planPending;
    this.planPending = (async () => {
      const data = codexPlanUsage(await codexPlanTelemetry());
      this.planCache = { at: Date.now(), data };
      return data;
    })();
    try { return await this.planPending; }
    finally { this.planPending = undefined; }
  }

  async descriptor(): Promise<AgentDescriptor> {
    const caps = await this.capabilities();
    const version = await cliVersion("codex");
    const authenticated = version ? await this.available() : false;
    const support: SupportLevel = !version ? "not_installed" : !authenticated ? "unauthenticated" : "limited";
    return makeDescriptor({
      id: this.name, label: "OpenAI Codex", command: "codex", version, support,
      reason: support === "not_installed" ? "CLI codex não encontrado" : support === "unauthenticated" ? "execute codex login nesta máquina" : "stream e modelos funcionam, mas todos os tipos de evento ainda precisam de certificação real por versão do CLI",
      capabilities: {
        permissionMode: agentPermissionMode(), supportedPermissionModes: ["plan", "bypass"], stream: "delta", tools: true, thinking: true, plans: false, subagents: true,
        nativeSessions: true, nativeResume: true, files: true, diffs: true, usage: true,
        cost: "estimated_api_equivalent", attachments: ["text", "file", "image"],
        commands: true, skills: true, mcp: true, oneShot: true, remote: true,
        modelCatalog: "runtime", modelControl: "per_turn", sessionContinuity: "native_id", toolLifecycle: "full", fastMode: true,
      },
      caps, source: "cli",
    });
  }

  async send(sessionId: string, text: string, cwd: string, opts?: SendOpts, onEvent?: OnEvent): Promise<AgentReply> {
    validateModelSelection(await this.capabilities(), opts);
    const mapped = this.sessions.get(sessionId);
    // Resume the bound thread if we have one — continuity, and dedupe (see nativeSessionId above).
    // `resume` has no --cd of its own: it continues in the thread's original cwd. Confirmed
    // directly: `codex exec resume <id> --json` correctly recalls prior turns in the same thread.
    const prev = mapped || (sessionId.startsWith("codex:") ? sessionId.slice("codex:".length) : undefined);
    if (prev) assertNativeSessionBinding(this.sessions, sessionId, prev);
    // Aposentadoria da thread por tamanho do rollout (ver codexRolloutOversized). Não resume: começa
    // uma thread NOVA, com rollout novo e pequeno, semeada com o histórico que o Jarvis já guarda.
    // O arquivo antigo fica INTACTO — ele é o histórico da conversa, e mover/apagar quebra o resume
    // (aprendido na prática: arquivar um rollout vinculado derrubou uma sessão com
    // "no rollout found for thread id"). O vínculo passa a apontar para a thread nova quando ela nasce.
    const previousRollout = prev ? await codexThreadFile(prev) : undefined;
    const retired = await codexRolloutOversized(prev, CODEX_ROLLOUT_ROTATE_BYTES, () => previousRollout);
    const resumeId = retired ? undefined : prev;
    if (retired) {
      console.warn(`[codex] thread ${prev} aposentada: rollout com ${Math.round(retired.size / 1048576)} MB passou do teto — abrindo thread nova com resumo (arquivo antigo preservado em ${retired.path})`);
    }
    // Numa thread nova o modelo NÃO tem a memória interna da anterior. Dizer isso explicitamente é o
    // que evita a pior falha: ele responder como se lembrasse e preencher a lacuna com suposição.
    const effectiveText = retired
      ? withManagedHistory(
        `${text}\n\n[Jarvis: a thread anterior do Codex foi aposentada porque o arquivo dela passou de ${Math.round(retired.size / 1048576)} MB — o rollout é append-only e cresce para sempre, mesmo compactando. Esta é uma thread NOVA: você não tem a memória interna da anterior, só o contexto resumido acima. Se precisar de algo que não está nele, PERGUNTE em vez de supor.]`,
        opts?.history,
        { contextWindowTokens: opts?.contextWindowTokens },
      )
      : text;
    const args = resumeId ? ["exec", "resume", resumeId, "--json"] : ["exec", "--cd", cwd, "--json"];
    if (opts?.managed) args.push(...managedAdapterSecurityArgs(this.name, opts.managed));
    else args.push(...permissionArgs("codex", effectivePermissionMode(opts)));
    args.push(...codexFastModeArgs(opts));
    // BRW-IDE-00 F2 — ponte de browser do turno (nunca em execução gerenciada/subagente).
    if (!opts?.managed && opts?.browserTools) args.push(...codexBrowserMcpArgs(opts.browserTools));
    if (!opts?.managed && opts?.assistantTools) args.push(...codexAssistantMcpArgs(opts.assistantTools));
    const model = safeIdent(opts?.model), effort = safeIdent(opts?.effort);
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${effort}`);

    // `codex exec --json` is NDJSON with the SAME lifecycle Claude streams, just different names:
    //   thread.started{thread_id} · turn.started · item.started/item.completed{item:{type,…}} · turn.completed{usage}
    // Mapping every activity item to the same StreamEvents Claude emits is what makes the live flow
    // identical for both agents (reasoning→pensando, command_execution→Bash, file_change→Edit, …).
    let threadId: string | undefined;
    const finalParts: string[] = [];   // agent_message texts, in order (preâmbulo + resposta final)
    let usage: AgentReply["usage"];
    let rawUsage: any;
    const beforeRollout = resumeId ? previousRollout : undefined;
    const beforeTelemetry = resumeId ? await codexThreadTelemetry(resumeId, beforeRollout) : undefined;
    let streamError = "";
    const seen = new Map<string, string>(); // allow started -> completed/failed; reject duplicate frames
    const childSeen = new Map<string, { activities: number; state: string; usage: string }>();
    const scanStartedAt = Date.now() - 5_000;
    let patchFile = beforeRollout;
    let patchOffset = beforeRollout ? await statAsync(beforeRollout).then((st) => st.size, () => 0) : 0;
    let patchCarry = "";
    let patchDecoder = new StringDecoder("utf8");
    const emitTool = (ev: StreamEvent): void => {
      const key = ev.toolId;
      const value = JSON.stringify([ev.status, ev.name, ev.path, ev.adds, ev.dels]);
      if (key && seen.get(key) === value) return;
      if (key) seen.set(key, value);
      onEvent?.(ev);
    };
    const emitPatches = async (flush = false): Promise<void> => {
      if (!onEvent || !(threadId || resumeId)) return;
      const candidate = patchFile || await codexThreadFile(threadId || resumeId);
      if (!candidate) return;
      if (!patchFile) { patchFile = candidate; patchOffset = 0; patchCarry = ""; patchDecoder = new StringDecoder("utf8"); }
      const appended = await codexRolloutAppend(candidate, patchOffset); patchOffset = appended.offset;
      if (appended.reset) { patchCarry = ""; patchDecoder = new StringDecoder("utf8"); }
      const combined = patchCarry + patchDecoder.write(appended.data) + (flush ? patchDecoder.end() : "");
      const lines = combined.split(/\r?\n/);
      patchCarry = flush ? "" : (lines.pop() || "");
      // Even bounded reads can contain thousands of rows. Yield between batches so parsing
      // cannot monopolize the Hub, and cap an unterminated tool-output line across ticks.
      if (patchCarry.length > ROLLOUT_APPEND_MAX_BYTES) patchCarry = "";
      for (let i = 0; i < lines.length; i += 128) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        for (const ev of codexActivityEventsFromLines(lines.slice(i, i + 128), scanStartedAt)) {
          emitTool(ev);
        }
      }
    };
    const projectChildren = (children: CodexChildRollout[]): void => {
      if (!onEvent) return;
      for (const child of children) {
        const before = childSeen.get(child.id);
        if (!before) onEvent({ kind: "execution_spawn", providerId: child.id, node: { title: child.title, role: child.role || child.nickname, depth: child.depth, startedAt: child.startedAt, kind: "agent" } });
        for (let i = before?.activities || 0; i < child.activities.length; i++) onEvent({ kind: "execution_activity", providerId: child.id, event: { ...child.activities[i], providerEvent: `snapshot:${i}` } });
        const usageKey = JSON.stringify(child.usage || null);
        if (child.usage && usageKey !== before?.usage) onEvent({ kind: "execution_usage", providerId: child.id, usage: { ...child.usage, costKind: child.usage.costKind || "tokens_only", source: child.usage.source || "Codex child rollout" }, measure: "cumulative", scope: "self" });
        if (child.state !== "running" && child.state !== before?.state) onEvent({ kind: "execution_state", providerId: child.id, state: child.state, summary: child.summary, at: child.endedAt });
        childSeen.set(child.id, { activities: child.activities.length, state: child.state, usage: usageKey });
      }
    };
    const emitChildrenAsync = async (): Promise<void> => {
      if (!onEvent || !(threadId || resumeId)) return;
      projectChildren(await codexChildRolloutsAsync(threadId || resumeId!, { sinceMs: scanStartedAt }));
    };
    let activityTimer: ReturnType<typeof setTimeout> | undefined;
    let activityInFlight: Promise<void> | undefined;
    let activityStarted = false, activityStopped = false;
    // Tique que NAO empilha: so reagenda DEPOIS de terminar. Com setInterval, um tique mais lento
    // que o intervalo enfileirava o proximo e o event loop nunca abria uma janela — foi assim que
    // uma varredura pesada de rollouts travou o Hub inteiro (toda requisicao HTTP esperando ~4 s,
    // ate as estaticas). Aqui um tique lento reduz a frequencia; nao congela o processo.
    const scheduleActivity = (delay = 750): void => {
      if (activityStopped) return;
      activityTimer = setTimeout(() => {
        activityInFlight = (async () => {
          try {
            if (activityStopped) return;
            await emitChildrenAsync();
            if (!activityStopped) await emitPatches();
          } catch { /* atividade e best-effort: nunca derruba o turno */ }
          finally { scheduleActivity(); }
        })();
      }, delay);
      activityTimer.unref?.();
    };
    const startActivityPolling = (): void => {
      if (!onEvent || activityStarted || activityStopped || !(threadId || resumeId)) return;
      activityStarted = true;
      // O primeiro tique tambem entra na corrente (delay 0) em vez de rodar sincrono: com o cache
      // frio ele e justamente o mais caro, e era ele que segurava o event loop na largada.
      scheduleActivity(0);
    };

    const emitItem = (it: any, isCompleted: boolean): void => {
      const id = String(it?.id ?? "");
      const isAgentMsg = it?.type === "agent_message";
      const { events, text } = codexItemToEvents({ ...it, cwd: it?.cwd || cwd }, isCompleted);
      if (!events.length) return;
      if (text) finalParts.push(text);
      for (const e of events) {
        if (e.kind === "tool") { emitTool(e); continue; }
        const key = String(e.toolId || id || `${it?.type}:${e.path || e.name || ""}`);
        const phase = String(e.status || (isCompleted ? "completed" : "started"));
        if (!isAgentMsg && key && seen.get(key) === phase) continue;
        if (!isAgentMsg && key) seen.set(key, phase);
        onEvent?.(e);
      }
    };

    // Same spawn->first-line->result split as ClaudeCodeAdapter (see AgentReply.usage.spawnMs/workMs)
    // — codex's NDJSON lifecycle mirrors Claude's closely enough to reuse the exact same timestamps.
    const tSpawn = Date.now();
    let tFirstLine = 0, tResult = 0;
    // Devolve `true` na linha que ANUNCIA o fim do turno — ver runStream(): a partir dela o CLI tem
    // um prazo para sair sozinho. `turn.completed`/`turn.failed` são as últimas linhas do NDJSON do
    // codex; o que vem depois é teardown (notify, MCP stdio, telemetria), sem valor para o turno.
    const handleLine = (line: string): boolean | void => {
      if (!tFirstLine) tFirstLine = Date.now();
      let o: any; try { o = JSON.parse(line); } catch { return; }
      switch (o.type) {
        case "thread.started":
          if (o.thread_id) {
            const nextThreadId = String(o.thread_id);
            threadId = nextThreadId;
            if (nextThreadId !== prev && this.sessions.get(sessionId) !== nextThreadId) {
              this.bindSession(sessionId, nextThreadId);
            }
            startActivityPolling();
          }
          break;
        case "turn.completed": if (o.usage) rawUsage = o.usage; tResult = Date.now(); return true;
        case "turn.failed": case "error": streamError = o.error?.message || o.message || streamError; return o.type === "turn.failed";
        case "item.started": emitItem(o.item, false); break;
        case "item.completed": emitItem(o.item, true); break;
      }
    };

    // Streaming when the caller wants live activity; plain capture-then-parse for internal one-offs.
    // Either way the SAME handleLine parses the SAME NDJSON — so thread id, final text and usage come
    // out identically; onEvent is simply absent (a no-op) on the non-streaming path.
    if (prev) startActivityPolling();
    let out = "";
    try {
      out = onEvent
        ? await runStream("codex", args, cwd, effectiveText, handleLine, opts?.signal)
        : await run("codex", args, cwd, effectiveText, opts?.signal);
    } finally {
      // Stop scheduling, drain the current tick, THEN flush. Async I/O must not race two readers
      // on the same offset/decoder or emit late activity after the final reply.
      activityStopped = true;
      if (activityTimer) clearTimeout(activityTimer);
      await activityInFlight;
      try { await emitChildrenAsync(); await emitPatches(true); } catch { /* best-effort activity */ }
    }
    if (!onEvent) for (const line of out.split("\n")) { const t = line.trim(); if (t) handleLine(t); }

    const afterTelemetry = await codexThreadTelemetry(threadId || resumeId);
    if (rawUsage) usage = codexUsage(rawUsage, beforeTelemetry?.total, afterTelemetry, opts);
    if (usage) usage = usageWithFast({ ...usage, spawnMs: tFirstLine ? tFirstLine - tSpawn : undefined, workMs: tFirstLine ? (tResult || Date.now()) - tFirstLine : undefined }, opts);
    this.started.add(sessionId);
    if (streamError && !finalParts.length) throw new Error(streamError);
    if (threadId && threadId !== prev) this.bindSession(sessionId, threadId);
    return { text: finalParts.join("\n\n").trim() || out.trim(), usage };
  }

  async oneShot(text: string, opts?: SendOpts): Promise<AgentReply> {
    validateModelSelection(await this.capabilities(), opts);
    // run in ONESHOT_CWD (excluded from the native list) so throwaway prompts don't litter the sidebar.
    // ONESHOT_CWD is not a git repo, and with --ignore-user-config (noMcp, below) Codex no longer sees
    // the `trust_level = "trusted"` entry for it either, so every internal analysis one-shot died in
    // ~300 ms with "Not inside a trusted directory and --skip-git-repo-check was not specified" — every
    // "Hey Jarvis" conversation turn logged 2026-11-10..26 failed this way, without a spoken answer.
    // The sandbox flags below are what bound the call; the git check only guards against a random folder.
    const args = ["exec", "--cd", ONESHOT_CWD, "--skip-git-repo-check", "--json"];
    if (opts?.noMcp) {
      // Stateless analysis must not inherit the owner's MCP servers, apps, hooks or UI control.
      // These flags are a required capability: an older CLI rejects them, rather than silently
      // falling back to a tool-enabled invocation. Auth still uses the existing CODEX_HOME.
      args.push("--ignore-user-config");
      for (const feature of ["apps", "plugins", "hooks", "browser_use", "computer_use", "shell_tool", "unified_exec"]) args.push("--disable", feature);
    }
    args.push(...(opts?.managed ? managedAdapterSecurityArgs("codex", opts.managed) : permissionArgs("codex", effectivePermissionMode(opts))));
    args.push(...codexFastModeArgs(opts));
    const model = safeIdent(opts?.model), effort = safeIdent(opts?.effort);
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${effort}`);
    opts?.signal?.throwIfAborted();
    const out = await run("codex", args, ONESHOT_CWD, text, opts?.signal); // stateless: no this.started
    const textParts: string[] = []; let usage: AgentReply["usage"];
    for (const line of out.split(/\r?\n/)) {
      let o: any; try { o = JSON.parse(line); } catch { continue; }
      if (o.type === "item.completed" && o.item?.type === "agent_message" && o.item.text) textParts.push(String(o.item.text));
      // Stateless one-shot: no rollout telemetry, so the model (and therefore the price row) comes
      // from opts — codexUsage now stamps it, instead of the cost being computed model-blind first.
      if (o.type === "turn.completed" && o.usage) usage = usageWithFast(codexUsage(o.usage, undefined, undefined, opts), opts);
      if (o.type === "turn.failed" || o.type === "error") throw new Error(o.error?.message || o.message || "codex error");
    }
    return { text: textParts.join("\n\n").trim(), usage };
  }
}

// ---------------------------------------------------------------------------

export interface StructuredCliEvent {
  events?: StreamEvent[];
  text?: string;
  finalText?: string;
  sessionId?: string;
  usage?: AgentReply["usage"];
  error?: string;
  textMode?: "delta" | "snapshot";
  providerEvent?: string;
}

function textOf(value: any): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((part) => typeof part === "string" ? part : (part?.type === "text" ? part.text : part?.text) || "").join("");
  return typeof value?.text === "string" ? value.text : "";
}

function tokenUsage(value: any, source: string, costKind: CostKind = "tokens_only"): AgentReply["usage"] | undefined {
  const u = value?.usage || value?.stats || value;
  if (!u || typeof u !== "object") return undefined;
  let input = Number(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens ?? u.promptTokens ?? u.input ?? 0) || 0;
  let cached = Number(u.cached_input_tokens ?? u.cachedInputTokens ?? u.cached_tokens ?? 0) || 0;
  let output = Number(u.output_tokens ?? u.outputTokens ?? u.completion_tokens ?? u.completionTokens ?? u.output ?? 0) || 0;
  if (!input && !output) {
    const nested = Array.isArray(u.models) ? u.models : (u.models && typeof u.models === "object" ? Object.values(u.models) : []);
    for (const item of nested) {
      const child = tokenUsage(item, source, costKind);
      input += child?.inputTokens || 0; cached += child?.cachedInputTokens || 0; output += child?.outputTokens || 0;
    }
  }
  if (!input && !output && u.cost == null && u.cost_usd == null) return undefined;
  const rawCost = Number(u.cost_usd ?? u.costUsd ?? u.cost);
  const costUsd = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : undefined;
  const resolvedKind: CostKind = costUsd == null ? "tokens_only" : (costKind === "tokens_only" ? "estimated_api_equivalent" : costKind);
  return { inputTokens: input || undefined, cachedInputTokens: cached || undefined, contextTokens: input || undefined, outputTokens: output || undefined, costUsd, costKind: resolvedKind, source };
}

/** Collapse provider-specific tool spellings into the vocabulary understood identically by chat,
 * history and the Files menu. Unknown names remain visible instead of being guessed. */
export function normalizeToolName(name: string): string {
  const raw = String(name || "Tool").replace(/ToolCall$/i, "");
  const key = raw.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const aliases: Record<string, string> = {
    read: "Read", readfile: "Read", viewfile: "Read", getfile: "Read",
    write: "Write", writefile: "Write", createfile: "Write",
    edit: "Edit", editfile: "Edit", replace: "Edit", replaceinfile: "Edit", updatefile: "Edit", applypatch: "Edit", patch: "Edit",
    multiedit: "MultiEdit", notebookedit: "NotebookEdit",
    grep: "Grep", searchfiles: "Grep", findinfiles: "Grep",
    glob: "Glob", listfiles: "Glob", findfiles: "Glob",
    shell: "Bash", command: "Bash", executecommand: "Bash", runcommand: "Bash", terminal: "Bash", exec: "Bash", bash: "Bash",
    websearch: "WebSearch", searchweb: "WebSearch", webfetch: "WebFetch", fetchurl: "WebFetch",
    task: "Task", agent: "Agent", subagent: "Agent",
  };
  return aliases[key] || raw || "Tool";
}

function toolEvent(name: string, args: any, id?: string, status: StreamEvent["status"] = "started", error?: string, providerEvent?: string): StreamEvent {
  const normalized = normalizeToolName(name);
  const rawArgs = args && typeof args === "object" ? { ...args } : (normalized === "Bash" ? { command: String(args || "") } : {});
  const explicitPath = String(rawArgs.file_path || rawArgs.path || rawArgs.filename || rawArgs.file || rawArgs.notebook_path || "") || undefined;
  const normalizedArgs = explicitPath && !rawArgs.file_path ? { ...rawArgs, file_path: explicitPath } : rawArgs;
  if (normalized === "Bash" && !normalizedArgs.command && normalizedArgs.cmd) normalizedArgs.command = normalizedArgs.cmd;
  if (normalized === "Grep" && !normalizedArgs.pattern) normalizedArgs.pattern = normalizedArgs.query || normalizedArgs.regex;
  if (normalized === "Glob" && !normalizedArgs.pattern) normalizedArgs.pattern = normalizedArgs.glob || explicitPath;
  const stat = fileToolStat(normalized, normalizedArgs);
  const explicitAdds = Number(normalizedArgs?.adds ?? normalizedArgs?.additions), explicitDels = Number(normalizedArgs?.dels ?? normalizedArgs?.deletions);
  return { kind: "tool", name: normalized, summary: toolSummary(normalized, normalizedArgs), detail: toolDetail(normalized, normalizedArgs), argsKey: toolArgsKey(normalized, normalizedArgs), toolId: id, status, error, providerEvent,
    path: explicitPath || stat.path,
    adds: Number.isFinite(explicitAdds) ? explicitAdds : stat.adds,
    dels: Number.isFinite(explicitDels) ? explicitDels : stat.dels,
    rows: Array.isArray(args?.rows) ? args.rows : stat.rows as any };
}

export function cliLifecycleEvent(agent: string, label: string, status: StreamEvent["status"], error?: string, turnId?: string): StreamEvent {
  return {
    kind: "tool",
    name: "JarvisCLI",
    summary: status === "started" ? `Executando ${label}` : status === "failed" ? `${label} falhou` : `${label} finalizado`,
    detail: label,
    toolId: `${turnId || agent}:cli`,
    status,
    error,
    providerEvent: `jarvis.${agent}.cli.${status}`,
  };
}

/** Pure provider parsers. Unknown fields/types are ignored, never promoted to invented progress. */
export function parseGeminiCliEvent(o: any): StructuredCliEvent {
  if (o?.type === "init") return { sessionId: o.session_id || o.sessionId, providerEvent: "init" };
  if (o?.type === "message" && (o.role === "assistant" || o.message?.role === "assistant")) return { text: textOf(o.content ?? o.message?.content ?? o.message), textMode: o.partial ? "snapshot" : "delta", providerEvent: "message" };
  if (o?.type === "tool_use") { const name = String(o.tool_name || o.name || "Tool"); return { events: [toolEvent(name, o.parameters || o.args || o.input, o.tool_id || o.id, "started", undefined, "tool_use")], providerEvent: "tool_use" }; }
  if (o?.type === "tool_result") {
    const name = String(o.tool_name || o.name || "Tool"), error = o.error ? String(o.error?.message || o.error) : undefined;
    return { events: [toolEvent(name, o.parameters || o.args || o.input || {}, o.tool_id || o.id, error ? "failed" : "completed", error, "tool_result")], providerEvent: "tool_result" };
  }
  if (o?.type === "error") return { error: String(o.error?.message || o.message || o.error || "Gemini CLI error") };
  if (o?.type === "result") return { finalText: String(o.response ?? o.result ?? ""), usage: tokenUsage(o.stats || o.usage, "gemini stream-json"), providerEvent: "result" };
  return {};
}

export function parseCursorCliEvent(o: any): StructuredCliEvent {
  if (o?.type === "system" && o.subtype === "init") return { sessionId: o.session_id };
  if (o?.type === "assistant") return { text: textOf(o.message?.content ?? o.content) };
  if (o?.type === "tool_call" && o.subtype === "started") {
    const body = o.tool_call || {}; const key = Object.keys(body)[0] || "Tool"; const call = body[key] || {};
    return { events: [toolEvent(key.replace(/ToolCall$/i, ""), call.args || call, o.call_id, "started", undefined, "tool_call.started")], providerEvent: "tool_call.started" };
  }
  if (o?.type === "tool_call" && o.subtype === "completed") {
    const body = o.tool_call || {}; const key = Object.keys(body)[0] || "Tool"; const call = body[key] || {};
    const failed = call.result?.error || call.error; const error = failed ? String(failed?.message || failed) : undefined;
    return { events: [toolEvent(key.replace(/ToolCall$/i, ""), call.args || call, o.call_id, error ? "failed" : "completed", error, "tool_call.completed")], providerEvent: "tool_call.completed" };
  }
  if (o?.type === "result") return { sessionId: o.session_id, finalText: String(o.result || ""), error: o.is_error ? String(o.result || "Cursor Agent error") : undefined };
  return {};
}

export function parseClineCliEvent(o: any): StructuredCliEvent {
  const events: StreamEvent[] = [];
  if (typeof o?.reasoning === "string" && o.reasoning) events.push({ kind: "thinking" });
  if (o?.type === "ask") events.push({ kind: "tool", name: "InputRequired", summary: String(o.text || o.ask || "Cline requer interação").slice(0, 100) });
  if (o?.type === "say" && o.say && o.say !== "text" && o.say !== "completion_result") events.push(toolEvent(String(o.say), { text: o.text }));
  const isText = o?.type === "say" && (!o.say || o.say === "text" || o.say === "completion_result");
  return { events, text: isText ? String(o.text || "") : undefined, textMode: o.partial ? "snapshot" : "delta", sessionId: o.session_id || o.taskId, usage: tokenUsage(o.usage, "cline --json"), providerEvent: `${o?.type || "unknown"}${o?.say ? "." + o.say : ""}` };
}

export function parseQwenCliEvent(o: any): StructuredCliEvent {
  const pe = o?.event;
  if (pe?.type === "content_block_delta") {
    const delta = pe.delta || pe.content_block || {};
    if (delta.type === "text_delta" || typeof delta.text === "string") return { text: String(delta.text || ""), textMode: "delta", providerEvent: "content_block_delta" };
    if (delta.type === "thinking_delta") return { events: [{ kind: "thinking", providerEvent: "content_block_delta" }], providerEvent: "content_block_delta" };
  }
  if (pe?.type === "content_block_start" && pe.content_block?.type === "tool_use") {
    const b = pe.content_block; return { events: [toolEvent(String(b.name || "Tool"), b.input, b.id, "started", undefined, "content_block_start")], providerEvent: "content_block_start" };
  }
  if (pe?.type === "content_block_stop" && (pe.content_block?.type === "tool_use" || pe.tool_use_id)) {
    const b = pe.content_block || {}; return { events: [toolEvent(String(b.name || "Tool"), b.input, b.id || pe.tool_use_id, "completed", undefined, "content_block_stop")], providerEvent: "content_block_stop" };
  }
  if (o?.type === "system" && /session_start|init/.test(String(o.subtype))) return { sessionId: o.session_id || o.uuid };
  if (o?.type === "assistant" || (o?.type === "message" && o.message?.role === "assistant")) {
    const message = o.message || o;
    const events: StreamEvent[] = [];
    for (const part of (Array.isArray(message.content) ? message.content : [])) if (part?.type === "tool_use") events.push(toolEvent(String(part.name || "Tool"), part.input, part.id));
    return { events, text: textOf(message.content), textMode: o.partial ? "snapshot" : "delta", usage: tokenUsage(message.usage, "qwen stream-json"), providerEvent: "assistant" };
  }
  if (o?.type === "result") return { sessionId: o.session_id, finalText: String(o.result || ""), error: o.is_error ? String(o.result || "Qwen Code error") : undefined, usage: tokenUsage(o.usage, "qwen stream-json") };
  return {};
}

export function parseGenericJsonlEvent(o: any, source: string, billedCost = false): StructuredCliEvent {
  const sessionId = o?.session_id || o?.sessionID || o?.sessionId;
  const type = String(o?.type || ""), subtype = String(o?.subtype || o?.status || o?.part?.state?.status || "");
  if (type === "assistant" || o?.role === "assistant" || type === "text" || /assistant.*(delta|message)/i.test(type)) return { sessionId, text: textOf(o.message?.content ?? o.content ?? o.text ?? o.message ?? o.data?.content ?? o.part?.text), textMode: o.partial ? "snapshot" : "delta", usage: tokenUsage(o.usage, source, billedCost ? "billed" : "tokens_only"), providerEvent: type };
  if (/tool|command/i.test(type)) {
    const state = /fail|error/i.test(subtype) ? "failed" : /complete|success|done|result|output/i.test(subtype || type) ? "completed" : "started";
    const err = state === "failed" ? String(o.error?.message || o.error || o.part?.state?.error || "tool failed") : undefined;
    const name = String(o.name || o.tool || o.part?.tool || (/command/i.test(type) ? "Bash" : "Tool"));
    const fallback = { ...(o.command != null ? { command: o.command } : {}), ...(o.path != null ? { path: o.path } : {}) };
    return { sessionId, events: [toolEvent(name, o.args || o.input || o.part?.state?.input || fallback, o.call_id || o.callId || o.part?.callID || o.id, state, err, `${type}${subtype ? "." + subtype : ""}`)], providerEvent: type };
  }
  if (type === "result" || type === "done" || type === "task_complete" || /step[_-]?finish/i.test(type)) return { sessionId, finalText: String(o.result || o.text || o.message || ""), error: o.is_error ? String(o.error || o.result || "agent error") : undefined, usage: tokenUsage(o.usage || o.stats || o.part, source, billedCost ? "billed" : "tokens_only"), providerEvent: type };
  if (type === "error") return { sessionId, error: String(o.error?.message || o.message || o.error || "agent error"), providerEvent: type };
  return { sessionId };
}

export function parseCopilotCliEvent(o: any): StructuredCliEvent {
  return parseGenericJsonlEvent(o, "copilot --output-format=json");
}

export function parseOpenCodeCliEvent(o: any): StructuredCliEvent {
  const part = o?.part;
  if (o?.type === "text" && part?.type === "text") return { sessionId: o.sessionID || part.sessionID, text: String(part.text || ""), textMode: "delta", providerEvent: "text" };
  if (o?.type === "tool_use" && part?.type === "tool") {
    const status = /fail|error/i.test(String(part.state?.status)) ? "failed" : /complete|success|done/i.test(String(part.state?.status)) ? "completed" : "started";
    const error = status === "failed" ? String(part.state?.error || "tool failed") : undefined;
    return { sessionId: o.sessionID || part.sessionID, events: [toolEvent(String(part.tool || "Tool"), part.state?.input || {}, part.callID || part.id, status, error, `tool_use.${part.state?.status || "started"}`)], providerEvent: "tool_use" };
  }
  if (o?.type === "step_finish" || part?.type === "step-finish") return { sessionId: o.sessionID || part?.sessionID, usage: tokenUsage(part || o, "opencode run --format json"), providerEvent: "step_finish" };
  return parseGenericJsonlEvent(o, "opencode run --format json");
}

/** GitHub documents `copilot help` as the account-aware source of model strings. Keep parsing
 * deliberately narrow: only values in the --model option block and known provider-style slugs. */
export function parseCopilotHelpModels(help: string): ModelInfo[] {
  const lines = help.split(/\r?\n/);
  const start = lines.findIndex((line) => /--model(?:=|\s)/.test(line));
  if (start < 0) return [];
  const block: string[] = [];
  for (let i = start; i < Math.min(lines.length, start + 14); i++) {
    if (i > start && /^\s{0,3}--[a-z]/i.test(lines[i])) break;
    block.push(lines[i]);
  }
  const found = block.join(" ").match(/\b(?:auto|gpt-[a-z0-9._-]+|claude-[a-z0-9._-]+|gemini-[a-z0-9._-]+|mai-[a-z0-9._-]+|raptor-[a-z0-9._-]+|kimi-[a-z0-9._-]+)\b/gi) || [];
  return [...new Set(found.map((id) => id.toLowerCase()))].map((id) => ({ id, label: id, efforts: [], effortsVerified: false, source: "cli" as const }));
}

interface StructuredCliSpec {
  id: string; label: string; command: string;
  parser(o: any): StructuredCliEvent;
  args(text: string, cwd: string, nativeId: string | undefined, opts?: SendOpts): string[];
  capabilities: AgentCapabilities;
  source: string;
}

class StructuredCliAdapter implements AgentAdapter {
  readonly name: string;
  private readonly sessionsFile: string;
  private sessions: Map<string, string>;
  constructor(private readonly spec: StructuredCliSpec) {
    this.name = spec.id;
    this.sessionsFile = join(homedir(), ".jarvis", `${spec.id}-sessions.json`);
    try { this.sessions = new Map(Object.entries(JSON.parse(readFileSync(this.sessionsFile, "utf8")))); } catch { this.sessions = new Map(); }
  }
  private saveSessions(): void { try { writeJsonAtomic(this.sessionsFile, Object.fromEntries(this.sessions)); } catch { /* ignore */ } }
  nativeSessionId(sessionId: string): string | undefined { return this.sessions.get(sessionId); }
  sessionContinuity(): SessionContinuity { return this.spec.capabilities.sessionContinuity; }
  nativeSessionBindings(): Array<[string, string]> { return [...this.sessions.entries()]; }
  private bindSession(sessionId: string, nativeSessionId: string): void {
    assertNativeSessionBinding(this.sessions, sessionId, nativeSessionId);
    if (this.sessions.get(sessionId) === nativeSessionId) return;
    this.sessions.set(sessionId, nativeSessionId);
    this.saveSessions();
  }
  forgetSession(sessionId: string): void { if (this.sessions.delete(sessionId)) this.saveSessions(); }
  async capabilities(): Promise<AgentCaps> { return { models: [], autoModel: true }; }
  async available(): Promise<boolean> { return !!(await cliVersion(this.spec.command)); }
  async descriptor(): Promise<AgentDescriptor> {
    const version = await cliVersion(this.spec.command);
    return makeDescriptor({
      id: this.name, label: this.spec.label, command: this.spec.command, version,
      support: version ? "unverified" : "not_installed",
      reason: version ? "adapter implementado pela documentação oficial; falta probe real autenticado nesta versão" : `CLI ${this.spec.command} não encontrado`,
      capabilities: effectiveCaps(this.spec.capabilities), caps: await this.capabilities(), source: "cli",
    });
  }
  async send(sessionId: string, text: string, cwd: string, opts?: SendOpts, onEvent?: OnEvent): Promise<AgentReply> {
    if (opts?.managed) managedAdapterSecurityArgs(this.name, opts.managed);
    validateModelSelection(await this.capabilities(), opts);
    const nativeContinuity = this.spec.capabilities.sessionContinuity === "native_id";
    const previous = nativeContinuity ? this.sessions.get(sessionId) : undefined;
    if (previous) assertNativeSessionBinding(this.sessions, sessionId, previous);
    const effectiveText = this.spec.capabilities.sessionContinuity === "jarvis_history" ? withManagedHistory(text, opts?.history, { contextWindowTokens: opts?.contextWindowTokens }) : text;
    const args = this.spec.args(effectiveText, cwd, previous, opts);
    const parts: string[] = [];
    let snapshot = "", finalText = "", nativeId = previous, usage: AgentReply["usage"], failure = "";
    const lifecycleTurn = opts?.turnId || sessionId;
    const handle = (line: string): void => {
      let parsed: any; try { parsed = JSON.parse(line); } catch { return; }
      if ((EXECUTION_ADAPTER_IDS as readonly string[]).includes(this.spec.id)) {
        for (const event of mapProviderExecutionFixture(this.spec.id as ExecutionAdapterId, parsed)) onEvent?.(event);
      }
      const item = this.spec.parser(parsed);
      if (item.sessionId) {
        nativeId = item.sessionId;
        if (nativeContinuity && !sessionId.startsWith("__oneshot_")) this.bindSession(sessionId, nativeId);
      }
      if (item.usage) usage = item.usage;
      if (item.error) failure = item.error;
      for (const event of item.events || []) onEvent?.(event);
      if (item.text) {
        // Snapshot/delta is provider-declared. Guessing from prefix equality corrupts legitimate
        // deltas that happen to start like the accumulated text.
        const chunk = item.textMode === "snapshot"
          ? (item.text.startsWith(snapshot) ? item.text.slice(snapshot.length) : item.text)
          : item.text;
        snapshot = item.textMode === "snapshot" ? item.text : snapshot + item.text;
        if (chunk) { parts.push(chunk); onEvent?.({ kind: "text", text: chunk, providerEvent: item.providerEvent }); }
      }
      if (item.finalText) finalText = item.finalText;
    };
    onEvent?.(cliLifecycleEvent(this.name, this.spec.label, "started", undefined, lifecycleTurn));
    let out = "";
    try {
      out = onEvent
        ? await runStream(this.spec.command, args, cwd, "", handle, opts?.signal)
        : await run(this.spec.command, args, cwd, "", opts?.signal);
      onEvent?.(cliLifecycleEvent(this.name, this.spec.label, "completed", undefined, lifecycleTurn));
    } catch (e: any) {
      onEvent?.(cliLifecycleEvent(this.name, this.spec.label, "failed", String(e?.message ?? e), lifecycleTurn));
      throw e;
    }
    if (!onEvent) for (const line of out.split(/\r?\n/)) if (line.trim()) handle(line);
    if (failure && !finalText && !parts.length) throw new Error(failure);
    if (nativeContinuity && !sessionId.startsWith("__oneshot_") && nativeId && nativeId !== previous) this.bindSession(sessionId, nativeId);
    if (usage && !usage.model) usage.model = opts?.model;
    return { text: (finalText || parts.join("") || out).trim(), usage };
  }
  async oneShot(text: string, opts?: SendOpts): Promise<AgentReply> { return this.send(`__oneshot_${randomUUID()}`, text, ONESHOT_CWD, opts); }
}

const structuredCaps = (over: Partial<AgentCapabilities> = {}): AgentCapabilities => ({
  ...LIMITED_CAPABILITIES, permissionMode: agentPermissionMode(), stream: "delta", tools: true, nativeSessions: true, nativeResume: true,
  files: true, attachments: ["text", "file", "image"], oneShot: true, remote: true,
  modelCatalog: "provider_dynamic", modelControl: "per_turn", sessionContinuity: "native_id", toolLifecycle: "start_only", ...over,
});

export function buildGeminiArgs(text: string, _cwd: string, sid?: string, opts?: SendOpts): string[] { const a = ["--output-format", "stream-json", ...permissionArgs("gemini", effectivePermissionMode(opts))]; if (sid) a.push("--resume", sid); const model = safeProviderValue(opts?.model); if (model) a.push("--model", model); a.push("--prompt", text); return a; }
export function buildCursorArgs(text: string, _cwd: string, sid?: string, opts?: SendOpts): string[] { const a = ["--print", "--output-format", "stream-json", ...permissionArgs("cursor", effectivePermissionMode(opts))]; if (sid) a.push("--resume", sid); const model = safeProviderValue(opts?.model); if (model) a.push("--model", model); a.push(text); return a; }
export function buildCopilotArgs(text: string, cwd: string, sid?: string, opts?: SendOpts): string[] { const a = ["--prompt", text, "--output-format=json", "--stream=on", "--no-ask-user", "-C", cwd, ...permissionArgs("copilot", effectivePermissionMode(opts))]; if (sid) a.push(`--resume=${sid}`); const model = safeProviderValue(opts?.model), effort = safeIdent(opts?.effort); if (model) a.push(`--model=${model}`); if (effort) a.push(`--effort=${effort}`); return a; }
export function buildOpenCodeArgs(text: string, _cwd: string, sid?: string, opts?: SendOpts): string[] { const a = ["run", "--format", "json", ...permissionArgs("opencode", effectivePermissionMode(opts))]; if (sid) a.push("--session", sid); const model = safeProviderValue(opts?.model), effort = safeProviderValue(opts?.effort); if (model) a.push("--model", model); if (effort) a.push("--variant", effort); a.push(text); return a; }
export function buildClineArgs(text: string, cwd: string, _sid?: string, opts?: SendOpts): string[] { const a = ["--json", ...permissionArgs("cline", effectivePermissionMode(opts)), "--cwd", cwd]; const model = safeProviderValue(opts?.model), effort = safeIdent(opts?.effort); if (model) a.push("--model", model); if (effort) a.push("--thinking", effort); a.push(text); return a; }
export function buildQwenArgs(text: string, _cwd: string, sid?: string, opts?: SendOpts): string[] { const a = ["--output-format", "stream-json", "--include-partial-messages", ...permissionArgs("qwen", effectivePermissionMode(opts))]; if (sid) a.push("--resume", sid); const model = safeProviderValue(opts?.model); if (model) a.push("--model", model); a.push("--prompt", text); return a; }
export function buildContinueArgs(text: string, opts?: SendOpts): string[] { const a = ["-p", text, "--format", "json", ...permissionArgs("continue", effectivePermissionMode(opts))]; const model = safeProviderValue(opts?.model); if (model) a.push("--model", model); return a; }
export function buildKiroArgs(text: string, opts?: SendOpts): string[] { const a = ["chat", "--no-interactive", ...permissionArgs("kiro", effectivePermissionMode(opts))]; const effort = safeIdent(opts?.effort); if (effort) a.push("--effort", effort); a.push(text); return a; }

export class GeminiCliAdapter extends StructuredCliAdapter {
  private capsCache?: { at: number; value: AgentCaps };
  private apiModelsCache?: { at: number; value: ModelInfo[] };
  private readonly validatedModels = new Set<string>();

  constructor() { super({ id: "gemini", label: "Google Gemini CLI", command: "gemini", parser: parseGeminiCliEvent, source: "gemini stream-json", capabilities: structuredCaps({ usage: true, mcp: true, commands: true, skills: true, toolLifecycle: "full" }), args: buildGeminiArgs }); }

  override async capabilities(): Promise<AgentCaps> {
    const now = Date.now();
    if (this.capsCache && now - this.capsCache.at < 60 * 60_000) return this.capsCache.value;
    const byId = new Map<string, ModelInfo>();
    const auto: ModelInfo = { id: "auto", label: "Automático (Gemini CLI)", efforts: [], effortsVerified: true, selectable: true, source: "cli" };
    byId.set(auto.id, auto);
    const apiKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
    if (apiKey) {
      try {
        const apiModels = this.apiModelsCache && now - this.apiModelsCache.at < 60 * 60_000
          ? this.apiModelsCache.value
          : await fetchGeminiApiModels(apiKey);
        this.apiModelsCache = { at: now, value: apiModels };
        for (const model of apiModels) byId.set(model.id, { ...model, selectable: this.validatedModels.has(model.id) });
      } catch { /* API catalog is optional; the CLI/configured path remains available. */ }
    }
    const configured = geminiConfiguredModel();
    if (configured && !byId.has(configured)) {
      byId.set(configured, {
        id: configured,
        label: `${configured} (configurado)`,
        efforts: [],
        effortsVerified: false,
        selectable: this.validatedModels.has(configured),
        source: "config",
      });
    }
    for (const id of this.validatedModels) if (!byId.has(id)) {
      byId.set(id, { id, label: id, efforts: [], effortsVerified: false, selectable: true, source: "cli" });
    }
    const models = [...byId.values()];
    const configuredIsSelectable = configured === "auto" || !!configured && byId.get(configured)?.selectable !== false;
    const value: AgentCaps = { models, defaultModel: configuredIsSelectable ? configured : "auto", autoModel: true };
    this.capsCache = { at: now, value };
    return value;
  }

  override async available(): Promise<boolean> {
    return !!(await cliVersion("gemini")) && geminiAuthConfigured();
  }

  override async descriptor(): Promise<AgentDescriptor> {
    const descriptor = await super.descriptor();
    const version = descriptor.cli.version;
    if (!version) return { ...descriptor, support: "not_installed", reason: "CLI gemini não encontrado nesta máquina" };
    if (!geminiAuthConfigured()) return { ...descriptor, support: "unauthenticated", reason: "CLI Gemini encontrado, mas não há chave Google, credencial OAuth local ou configuração Vertex/ADC" };
    if (!this.validatedModels.size) return { ...descriptor, support: "unverified", reason: "credencial Gemini detectada; valide explicitamente um modelo nesta máquina" };
    return { ...descriptor, support: "limited", reason: `canary Gemini concluído para ${[...this.validatedModels].join(", ")}; paridade completa do CLI ainda não foi certificada` };
  }

  invalidateCapabilities(): void {
    this.capsCache = undefined;
    this.apiModelsCache = undefined;
    // A prova foi feita pelo CLI desta máquina. Recatálogo não apaga uma prova explícita; um novo
    // canary pode substituí-la quando o usuário quiser testar outra conta/modelo.
  }

  async validateModel(model?: string): Promise<ModelValidationResult> {
    const checkedAt = Date.now();
    const raw = typeof model === "string" ? model.trim() : "";
    const requested = raw ? normalizeGeminiModel(raw) : (geminiConfiguredModel() || "auto");
    const fail = (source: ModelValidationResult["source"], message: string): ModelValidationResult => ({ ok: false, agent: "gemini", model: requested || raw || "auto", source, message, checkedAt });
    if (raw && !requested) return fail("unavailable", "O identificador do modelo contém caracteres inválidos.");
    if (!(await cliVersion("gemini"))) return fail("unavailable", "O CLI gemini não está instalado nesta máquina.");
    if (!geminiAuthConfigured()) return fail("unavailable", "O Gemini não está autenticado nesta máquina.");
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 45_000);
    timer.unref?.();
    try {
      const output = await run("gemini", geminiProbeArgs(requested!), homedir(), "", controller.signal);
      const parsed = parseGeminiProbeOutput(output);
      if (parsed.error || !parsed.text.trim()) return fail("cli_probe", parsed.error || "O Gemini CLI não devolveu uma resposta.");
      this.validatedModels.add(requested!);
      this.capsCache = undefined;
      const active = parsed.activeModel || requested;
      return { ok: true, agent: "gemini", model: requested!, activeModel: active, source: "cli_probe", message: `Modelo ${requested} respondeu ao teste curto do Gemini.`, checkedAt };
    } catch (error) {
      if (timedOut) return fail("cli_probe", "A validação do Gemini excedeu 45 segundos e foi cancelada.");
      const message = String((error as any)?.message || error || "falha no Gemini CLI").replace(/(?:AIza[0-9A-Za-z_-]{20,}|(?:api[_ -]?key|token)\s*[:=]\s*[^\s,;]+)/gi, "[credencial omitida]").slice(0, 500);
      return fail("cli_probe", `O Gemini CLI recusou o modelo: ${message}`);
    } finally { clearTimeout(timer); }
  }
}
export class CursorAgentAdapter extends StructuredCliAdapter {
  constructor() { super({ id: "cursor", label: "Cursor Agent", command: "cursor-agent", parser: parseCursorCliEvent, source: "cursor stream-json", capabilities: structuredCaps({ thinking: false, usage: false, toolLifecycle: "full" }), args: buildCursorArgs }); }
}
export class CopilotCliAdapter extends StructuredCliAdapter {
  constructor() { super({ id: "copilot", label: "GitHub Copilot CLI", command: "copilot", parser: parseCopilotCliEvent, source: "copilot JSONL", capabilities: structuredCaps({ usage: true, mcp: true, skills: true, modelCatalog: "runtime" }), args: buildCopilotArgs }); }
  override async capabilities(): Promise<AgentCaps> {
    try {
      const out = await run("copilot", ["help"], homedir(), "");
      const models = parseCopilotHelpModels(out);
      return { models, defaultModel: models.find((m) => m.id === process.env.COPILOT_MODEL)?.id, autoModel: true };
    } catch { return { models: [], autoModel: true }; }
  }
}
export class OpenCodeAdapter extends StructuredCliAdapter {
  constructor() { super({ id: "opencode", label: "OpenCode", command: "opencode", parser: parseOpenCodeCliEvent, source: "opencode JSON", capabilities: structuredCaps({ usage: true, cost: "estimated_api_equivalent", mcp: true, commands: true, skills: true, modelCatalog: "runtime", toolLifecycle: "full" }), args: buildOpenCodeArgs }); }
  override async capabilities(): Promise<AgentCaps> {
    try {
      const out = await run("opencode", ["models"], homedir(), "");
      const models = out.split(/\r?\n/).map((id) => id.trim()).filter((id) => /^[^\s/]+\/[^\s]+$/.test(id)).map((id) => ({ id, label: id, efforts: [] }));
      return { models, autoModel: true };
    } catch { return { models: [], autoModel: true }; }
  }
}
export class ClineCliAdapter extends StructuredCliAdapter {
  constructor() { super({ id: "cline", label: "Cline CLI", command: "cline", parser: parseClineCliEvent, source: "cline --json", capabilities: structuredCaps({ thinking: true, usage: false, mcp: true, skills: true, nativeSessions: false, nativeResume: false, sessionContinuity: "jarvis_history", modelCatalog: "configured" }), args: buildClineArgs }); }
}
export class QwenCodeAdapter extends StructuredCliAdapter {
  constructor() { super({ id: "qwen", label: "Qwen Code", command: "qwen", parser: parseQwenCliEvent, source: "qwen stream-json", capabilities: structuredCaps({ thinking: true, usage: true, plans: true, subagents: true, mcp: true, skills: true, toolLifecycle: "full", modelCatalog: "configured" }), args: buildQwenArgs }); }
}

/** Extract a useful terminal response from final-only JSON without exposing the envelope in chat. */
export function finalOnlyText(output: string): string {
  const raw = output.trim(); if (!raw) return "";
  const pick = (value: any): string => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) { for (const item of [...value].reverse()) { const found = pick(item); if (found) return found; } return ""; }
    if (!value || typeof value !== "object") return "";
    for (const key of ["response", "result", "answer", "text", "content", "message", "output"]) { const found = pick(value[key]); if (found) return found; }
    return "";
  };
  try { return pick(JSON.parse(raw)).trim() || raw; } catch { return raw; }
}

/** Detectable but intentionally final-only: these CLIs do not expose a verified live tool stream. */
class LimitedFinalCliAdapter implements AgentAdapter {
  constructor(readonly name: string, private label: string, private command: string, private args: (text: string, opts?: SendOpts) => string[], protected declaredCapabilities: AgentCapabilities) {}
  sessionContinuity(): SessionContinuity { return this.declaredCapabilities.sessionContinuity; }
  async capabilities(): Promise<AgentCaps> { return { models: [], autoModel: true }; }
  async available(): Promise<boolean> { return !!(await cliVersion(this.command)); }
  async send(sessionId: string, text: string, cwd: string, opts?: SendOpts, onEvent?: OnEvent): Promise<AgentReply> {
    if (opts?.managed) managedAdapterSecurityArgs(this.name, opts.managed);
    if (opts?.model && this.declaredCapabilities.modelControl !== "per_turn") throw new Error(`o agente ${this.name} não permite selecionar modelo por turno; configure o modelo na própria CLI`);
    validateModelSelection(await this.capabilities(), opts);
    const prompt = this.declaredCapabilities.sessionContinuity === "jarvis_history" ? withManagedHistory(text, opts?.history, { contextWindowTokens: opts?.contextWindowTokens }) : text;
    const lifecycleTurn = opts?.turnId || sessionId;
    onEvent?.(cliLifecycleEvent(this.name, this.label, "started", undefined, lifecycleTurn));
    try {
      const out = await run(this.command, this.args(prompt, opts), cwd, "", opts?.signal);
      onEvent?.(cliLifecycleEvent(this.name, this.label, "completed", undefined, lifecycleTurn));
      return { text: finalOnlyText(out) };
    } catch (e: any) {
      onEvent?.(cliLifecycleEvent(this.name, this.label, "failed", String(e?.message ?? e), lifecycleTurn));
      throw e;
    }
  }
  async descriptor(): Promise<AgentDescriptor> { const version = await cliVersion(this.command); return makeDescriptor({ id: this.name, label: this.label, command: this.command, version, support: version ? "limited" : "not_installed", reason: version ? "execução headless disponível com lifecycle de processo Jarvis; fornecedor não expõe lifecycle estruturado de ferramentas" : `CLI ${this.command} não encontrado`, capabilities: this.declaredCapabilities, caps: await this.capabilities() }); }
}
const finalToolCaps = (over: Partial<AgentCapabilities> = {}): AgentCapabilities => ({
  ...LIMITED_CAPABILITIES, permissionMode: agentPermissionMode(), tools: true, files: true, oneShot: true, remote: true,
  modelCatalog: "configured", modelControl: "per_turn", sessionContinuity: "jarvis_history", toolLifecycle: "unobservable", ...over,
});
export class ContinueCliAdapter extends LimitedFinalCliAdapter {
  constructor() { super("continue", "Continue CLI", "cn", buildContinueArgs, finalToolCaps({ mcp: true, skills: true, commands: true })); }
}
export class KiroCliAdapter extends LimitedFinalCliAdapter {
  constructor() { super("kiro", "Kiro CLI", "kiro-cli", buildKiroArgs, finalToolCaps({ modelCatalog: "runtime", modelControl: "configuration_only", mcp: true, skills: true, commands: true })); }
  override async capabilities(): Promise<AgentCaps> {
    try {
      const raw = await run("kiro-cli", ["chat", "--list-models", "--format", "json"], homedir(), "");
      const parsed = JSON.parse(raw); const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
      const models = items.map((x: any): ModelInfo => typeof x === "string" ? { id: x, label: x, efforts: [], selectable: false, source: "cli" } : {
        id: String(x.id || x.modelId || x.name || ""), label: String(x.label || x.displayName || x.name || x.id || ""),
        efforts: Array.isArray(x.efforts || x.supportedEfforts) ? [...(x.efforts || x.supportedEfforts)] : [], effortsVerified: false,
        selectable: false, source: "cli" as const,
      }).filter((x: ModelInfo) => !!x.id);
      return { models, autoModel: true };
    } catch { return { models: [], autoModel: true }; }
  }
}
export class AntigravityCliAdapter extends LimitedFinalCliAdapter {
  constructor() { super("antigravity", "Google Antigravity CLI", "agy", (text) => [text], { ...LIMITED_CAPABILITIES, tools: true, files: true, diffs: true, plans: true, subagents: false, mcp: true, skills: true, commands: true, oneShot: false, remote: false, modelCatalog: "none", modelControl: "none", sessionContinuity: "none", toolLifecycle: "unobservable" }); }
  override async available(): Promise<boolean> { return false; }
  override async send(): Promise<AgentReply> { throw new Error("Antigravity CLI não expõe um modo headless estruturado verificável; use o TUI agy diretamente"); }
  override async descriptor(): Promise<AgentDescriptor> { const version = await cliVersion("agy"); return makeDescriptor({ id: this.name, label: "Google Antigravity CLI", command: "agy", version, support: version ? "limited" : "not_installed", reason: version ? "TUI e transcripts detectáveis, mas sem envio headless público; execução pelo Jarvis permanece desativada" : "CLI agy não encontrado", capabilities: this.declaredCapabilities, caps: await this.capabilities() }); }
}

// ---------------------------------------------------------------------------

/**
 * Aider (https://aider.chat) — a pluggable, final-only agent running one headless message per turn.
 * It remains explicitly LIMITED; the structured adapters above are the template for live parity.
 *
 * WRITTEN TO SPEC — VERIFY ON FIRST RUN (it was authored without a local `aider` to test against):
 *  - Requires `aider` on PATH and a model key in the env / ~/.aider.conf.yml (aider picks the provider).
 *  - Runs inside a git repo (aider expects one); a non-repo cwd may make it warn/refuse.
 *  - CONTINUITY is injected from the bounded Jarvis session history. We intentionally do NOT use
 *    aider's cwd-global `--restore-chat-history`, which would mix two Jarvis sessions in one repo.
 *  - No streaming/tool events yet (final text only).
 *  - The configured model (AIDER_MODEL or top-level ~/.aider.conf.yml `model:`) is discoverable;
 *    the full provider-spanning catalog remains dynamic and is never hardcoded.
 * Flags used: --message (one-shot), --yes-always (auto-confirm), --no-stream + --no-pretty (clean
 * stdout capture), --model (optional). Adjust here if a flag
 * name differs in your aider version.
 */
export class AiderAdapter implements AgentAdapter {
  readonly name = "aider";
  sessionContinuity(): SessionContinuity { return "jarvis_history"; }
  async capabilities(): Promise<AgentCaps> {
    const configured = aiderConfiguredModel();
    return { models: configured ? [{ id: configured, label: configured, efforts: [], source: "config" }] : [], defaultModel: configured, autoModel: !configured };
  }
  async available(): Promise<boolean> {
    try { const r = await runRaw("aider", ["--version"], homedir(), ""); return r.code === 0; }
    catch { return false; }
  }
  async send(_sessionId: string, text: string, cwd: string, opts?: SendOpts): Promise<AgentReply> {
    validateModelSelection(await this.capabilities(), opts);
    // The chat message goes via --message-file, not --message <text>: the text is user input, and on
    // the old shell:true path a message with `;`/`&`/`$()` ran as a shell command. A temp file keeps
    // it entirely off the command line (belt-and-braces with spawnCli's shell:false).
    const mf = tempTextFile("jarvis_aider", withManagedHistory(text, opts?.history, { contextWindowTokens: opts?.contextWindowTokens }));
    try {
      const args = buildAiderInvocationArgs(mf.path, opts);
      const out = await run("aider", args, cwd, "", opts?.signal);
      return { text: out.trim() };
    } finally { mf.cleanup(); }
  }
  async oneShot(text: string, opts?: SendOpts): Promise<AgentReply> {
    // stateless throwaway (no history restore, no commits) in the excluded oneshot dir
    const mf = tempTextFile("jarvis_aider", text);
    try {
      const args = ["--message-file", mf.path, "--no-stream", "--no-pretty", "--no-auto-commits", ...permissionArgs("aider", effectivePermissionMode(opts))];
      const model = safeProviderValue(opts?.model); if (model) args.push("--model", model);
      const out = await run("aider", args, ONESHOT_CWD, "");
      return { text: out.trim() };
    } finally { mf.cleanup(); }
  }
  async descriptor(): Promise<AgentDescriptor> {
    const version = await cliVersion("aider");
    return makeDescriptor({
      id: this.name, label: "Aider", command: "aider", version,
      support: version ? "limited" : "not_installed",
      reason: version ? "continuidade isolada pelo Jarvis; saída final sem lifecycle estruturado ou usage verificável" : "CLI aider não encontrado",
      capabilities: finalToolCaps({ modelCatalog: "configured" }), caps: await this.capabilities(), source: "config",
    });
  }
}

export function aiderConfiguredModel(configText?: string): string | undefined {
  const envModel = safeProviderValue(process.env.AIDER_MODEL);
  if (envModel) return envModel;
  try {
    const text = configText ?? readFileSync(join(homedir(), ".aider.conf.yml"), "utf8");
    return safeProviderValue(/^\s*model\s*:\s*["']?([^\s"'#]+)["']?\s*(?:#.*)?$/m.exec(text)?.[1]);
  } catch { return undefined; }
}

// ---------------------------------------------------------------------------

/** Resolve a bare command to an absolute path via PATH (+ PATHEXT on Windows). Returns the name
 *  unchanged when nothing matches (spawn then surfaces a clear ENOENT) or when it's already a path.
 *  Cached per name. This is what lets us drop shell:true (below) without losing the shell's PATH
 *  lookup — the shell was only ever needed to FIND the binary, never to parse our arguments. */
const binCache = new Map<string, string>();

async function cliVersion(cmd: string): Promise<string | undefined> {
  try {
    const r = await runRaw(cmd, ["--version"], homedir(), "");
    if (r.code !== 0) return undefined;
    return (r.stdout || r.stderr).trim().split(/\r?\n/)[0]?.slice(0, 120) || "unknown";
  } catch { return undefined; }
}

function makeDescriptor(opts: {
  id: string;
  label: string;
  command: string;
  version?: string;
  support: SupportLevel;
  reason?: string;
  capabilities: AgentCapabilities;
  caps: AgentCaps;
  source?: ModelSource;
}): AgentDescriptor {
  const discoveredAt = Date.now();
  const source = opts.source || "fallback";
  const models: ModelDescriptor[] = opts.caps.models.map((m) => ({
    id: m.id,
    label: m.label || m.id,
    source: m.source || source,
    visibility: "public",
    contextTokens: m.context,
    efforts: [...m.efforts],
    defaultEffort: m.defaultEffort,
    effortsVerified: m.effortsVerified,
    contextVerified: m.contextVerified,
    selectable: m.selectable ?? opts.capabilities.modelControl === "per_turn",
    modalities: opts.capabilities.attachments.includes("image") ? ["text", "image", "file"] : ["text", "file"],
    discoveredAt,
  }));
  return {
    id: opts.id,
    label: opts.label,
    support: opts.support,
    reason: opts.reason,
    cli: { command: opts.command, version: opts.version },
    capabilities: effectiveCaps(opts.capabilities),
    models,
    defaultModel: opts.caps.defaultModel,
    execution: (EXECUTION_ADAPTER_PROFILES as Partial<Record<string, import("./execution-adapters.js").CertifiedExecutionAdapterProfile>>)[opts.id],
    discoveredAt,
  };
}
function resolveBin(cmd: string): string {
  if (cmd.includes("/") || cmd.includes("\\")) return cmd; // already an explicit path
  const cached = binCache.get(cmd); if (cached) return cached;
  const win = platform() === "win32";
  const exts = win ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  const dirs = (process.env.PATH || "").split(win ? ";" : ":").filter(Boolean);
  for (const dir of dirs) for (const ext of exts) {
    const full = join(dir, cmd + ext);
    if (existsSync(full)) { binCache.set(cmd, full); return full; }
  }
  return cmd;
}
/**
 * Spawn a CLI with NO shell, EVER. The command's arguments (which include user-controlled text on
 * some adapters) are passed as a raw argv array, so shell metacharacters (`;`, `&`, `$()`, backticks,
 * quotes) are inert — this is the fix for the shell-injection that shell:true allowed. A Windows
 * .cmd/.bat shim isn't directly executable, so it's run through cmd.exe explicitly (cmd.exe is the
 * real executable we spawn; the script + args remain a quoted array, never a concatenated string).
 */
function spawnCli(cmd: string, args: string[], cwd: string): ChildProcess {
  const bin = resolveBin(cmd);
  // Segredos do cofre não descem para a IA (ver childProcessEnv): `env` undefined = herança de sempre.
  const env = childProcessEnv();
  if (platform() === "win32" && /\.(cmd|bat)$/i.test(bin)) {
    return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", bin, ...args], { cwd, windowsHide: true, env });
  }
  return spawn(bin, args, { cwd, windowsHide: true, env });
}
/** Write `text` to a throwaway temp file and hand back its path + a cleanup fn. Lets an adapter pass
 *  a prompt via `--message-file` instead of on the command line, so the text never becomes argv. */
function tempTextFile(prefix: string, text: string): { path: string; cleanup: () => void } {
  const path = join(tmpdir(), `${prefix}_${randomUUID()}.txt`);
  writeFileSync(path, text);
  return { path, cleanup: () => { try { unlinkSync(path); } catch { /* already gone */ } } };
}

/** Janela que o Jarvis ainda dá ao `close` DEPOIS de o processo ter saído, só para drenar o que
 *  sobrou no buffer do pipe.
 *
 *  POR QUE ISSO EXISTE: no Node, `close` só dispara quando o filho saiu **E** todo stdio herdado
 *  fechou. Um NETO que herdou o pipe — um `npm run dev`/vite que o agente deixou de pé, um watcher,
 *  um daemon — segura a ponta de escrita para sempre, e o turno ficava "rodando" eternamente mesmo
 *  com o CLI já morto. Medido nesta instalação (2026-09-23, sessão codex 6fda1c58): o agente
 *  terminou às 15:57 com a resposta pronta, três dev servers órfãos ficaram com o pipe, e o turno
 *  só fechou 2h15 depois — quando os órfãos foram mortos à mão. A resposta foi descartada junto.
 *
 *  Depois do `exit` não falta mais NADA do trabalho: falta no máximo esvaziar o buffer. Por isso a
 *  janela é curta e fixa — ela não espera o agente, espera bytes. */
const STDIO_DRAIN_MS = 2_000;

/**
 * Quanto o Claude espera os agentes em SEGUNDO PLANO antes de encerrá-los (2026-10-28).
 *
 * No modo `-p` (o que o Jarvis usa) o próprio Claude Code tem um teto: passado esse tempo depois de o
 * agente principal parar de falar, ele interrompe todos os subagentes ainda rodando — "Background
 * tasks still running after …s; terminating". O padrão bate com 10 min, e foi exatamente o que apagou
 * o trabalho do SyNous em 28/10: 13 dos 22 agentes de um ultracode (US$ 70) cortados juntos às 15:48:43, dez
 * minutos depois da última fala do principal, com "Ainda faltam os resultados dos 4 agentes".
 * Aqui o teto sobe para 3 h (JARVIS_CLAUDE_BG_WAIT_MIN). Não fica infinito de propósito: um agente
 * travado prenderia a sessão para sempre. Quem já definiu CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS manda.
 * Vale para todo `claude` que o Hub e o runner iniciam (o ambiente do processo é herdado).
 */
export const CLAUDE_BG_WAIT_DEFAULT_MIN = 180;
export function claudeBackgroundWaitMs(env: NodeJS.ProcessEnv = process.env): number {
  const min = Number(env.JARVIS_CLAUDE_BG_WAIT_MIN);
  return Math.round((Number.isFinite(min) && min > 0 ? min : CLAUDE_BG_WAIT_DEFAULT_MIN) * 60_000);
}
if (process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS === undefined) {
  process.env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS = String(claudeBackgroundWaitMs());
}

/** Tempo que o CLI ainda tem para sair sozinho DEPOIS de anunciar que o turno acabou.
 *
 *  O `close`/`exit` é o sinal do sistema operacional; este é o sinal do PROTOCOLO (o `turn.completed`
 *  do codex, o `result` do claude). Quando o CLI declara fim e mesmo assim não morre — hook de
 *  `notify`, MCP stdio que não encerra, teardown travado — não há mais nada a esperar: o Jarvis
 *  derruba a árvore e entrega o que o agente já produziu, em vez de ficar pendurado para sempre. */
const FINISHED_EXIT_GRACE_MS = 60_000;

/** Encerra a Promise no `exit` do processo (com uma janela curta para drenar o pipe) em vez de
 *  depender só do `close`. Ver STDIO_DRAIN_MS para o porquê. */
export function settleOnExit(
  p: { stdout: { destroy(): void } | null; stderr: { destroy(): void } | null },
  emitter: { on: (ev: string, fn: (...a: any[]) => void) => unknown },
  finish: (code: number | null, drained: boolean) => void,
  drainMs = STDIO_DRAIN_MS,
): void {
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = (code: number | null, drained: boolean): void => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    if (!drained) { try { p.stdout?.destroy(); } catch { /* já fechado */ } try { p.stderr?.destroy(); } catch { /* já fechado */ } }
    finish(code, drained);
  };
  emitter.on("close", (code: number | null) => settle(code, true));
  emitter.on("exit", (code: number | null) => {
    if (settled) return;
    timer = setTimeout(() => settle(code, false), drainMs);
    timer.unref?.();
  });
}

export interface RunResult { code: number; stdout: string; stderr: string }
/**
 * Raw spawn: resolves with the outcome and lets the caller judge it. Rejects only when the
 * process could not run at all (missing binary), never for a non-zero exit.
 *
 * Use this when the two streams mean different things to you — e.g. `codex login status` exits 0
 * and prints its answer to STDERR, while `codex exec` prints the reply to STDOUT and a banner to
 * STDERR. A helper that collapses both into one string cannot serve both.
 */
function runRaw(cmd: string, args: string[], cwd: string, stdin: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const p = spawnCli(cmd, args, cwd);
    let out = "";
    let err = "";
    p.stdout!.on("data", (d) => (out += d.toString()));
    p.stderr!.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    if (stdin) p.stdin!.write(stdin);
    p.stdin!.end();
    p.on("close", (code) => resolve({ code: code ?? -1, stdout: out, stderr: err }));
  });
}
/**
 * Success is the EXIT CODE — not whether anything reached stdout. The old rule ("resolve if
 * stdout is non-empty, otherwise reject") was wrong in both directions: it called a successful
 * command that reports on stderr a failure (which is why `codex login status` never registered
 * and codex therefore never showed as available, on any machine), and it called a failing command
 * that had printed to stdout a success. Returns stdout, because that is where a CLI puts its
 * output; callers that need stderr use runRaw and say so.
 */
function run(cmd: string, args: string[], cwd: string, stdin: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawnCli(cmd, args, cwd);
    const wasAborted = wireAbort(p, signal);
    // Abort encerra a Promise NA HORA — não espera o 'close' do processo. killTree (via wireAbort) mata
    // a árvore, mas se um subprocesso do CLI (ex.: codex) re-parenta ou segura o pipe de stdout, o
    // 'close' demora — ou nunca vem — e o turno ficava "travado pra sempre" ao cancelar (clicar parar de
    // novo é inócuo: o signal já está abortado). Rejeitando já, o turno termina na hora; o processo é
    // morto em best-effort e o reaper de pai-morto limpa qualquer resto.
    if (signal) { if (signal.aborted) reject(new Error(ABORTED)); else signal.addEventListener("abort", () => reject(new Error(ABORTED)), { once: true }); }
    let out = "";
    let err = "";
    p.stdout!.on("data", (d) => (out += d.toString()));
    p.stderr!.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    if (stdin) p.stdin!.write(stdin);
    p.stdin!.end();
    settleOnExit(p, p, (code) => {
      if (wasAborted()) reject(new Error(ABORTED));
      else if (code === 0) resolve(out);
      else reject(new Error(cliErrorMessage(err.trim() || out.trim(), `${cmd} exited with ${code}`)));
    });
  });
}

/** O que uma linha do stream diz sobre o turno — o contrato entre o parser do adaptador e runStream.
 *  - `true`: o agente ANUNCIOU que o turno acabou (o `turn.completed` do codex, o `result` do claude).
 *    A partir daí o CLI tem FINISHED_EXIT_GRACE_MS para sair sozinho; depois a árvore é derrubada.
 *  - `"resumed"`: DEPOIS de um anúncio de fim, o CLI começou OUTRO turno no mesmo processo. O prazo
 *    é desarmado — o anúncio anterior não era o fim. Ver JRV-42: no `--resume` o claude processa um
 *    `task_notification` velho como mini-turno, emite um `result` vazio e só ENTÃO roda o pedido real;
 *    tratar aquele primeiro `result` como fim matava o trabalho real 60 s depois.
 *  - `"held"`: fim anunciado, mas o CLI ainda tem tarefas em SEGUNDO PLANO (workflow, Monitor) e segue
 *    vivo esperando por elas. O prazo vira `heldGraceMs` (o teto do próprio CLI para essa espera + folga),
 *    não os 60 s — derrubar ali matava o trabalho em andamento (04/11, revisão em 14 etapas).
 *  - nada: linha comum, não muda o prazo. */
export type StreamLineSignal = boolean | "resumed" | "held" | void;

/** Like run(), but calls onLine for each complete stdout line as it arrives (NDJSON stream).
 *  Ver StreamLineSignal para o que `onLine` pode devolver. `finishedGraceMs` só existe para os testes
 *  exercitarem o prazo de verdade (com processo real) sem esperar um minuto. */
/** Entrada que continua aberta depois do prompt (claude `--input-format stream-json`): quem recebe
 *  escreve mensagens novas e FECHA quando o turno acaba — sem fechar, o CLI espera mais entrada para sempre. */
export interface LiveInput { write(data: string): void; end(): void }

export function runStream(cmd: string, args: string[], cwd: string, stdin: string, onLine: (line: string) => StreamLineSignal, signal?: AbortSignal, finishedGraceMs = FINISHED_EXIT_GRACE_MS, liveInput?: (input: LiveInput) => void, heldGraceMs = claudeBackgroundWaitMs() + 10 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawnCli(cmd, args, cwd);
    const wasAborted = wireAbort(p, signal);
    // Rejeita NA HORA no abort (ver run()): sem isso, o cancelamento de um turno com stream (codex/claude)
    // dependia do 'close', que trava se um subprocesso segura o pipe — o "não para / demora uma era".
    if (signal) { if (signal.aborted) reject(new Error(ABORTED)); else signal.addEventListener("abort", () => reject(new Error(ABORTED)), { once: true }); }
    let out = "";
    let buf = "";
    let err = "";
    // Armado quando o agente ANUNCIA o fim do turno (ver StreamLineSignal). Só então existe prazo: antes
    // disso o CLI pode legitimamente levar horas, e nenhum relógio do Jarvis tem o direito de opinar.
    // `announcedEnd` é separado do timer de propósito: é ele que decide, no fim, se um processo
    // derrubado tinha terminado o turno (resolve com o que já veio) ou não (falha).
    let finishedTimer: ReturnType<typeof setTimeout> | undefined;
    let timerKind: "finished" | "held" | null = null;
    let announcedEnd = false;
    // Um `true` repetido não estende o prazo; trocar de tipo (esperando tarefas <-> fim de verdade) troca.
    const arm = (kind: "finished" | "held"): void => {
      announcedEnd = true;
      if (finishedTimer && timerKind === kind) return;
      if (finishedTimer) clearTimeout(finishedTimer);
      timerKind = kind;
      finishedTimer = setTimeout(() => killTree(p), kind === "held" ? heldGraceMs : finishedGraceMs);
      finishedTimer.unref?.();
    };
    const noteResumed = (): void => {
      announcedEnd = false;
      if (finishedTimer) { clearTimeout(finishedTimer); finishedTimer = undefined; timerKind = null; }
    };
    const signalOf = (line: string): void => {
      const s = onLine(line);
      if (s === true) arm("finished");
      else if (s === "held") arm("held");
      else if (s === "resumed") noteResumed();
    };
    p.stdout!.on("data", (d) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        out += line + "\n";
        if (line.trim()) signalOf(line);
      }
    });
    p.stderr!.on("data", (d) => (err += d.toString()));
    p.on("error", reject);
    p.stdin!.on("error", () => { /* processo saiu com a entrada aberta: o settle trata */ });
    if (stdin) p.stdin!.write(stdin);
    if (liveInput) {
      let ended = false;
      liveInput({
        write: (data) => { if (!ended) p.stdin!.write(data); },
        end: () => { if (!ended) { ended = true; p.stdin!.end(); } },
      });
    } else p.stdin!.end();
    settleOnExit(p, p, (code, drained) => {
      if (finishedTimer) clearTimeout(finishedTimer);
      if (wasAborted()) { reject(new Error(ABORTED)); return; }
      if (drained && buf.trim()) signalOf(buf);
      // Saiu (ou foi derrubado) DEPOIS de anunciar o fim do turno: o trabalho existe e está em `out`.
      // Tratar como falha aqui apagaria justamente a resposta que já tínhamos em mãos.
      if (code === 0 || announcedEnd) resolve(out);
      else reject(new Error(cliErrorMessage(err.trim() || out.trim(), `${cmd} exited with ${code}`)));
    });
  });
}

/** The FULL command/args behind a tool row (untruncated, newlines kept) — surfaced when the user
 *  expands the activity row. Returns undefined when the summary already shows everything. */
function toolDetail(name: string, input: any): string | undefined {
  let full = "";
  if (name === "Bash") full = String(input?.command || "");
  else if (name === "Task" || name === "Agent") full = String(input?.prompt || input?.description || "");
  else if (name === "Grep") full = String(input?.pattern || "");
  else if (name === "WebFetch") full = String(input?.url || "");
  else if (name === "WebSearch") full = String(input?.query || "");
  else { try { full = JSON.stringify(input ?? {}, null, 1); } catch { full = ""; } }
  full = full.trim();
  if (!full || full.length <= 90) return undefined; // o resumo já mostra tudo
  return full.length > 4000 ? full.slice(0, 4000) + "\n… (truncado)" : full;
}

/** Human one-liner for a tool_use (shown as a collapsible activity block). */
function toolArgsKey(name: string, input: any): string | undefined {
  try { return createHash("sha1").update(name + "\0" + JSON.stringify(input ?? {})).digest("hex").slice(0, 16); } catch { return undefined; }
}
function toolSummary(name: string, input: any): string {
  const base = (p: string) => (p || "").split(/[\\/]/).pop() || p;
  try {
    switch (name) {
      case "Bash": return "Bash: " + String(input?.command || "").replace(/\s+/g, " ").slice(0, 90);
      case "Read": return "Lendo " + (base(input?.file_path || input?.path) || "arquivo(s)");
      case "Write": return "Criando " + (base(input?.file_path || input?.path) || "arquivo");
      case "Edit": case "MultiEdit": case "NotebookEdit": return "Editando " + (base(input?.file_path || input?.path) || "arquivo");
      case "Grep": return "Buscando /" + String(input?.pattern || "").slice(0, 40) + "/";
      case "Glob": return "Listando " + String(input?.pattern || "");
      case "Task": case "Agent": return "Subagente: " + String(input?.description || input?.subagent_type || "").slice(0, 60);
      case "WebFetch": return "Abrindo " + String(input?.url || "").slice(0, 60);
      case "WebSearch": return "Pesquisando: " + String(input?.query || "").slice(0, 60);
      default: { const s = JSON.stringify(input || {}); return name + (s && s !== "{}" ? " " + s.slice(0, 60) : ""); }
    }
  } catch { return name; }
}
