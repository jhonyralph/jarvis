/**
 * Durable store for Hub-owned BACKGROUND JOBS — the foundation of "run a long task that survives the
 * one-shot agent turn and auto-continues the session when it finishes".
 *
 * Why it exists: each agent turn is a single `claude -p`/`codex exec` process (packages/core/agents.ts).
 * When the model defers work to its NATIVE background (`run_in_background`), that task dies with the
 * turn's process and the next turn is a fresh `--resume` process with no handle to it — so "I'll
 * continue when it's done" never happens. Instead the agent launches a job HERE: the Hub owns the
 * process (detached, updater-style), records its lifecycle durably, and on the terminal transition
 * injects an autonomous continuation turn into the origin session (see the Hub wiring, not this file).
 *
 * Durability mirrors execution-store.ts: an append-only JSONL journal, one line per lifecycle event,
 * each `appendFileSync`+`fsyncSync`'d so a transition is on physical disk before we act on it. Recovery
 * replays the journal and STOPS at the first torn/inconsistent line (a crash mid-append only loses the
 * incomplete tail, never earlier state). Compaction rewrites the journal from live state via the atomic
 * temp+fsync+rename in persist.ts, dropping old terminal jobs so the file can't grow unbounded.
 *
 * This module is PURE state + persistence: no process spawning, no turn injection. That keeps it fully
 * unit-testable and lets the Hub/Runner own the side effects.
 */
import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeTextAtomic } from "./persist.js";

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
const TERMINAL: ReadonlySet<JobStatus> = new Set<JobStatus>(["succeeded", "failed", "cancelled"]);
export function isTerminalJobStatus(s: JobStatus): boolean { return TERMINAL.has(s); }

/** Allowed lifecycle transitions — mirrors execution-store's guard so a bad event can't corrupt replay. */
const TRANSITIONS: Record<JobStatus, ReadonlySet<JobStatus>> = {
  queued: new Set<JobStatus>(["running", "failed", "cancelled"]),
  running: new Set<JobStatus>(["succeeded", "failed", "cancelled"]),
  succeeded: new Set<JobStatus>(),
  failed: new Set<JobStatus>(),
  cancelled: new Set<JobStatus>(),
};

export interface BackgroundJob {
  jobId: string;
  /** Session to auto-continue when the job reaches a terminal state. */
  originSessionId: string;
  /** Runner that owns the session/process — "local" for the Hub machine. */
  runnerId: string;
  command: string;
  cwd: string;
  status: JobStatus;
  createdAt: number;
  updatedAt: number;
  /** Real PID of the detached worker, self-registered after spawn (the `cmd /c start /b` pid is useless). */
  pid?: number;
  exitCode?: number;
  /** Bounded tail of the job's output, fed into the continuation turn. */
  resultSummary?: string;
  /** True once the auto-continuation turn has been injected — idempotency against double-fire. */
  continued?: boolean;
  /** Quando o dono dispensou o job do painel. Só terminal pode ser dispensado, e dispensar é só
   *  visual: não cancela nada, não desfaz a continuação. Existe porque um job concluído ficava na
   *  tela até a janela de retenção expirar, sem nenhuma forma de tirá-lo da frente. */
  dismissedAt?: number;
  /** How many auto-continuations deep this chain is — anti-loop guard, carried from the origin turn. */
  autoContinueDepth: number;
  /** De quem era o turno que pediu o job (identidade, ver auth.identityOf). A continuação roda como essa
   *  pessoa: sem isto, o job de um membro voltava como turno do dono, com as ferramentas do dono. */
  principalId?: string;
}

type JobEvent =
  | { k: "created"; at: number; job: Omit<BackgroundJob, "updatedAt" | "continued"> }
  | { k: "pid"; at: number; jobId: string; pid: number }
  | { k: "status"; at: number; jobId: string; status: JobStatus; exitCode?: number; resultSummary?: string }
  | { k: "continued"; at: number; jobId: string }
  | { k: "dismissed"; at: number; jobId: string };

export interface CreateJobInput {
  jobId?: string;
  originSessionId: string;
  runnerId?: string;
  command: string;
  cwd: string;
  autoContinueDepth?: number;
  principalId?: string;
}

export interface BackgroundJobStoreOptions {
  /** Storage dir; defaults to ~/.jarvis/hub. Tests pass a temp dir. */
  dir?: string;
  now?: () => number;
  /** Drop terminal jobs older than this on compaction (default 24h). 0 = keep all. */
  retainTerminalMs?: number;
  /** Compact once the journal passes this many appended events (default 500). */
  compactEvery?: number;
}

/** Default ceiling on how many times a single chain may auto-continue itself (background→continue→…). */
export const DEFAULT_MAX_AUTO_CONTINUE_DEPTH = 8;

/**
 * System-prompt addendum that teaches the agent to hand long tasks to Jarvis instead of its native
 * background (which dies with the one-shot turn). Injected on non-managed turns; the Hub parses the
 * `jarvis-run` block from the reply (parseBackgroundRunDirectives), runs it durably, and opens a new
 * turn with the result. Keep it short — it costs prompt tokens on every turn.
 *
 * O que vive e o que morre foi MEDIDO de novo no Claude Code 2.1.312 em modo `-p` (2026-11-04): shell em
 * segundo plano (Bash `run_in_background`), Monitor e Workflow continuam vivos depois da resposta — a CLI
 * espera por eles (até o teto de JARVIS_CLAUDE_BG_WAIT_MIN, 3 h) e abre um turno novo quando cada um
 * termina; o Jarvis também espera (sinal "held" em agents.ts). Na 2.1.288 (JRV-42) eles morriam ~5 s
 * depois do fim do turno, e era isso que esta instrução dizia. Continuam morrendo num reinício do Hub —
 * por isso o job durável (`jarvis-run`) segue sendo o caminho para tarefa longa que precisa sobreviver.
 */
export const BACKGROUND_JOB_STEERING =
  "Ambiente Jarvis: você roda como UM processo não-interativo por turno. Tarefas em segundo plano (Bash com run_in_background, Monitor, Workflow, subagentes Agent) continuam vivas depois da sua resposta: o processo espera por elas (até ~3 h) e você é chamado de novo, num turno novo, quando cada uma termina — então pode usá-las e relatar o resultado nesse turno. Elas morrem se o Jarvis reiniciar ou se passarem de ~3 h. "
  + "Um aviso de tarefa que \"didn't finish before the previous session ended\" é resto do turno anterior: não responda a ele, atenda a mensagem do usuário. "
  + "Para uma tarefa LONGA que precisa sobreviver a um reinício do Jarvis (build, testes, typecheck, script demorado), prefira o job durável ao run_in_background: emita um bloco cercado exatamente assim, um comando de shell por bloco:\n"
  + "```jarvis-run\n<comando>\n```\n"
  + "O Jarvis executa esse comando de forma durável FORA deste turno e, quando terminar, abre um NOVO turno com o resultado. Após emitir o bloco, encerre o turno em vez de esperar. "
  + "IMPORTANTE: você NÃO recebe confirmação de que o bloco virou job — então NÃO afirme ao usuário que vai avisar/continuar como se fosse garantido. Diga que PEDIU a execução ao Jarvis e que o job aparece no painel de tarefas em segundo plano. Se o turno seguinte não trouxer o resultado, o job falhou em ser criado ou em continuar, e o usuário precisa saber disso em vez de ficar esperando. "
  + "Use isso só para tarefas realmente demoradas; comandos rápidos rode normalmente. "
  + "O comando roda no shell nativo da máquina (no Windows é o cmd.exe, NÃO o bash): use comandos portáveis e NÃO use ferramentas só-Unix (tail/grep/head/sed) nem `2>/dev/null`. Não pagine a saída (nada de `| tail`) — o Jarvis já devolve o final do log automaticamente."
  // Incidente de 2026-11-03: três `find /` órfãos varreram /proc/registry por 9 h e derrubaram a máquina.
  + " No Windows (Git Bash), NUNCA rode `find /` nem busca recursiva a partir da raiz: ali `/` inclui `/proc/registry`, o Registro inteiro, e a busca fica horas presa no kernel deixando a máquina lenta. Procure numa pasta específica (o projeto, `.venv/Lib/site-packages`) ou pergunte ao gerenciador de pacotes (`pip show`, `npm ls`). E parar um shell em segundo plano no Windows NÃO mata os processos filhos: confira que o comando terminou ou encerre os filhos pelo PID.";

export interface ContinuationPlan {
  /** Whether the Hub should inject a continuation turn for this job. */
  act: boolean;
  reason: string;
  /** The prompt text to feed the resumed session (only when act). */
  text?: string;
  /** autoContinueDepth to stamp on any NEW job the continuation turn spawns (anti-loop). */
  nextDepth?: number;
}

/** Bounded, human-readable tail so a huge log can't blow up the continuation prompt / context. */
function boundedSummary(s: string | undefined, cap = 4000): string {
  if (!s) return "";
  const t = s.trimEnd();
  return t.length <= cap ? t : `…(início cortado)\n${t.slice(t.length - cap)}`;
}

/**
 * Can a job's ORIGIN session still receive the continuation turn on this machine?
 *
 * Existe porque o Hub errava exatamente aqui: checava só `store.get(sid)` (o store de sessões
 * GERENCIADAS) e, como sessão NATIVA (`claude:<uuid>`) vive no transcript do provider e nunca esteve
 * nesse store, TODA continuação de sessão nativa era descartada em silêncio — o job rodava, terminava
 * bem, era marcado como continuado, e a conversa nunca seguia. Regra: a sessão está viva se o
 * transcript nativo existe (caso nativo) OU há linha no store (caso gerenciado). Sessão remota é
 * responsabilidade do runner dono, então não se decide por ela aqui.
 */
export function canContinueOriginSession(input: {
  /** O job pertence a esta máquina (Hub local)? Para sessão remota, o dono decide. */
  local: boolean;
  native: boolean;
  /** Transcript nativo legível (só relevante quando `native`). */
  nativeTranscriptExists: boolean;
  /** Linha no store de sessões gerenciadas (só relevante quando não `native`). */
  managedSessionExists: boolean;
}): boolean {
  if (!input.local) return true;
  return input.native ? input.nativeTranscriptExists : input.managedSessionExists;
}

/**
 * Pure decision for the auto-continuation: given a job's durable state, should the Hub start a
 * follow-up turn, and with what prompt? Enforces the three guards that keep this safe — terminal-only,
 * idempotent (never twice), and depth-bounded (no infinite background→continue→background loop). The
 * Hub calls markContinued() and enqueues the turn only when `act` is true.
 */
export function planJobContinuation(job: BackgroundJob, opts?: { maxDepth?: number }): ContinuationPlan {
  const maxDepth = opts?.maxDepth ?? DEFAULT_MAX_AUTO_CONTINUE_DEPTH;
  if (!isTerminalJobStatus(job.status)) return { act: false, reason: "job ainda em execução" };
  if (job.continued) return { act: false, reason: "continuação já injetada" };
  if (job.autoContinueDepth >= maxDepth) return { act: false, reason: `limite de auto-continuações atingido (${maxDepth})` };
  const verb = job.status === "succeeded" ? "concluiu com sucesso"
    : job.status === "failed" ? `falhou (código de saída ${job.exitCode ?? "?"})`
    : "foi cancelado";
  const tail = boundedSummary(job.resultSummary);
  const text = `[Jarvis · job de background] O comando \`${job.command}\` que você iniciou em segundo plano ${verb}.`
    + (tail ? `\n\nSaída (final):\n${tail}` : "")
    + `\n\nContinue de onde parou, usando este resultado. (Se precisar rodar outra tarefa longa, use novamente o job de background em vez de background nativo.)`;
  return { act: true, reason: "ok", text, nextDepth: job.autoContinueDepth + 1 };
}

/**
 * Extract background-job requests the agent emitted IN-BAND in its reply. The agent asks for a durable
 * job by writing a fenced block tagged `jarvis-run` (taught via the turn's system prompt); the Hub —
 * which already owns the session/cwd/runner context — parses the FINISHED reply and launches the job.
 * No MCP, no token, no per-turn config: the Hub sees the output and has all the context it needs.
 *
 * Tolerant of the wrapping models produce (leading spaces on the fence, CRLF, an optional language
 * hint after the tag). Trims each command; caps how many a single turn may request (anti-spam).
 */
export function parseBackgroundRunDirectives(text: string, opts?: { max?: number }): string[] {
  if (!text) return [];
  const max = Math.max(1, opts?.max ?? 3);
  const re = /^[ \t]*```[ \t]*jarvis-run\b[^\n]*\r?\n([\s\S]*?)^[ \t]*```/gim;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < max) {
    const cmd = m[1].replace(/\s+$/, "").trim();
    if (cmd) out.push(cmd);
  }
  return out;
}

const JARVIS_HOME = process.env.JARVIS_HOME || homedir();
let SEQ = 0; // process-local uniquifier for generated ids (Date-independent, safe for tests)

export class BackgroundJobStore {
  private readonly file: string;
  private readonly now: () => number;
  private readonly retainTerminalMs: number;
  private readonly compactEvery: number;
  private readonly jobs = new Map<string, BackgroundJob>();
  private appended = 0;

  constructor(opts: BackgroundJobStoreOptions = {}) {
    const dir = opts.dir || join(JARVIS_HOME, ".jarvis", "hub");
    this.file = join(dir, "background-jobs.jsonl");
    this.now = opts.now || (() => Date.now());
    this.retainTerminalMs = opts.retainTerminalMs ?? 24 * 60 * 60 * 1000;
    this.compactEvery = Math.max(1, opts.compactEvery ?? 500);
    mkdirSync(dir, { recursive: true });
    this.load();
  }

  /** Replay the journal, stopping at the first torn/invalid line so a crashed tail can't wipe state. */
  private load(): void {
    if (!existsSync(this.file)) return;
    let raw = "";
    try { raw = readFileSync(this.file, "utf8"); } catch { return; }
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      let ev: JobEvent;
      try { ev = JSON.parse(line) as JobEvent; } catch { break; } // torn last line — stop, keep the good prefix
      if (!this.apply(ev)) break; // an inconsistent event means the tail is untrustworthy
    }
  }

  /** Pure projection of one event onto in-memory state. Returns false if the event is inconsistent. */
  private apply(ev: JobEvent): boolean {
    if (!ev || typeof ev !== "object") return false;
    if (ev.k === "created") {
      const j = ev.job;
      if (!j?.jobId || !j.originSessionId) return false;
      this.jobs.set(j.jobId, { ...j, updatedAt: ev.at, continued: false });
      return true;
    }
    const job = this.jobs.get((ev as { jobId: string }).jobId);
    if (!job) return false;
    if (ev.k === "pid") { job.pid = ev.pid; job.updatedAt = ev.at; return true; }
    if (ev.k === "continued") { job.continued = true; job.updatedAt = ev.at; return true; }
    // Sem regra de transição: dispensar é idempotente e não participa do ciclo de vida do processo.
    // A validação ("só terminal") fica em `dismiss()`, para que um evento antigo nunca trave o replay.
    if (ev.k === "dismissed") { job.dismissedAt = ev.at; return true; }
    if (ev.k === "status") {
      if (!TRANSITIONS[job.status]?.has(ev.status)) return false; // illegal transition — stop replay
      job.status = ev.status;
      if (ev.exitCode !== undefined) job.exitCode = ev.exitCode;
      if (ev.resultSummary !== undefined) job.resultSummary = ev.resultSummary;
      job.updatedAt = ev.at;
      return true;
    }
    return false;
  }

  /** Durable append: fsync each event so the transition is on disk before the caller acts on it. */
  private write(ev: JobEvent): void {
    if (!this.apply(ev)) throw new Error(`background-jobs: refused inconsistent event ${JSON.stringify(ev)}`);
    let fd: number | undefined;
    try {
      fd = openSync(this.file, "a");
      appendFileSync(fd, JSON.stringify(ev) + "\n");
      fsyncSync(fd);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    if (++this.appended >= this.compactEvery) this.compact();
  }

  private nextId(): string {
    // Deterministic-enough unique id without Date/Math.random (keeps tests reproducible): time + counter.
    return `job-${this.now().toString(36)}-${(SEQ = (SEQ + 1) & 0xffffff).toString(36)}`;
  }

  create(input: CreateJobInput): BackgroundJob {
    const at = this.now();
    const job: Omit<BackgroundJob, "updatedAt" | "continued"> = {
      jobId: input.jobId || this.nextId(),
      originSessionId: input.originSessionId,
      runnerId: input.runnerId || "local",
      command: input.command,
      cwd: input.cwd,
      status: "queued",
      createdAt: at,
      autoContinueDepth: Math.max(0, input.autoContinueDepth ?? 0),
      ...(input.principalId ? { principalId: input.principalId } : {}),
    };
    this.write({ k: "created", at, job });
    return this.get(job.jobId)!;
  }

  setPid(jobId: string, pid: number): void { this.write({ k: "pid", at: this.now(), jobId, pid }); }

  /** Record a lifecycle transition. Throws on an illegal transition (guards against double-terminal). */
  setStatus(jobId: string, status: JobStatus, extra?: { exitCode?: number; resultSummary?: string }): void {
    this.write({ k: "status", at: this.now(), jobId, status, exitCode: extra?.exitCode, resultSummary: extra?.resultSummary });
  }

  /** Mark that the auto-continuation turn has been injected — call BEFORE injecting so a crash can't double-fire. */
  markContinued(jobId: string): void { this.write({ k: "continued", at: this.now(), jobId }); }

  /** Tira um job TERMINAL do painel. Recusa job vivo: para esse o botão certo é cancelar, e esconder
   *  algo que ainda está rodando seria perder o processo de vista. Idempotente. */
  dismiss(jobId: string): BackgroundJob | undefined {
    const job = this.jobs.get(jobId);
    if (!job) return undefined;
    if (!isTerminalJobStatus(job.status)) throw new Error("job ainda em execução — cancele antes de dispensar");
    if (!job.dismissedAt) this.write({ k: "dismissed", at: this.now(), jobId });
    return this.get(jobId);
  }

  get(jobId: string): BackgroundJob | undefined {
    const j = this.jobs.get(jobId);
    return j ? { ...j } : undefined;
  }

  list(): BackgroundJob[] { return [...this.jobs.values()].map((j) => ({ ...j })).sort((a, b) => a.createdAt - b.createdAt); }

  /** Jobs still executing — used on boot to reconcile against live PIDs. */
  running(): BackgroundJob[] { return this.list().filter((j) => j.status === "running" || j.status === "queued"); }

  /** Terminal jobs whose continuation hasn't been injected yet — the auto-continue work queue. */
  pendingContinuation(): BackgroundJob[] { return this.list().filter((j) => isTerminalJobStatus(j.status) && !j.continued); }

  /** Rewrite the journal from live state, dropping old continued terminal jobs. Crash-safe (atomic). */
  compact(): void {
    const at = this.now();
    const keep = [...this.jobs.values()].filter((j) => {
      if (!isTerminalJobStatus(j.status)) return true; // never drop live work
      if (!j.continued) return true; // still owes a continuation
      if (j.dismissedAt) return false; // o dono já tirou da frente: não precisa cumprir a retenção
      return this.retainTerminalMs === 0 || at - j.updatedAt < this.retainTerminalMs;
    });
    const lines: string[] = [];
    for (const j of keep) {
      // The `created` event carries the FULL current state (status/pid/exitCode/resultSummary), so replay
      // restores the job in one step. Do NOT also emit pid/status events — a second `status: running` after
      // a `created` already at `running` is an illegal running→running transition and would break replay.
      const { updatedAt: _u, continued, ...rest } = j; void _u;
      lines.push(JSON.stringify({ k: "created", at: j.createdAt, job: rest } satisfies JobEvent));
      if (continued) lines.push(JSON.stringify({ k: "continued", at: j.updatedAt, jobId: j.jobId } satisfies JobEvent));
    }
    writeTextAtomic(this.file, lines.length ? lines.join("\n") + "\n" : "");
    this.jobs.clear();
    for (const j of keep) this.jobs.set(j.jobId, j);
    this.appended = 0;
  }
}
