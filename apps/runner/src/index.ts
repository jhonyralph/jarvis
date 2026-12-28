/**
 * Jarvis Runner — headless. Runs agents LOCALLY on this machine and streams to the
 * Hub over an outbound WebSocket. No UI, no voice. Reuses @jarvis/core.
 *
 * The Hub is the single UI + router; a Runner is one machine it can drive. Runners
 * dial the Hub (outbound), so laptops behind NAT / that sleep / roam still work.
 *
 * Env:
 *   JARVIS_HUB     ws(s)://<hub-host>:<port>   (required; "/runner" is appended)
 *   JARVIS_TOKEN   per-runner token minted by the owner (required if Hub auth on)
 *   JARVIS_AGENT   default agent (default: claude-code)
 *   JARVIS_CWD     default cwd for new sessions (default: homedir)
 *   JARVIS_LABEL   friendly hint (the Hub stores/overrides the label)
 */
import WebSocket from "ws";
import { hostname, homedir, platform } from "node:os";
import { execFile, spawn } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync, openSync, readSync, closeSync, unlinkSync } from "node:fs";
import { join, dirname, relative, sep, basename } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import {
  AgentRegistry, MockAgentAdapter, ClaudeCodeAdapter, CodexAdapter, AiderAdapter, GeminiCliAdapter, CursorAgentAdapter, CopilotCliAdapter, OpenCodeAdapter, ClineCliAdapter, QwenCodeAdapter, ContinueCliAdapter, KiroCliAdapter, AntigravityCliAdapter, ABORTED, attachPartialTurn, turnProducedWork,
  listNative, refreshNativeList, nativeHistory, nativeInfo, isNativeId, nativeFilePath, nativeIdForAgent, filterUnboundNativeSessions, parseNativeEvents, deleteNative, sessionFiles, sessionFileDiff, purgeProbeJunk, purgeScratch, Store,
  updateCheck, updateApply, restartService, runnerSelfUpdateDecision, updatePreflight, autonomousUpdateAttempt, resolveCommit, readProjectFile, writeProjectFile, searchProjectFiles, repoCommit, repoVersion, createSeenSet, VERSION, Outbox,
  listCommandsPublic, expandCommand, cmdAgentOf, listMentionFiles, expandBang, detectPreviewCandidates,
  previewMemoryAppend, applyMemoryAppend, MemoryProvenanceStore, ContextManifestStore, buildContextManifest,
  materializeFramework, FrameworkProvenanceStore, listDirectoryAsync, WorkspaceService,
  buildTurnAttachments, imageDataUrl, runManagedTurn, touchedFilesFromMessages, fileDiffFromMessages, createAgentEventBridge, createEventSequencer,
  ExecutionStore, ExecutionTracker, ManagedWorktreeManager, EXECUTION_ADAPTER_PROFILES, isProviderExecutionEvent, redactProviderExecutionActivity, executionRootId, writeJsonAtomic,
  pendingActivityReplay, recoverSessionHistory,
  formatCouncilFinalMessage, managedChildExecutionId,
  formatTournamentFinalMessage, parseJudgeScores, selectTournamentWinner, tournamentCandidateResults,
  runDebate, clampDebateRounds, normalizeEffortLevel, resolveEffortLevel, managedPhaseExecutionId,
  DEBATE_INTERJECTION_MAX_CHARS,
  TerminalManager, BrowserManager, BrowserAgentService, serveBrowserBridgeHttp,
  loadSessionDefaults, resolveSessionDefaults, normalizePermissionMode,
  LocalTaskCache, resolveFeaturesRoot, parseFeatureTask, featureFileContent, featureFileName, createTaskViaMcp,
  windowsUpdaterHeader, windowsUpdaterBody,
  listTasksFromMcp, loadTaskMcpConfig, taskMcpConfigFile,
  validateTaskMcpServerInput, writeTaskMcpConfig, describeTaskMcpServers, TASK_MCP_SCHEMA_VERSION,
  type AgentAdapter, type SendOpts, type TurnCtx, type AgentEvent, type ManagedExecutionPlan, type ManagedExecutionPolicyInput, type UpdateResult, type UpdateStatus, type UpdateAttemptRecord, type MemoryAppendPreview, type PermissionMode, type SessionDefaultsDocument, type SolutionWorkspaceMode,
  type DebateDebater, type DebateHost, type DebateRoundOutcome, type DebateVerdict,
} from "@jarvis/core";
import { ManagedExecutionService, type ManagedExecutionSecurity } from "@jarvis/core";
import { SessionIndex, sessionIndexSupported, toSessionSearchHits, nativeTitleCached, type SessionIndexFilters } from "@jarvis/core";
import { readDownloadChunk } from "@jarvis/core";

const RUNNER_ROOT = fileURLToPath(new URL("../../../", import.meta.url)); // repo root from apps/runner/src
import { RUNNER_PROTOCOL_VERSION, type ContextActor, type HubToRunner, type ModelValidationResult, type RunnerInfo, type RunnerSession, type RunnerToHub } from "@jarvis/protocol";
import { confirmBoot, writeBootState } from "./boot-health.js";


const HUB = (process.env.JARVIS_HUB || "ws://127.0.0.1:4577").replace(/\/+$/, "");
const HUB_URL = HUB + "/runner";
// HTTP twin of the WS hub URL (ws→http, wss→https) for the detached updater's out-of-band failure
// report — see detachedWindowsRunnerUpdateScript / UPD-01 Fase 2. The report survives the runner dying.
const UPDATE_REPORT_URL = HUB.replace(/^ws(s?):\/\//i, "http$1://") + "/runner-update-report";
const TOKEN = process.env.JARVIS_TOKEN || "";
const DEFAULT_AGENT = process.env.JARVIS_AGENT || "claude-code";
const CWD = process.env.JARVIS_CWD || homedir();
const JDIR = join(process.env.JARVIS_HOME || homedir(), ".jarvis");
try { mkdirSync(JDIR, { recursive: true }); } catch { /* ignore */ }
const ID_FILE = join(JDIR, "runner-id");
const UPDATE_RECEIPT_FILE = join(JDIR, "update-receipt.json");
const UPDATE_RESULT_FILE = join(JDIR, "update-result.json");
const UPDATE_LOCK_FILE = join(JDIR, "runner-update.lock");
const UPDATE_ATTEMPTS_FILE = join(JDIR, "update-attempts.json");

function runnerId(): string {
  try { const v = readFileSync(ID_FILE, "utf8").trim(); if (v) return v; } catch { /* new */ }
  const id = randomUUID();
  try { writeFileSync(ID_FILE, id); } catch { /* ignore */ }
  return id;
}
const RUNNER_ID = runnerId();
function updateReceipt(): RunnerInfo["updateReceipt"] {
  try { const value = JSON.parse(readFileSync(UPDATE_RECEIPT_FILE, "utf8")); return value && typeof value.requestId === "string" && typeof value.targetCommit === "string" && typeof value.current === "string" ? value : undefined; }
  catch { return undefined; }
}
function readUpdateResult(): RunnerInfo["updateResult"] | undefined {
  try {
    const value = JSON.parse(readFileSync(UPDATE_RESULT_FILE, "utf8"));
    return value && typeof value.requestId === "string" && typeof value.ok === "boolean" ? value : undefined;
  } catch { return undefined; }
}
function clearUpdateResult(): void {
  try { unlinkSync(UPDATE_RESULT_FILE); } catch { /* ignore */ }
}
/** Contador de tentativas AUTÔNOMAS por alvo (disjuntor do auto-update — autonomousUpdateAttempt).
 *  Fora do update-result.json de propósito: aquele é apagado assim que o Hub recebe o registro, e o
 *  disjuntor precisa sobreviver justamente ao ciclo "morri atualizando, voltei no código velho". */
function readUpdateAttempts(): UpdateAttemptRecord | undefined {
  try { const value = JSON.parse(readFileSync(UPDATE_ATTEMPTS_FILE, "utf8")); return value && typeof value === "object" && !Array.isArray(value) ? value : undefined; }
  catch { return undefined; }
}
function writeUpdateAttempts(record: UpdateAttemptRecord): void {
  try { writeJsonAtomic(UPDATE_ATTEMPTS_FILE, record); } catch { /* best-effort: sem o contador, volta a política antiga */ }
}
/** O runner subiu e alcançou o Hub NO alvo que estava tentando → o update funcionou, zera o contador. */
function clearUpdateAttemptsIfLanded(current: string): void {
  const record = readUpdateAttempts();
  if (!record?.target || !current) return;
  const target = record.target.replace("+dirty", "");
  if (target.startsWith(current) || current.startsWith(target)) { try { unlinkSync(UPDATE_ATTEMPTS_FILE); } catch { /* ignore */ } }
}
function cleanupRunnerUpdateScripts(): void {
  try {
    const files = readdirSync(JDIR)
      .filter((name) => /^runner-update-\d+\.ps1$/.test(name))
      .map((name) => ({ name, path: join(JDIR, name), mtime: statSync(join(JDIR, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const file of files) try { unlinkSync(file.path); } catch { /* ignore locked/stale */ }
  } catch { /* ignore */ }
}
const EXECUTIONS_ENABLED = process.env.JARVIS_EXECUTIONS !== "0";
const EXECUTION_RETENTION_DAYS = Math.max(1, Math.min(3650, Number(process.env.JARVIS_EXECUTION_RETENTION_DAYS || 30)));
const EXECUTION_MAX_EVENTS = Math.max(100, Math.min(100_000, Number(process.env.JARVIS_EXECUTION_MAX_EVENTS || 5_000)));
const EXECUTION_MAX_CONCURRENCY = Math.max(1, Math.min(32, Number(process.env.JARVIS_EXECUTION_MAX_CONCURRENCY || 6)));
const EXECUTION_MAX_DEPTH = Math.max(1, Math.min(10, Number(process.env.JARVIS_EXECUTION_MAX_DEPTH || 3)));
const EXECUTION_DEFAULT_WRITE = process.env.JARVIS_EXECUTION_DEFAULT_WRITE === "1";
const EXECUTION_WORKTREE_ROOT = process.env.JARVIS_EXECUTION_WORKTREE_ROOT || join(JDIR, "worktrees");

const agents = new AgentRegistry(DEFAULT_AGENT)
  .register(new ClaudeCodeAdapter())
  .register(new CodexAdapter())
  .register(new AiderAdapter())
  .register(new GeminiCliAdapter())
  .register(new CursorAgentAdapter())
  .register(new CopilotCliAdapter())
  .register(new OpenCodeAdapter())
  .register(new ClineCliAdapter())
  .register(new QwenCodeAdapter())
  .register(new ContinueCliAdapter())
  .register(new KiroCliAdapter())
  .register(new AntigravityCliAdapter())
  .register(new MockAgentAdapter());
const store = new Store({ agent: DEFAULT_AGENT, cwd: CWD });
// Busca entre sessões com índice FTS5 desta máquina (2026-11-16): o Hub pergunta (`session_search`) e a
// resposta sai daqui, sem o histórico das sessões viajar pela rede. Título: o guardado (barato) — o
// `nativeDisplayTitleForSession` daqui relê o transcript inteiro e não pode rodar por sessão a cada minuto.
const sessionIndex = new SessionIndex({
  name: "runner-" + RUNNER_ID,
  managedDir: store.messagesDir(),
  managedMeta: () => store.list().map((s: any) => ({ key: s.id, agent: s.agent, cwd: s.cwd, title: s.title, updatedAt: s.updatedAt })),
  native: process.env.JARVIS_SESSION_INDEX_NATIVE !== "0",
});
// Mesma varredura com cache do Hub (assinatura de pasta, sem LLM) — agora do lado de cá.
const localTaskCache = new LocalTaskCache();
const localTaskFs = {
  existsSync,
  readdirSync: (dir: string) => readdirSync(dir),
  statSync: (path: string) => { const stat = statSync(path); return { mtimeMs: stat.mtimeMs, size: stat.size }; },
  readFileSync: (path: string) => readFileSync(path, "utf8"),
};
// Permission-mode defaults + inheritance, mirroring the Hub (each machine has its own config/store).
let sessionDefaultsDoc: SessionDefaultsDocument = loadSessionDefaults();
const nativeSessionPermissionModes = new Map<string, PermissionMode>();
function sessionPermissionMode(sid: string): PermissionMode | undefined { return store.get(sid)?.permissionMode ?? nativeSessionPermissionModes.get(sid); }
function setSessionPermissionMode(sid: string, mode: PermissionMode): void { if (!store.setPermissionMode(sid, mode)) nativeSessionPermissionModes.set(sid, mode); }
const contextManifests = new ContextManifestStore(JDIR);
const memoryProvenance = new MemoryProvenanceStore(JDIR);
const frameworkProvenance = new FrameworkProvenanceStore(JDIR);
const nativeBindingCollisions = agents.nativeBindingCollisions();
if (nativeBindingCollisions.length) console.error("[runner] colisões de sessão nativa detectadas; turnos afetados serão bloqueados:", JSON.stringify(nativeBindingCollisions));
void agents.describe().catch((e) => console.warn("[runner] catálogo de IAs não aqueceu em background:", String(e?.message ?? e)));
const executionStore = new ExecutionStore({ root: join(JDIR, "executions"), maxEventsPerRoot: EXECUTION_MAX_EVENTS });
const compactedExecutions = executionStore.compactBefore(Date.now() - EXECUTION_RETENTION_DAYS * 86_400_000);
if (compactedExecutions.roots) console.log(`[runner] retenção de trabalhos: ${compactedExecutions.roots} diário(s) compactado(s), ${compactedExecutions.droppedEvents} evento(s) detalhado(s) removido(s)`);
for (const snapshot of executionStore.rootsForSession()) for (const node of snapshot.nodes) {
  if (node.state !== "queued" && node.state !== "running" && node.state !== "waiting_input") continue;
  try {
    executionStore.append(node.rootExecutionId, node.executionId, { kind: "state_changed", from: node.state, to: "orphaned", reason: "Runner reiniciou sem binding verificável para este processo" });
    executionStore.append(node.rootExecutionId, node.executionId, { kind: "diagnostic", level: "warning", code: "PROCESS_BINDING_LOST", message: "Estado preservado como órfão; nenhum terminal foi inferido" });
  } catch { /* leave the last valid projection available for reconciliation */ }
}
const activeRuns = new Set<string>();
/** Sessões cujo turno em andamento já produziu trabalho — ver o guard do `dropLast`. */
const turnsWithWork = new Set<string>();
const managedRuns = new Set<string>();
let updateInProgress = false;
const RUNNER_SELF_UPDATE_MS = (() => {
  const raw = process.env.JARVIS_RUNNER_SELF_UPDATE_MS;
  if (raw === "0") return 0;
  const n = Number(raw || 10 * 60_000);
  return Number.isFinite(n) ? Math.max(60_000, Math.min(24 * 60 * 60_000, n)) : 10 * 60_000;
})();
let lastSelfUpdateCheckAt = 0;
// Idempotency: turnIds already executed here. `activeRuns` only blocks a CONCURRENT duplicate;
// this makes a re-delivered send (reconnect resend / queue re-flush / WS redelivery) run at most once.
const seenTurns = createSeenSet();

let ws: WebSocket | null = null;
// Outbound resilience (turn resume): while the socket is down a mid-turn agent keeps running here
// (only an explicit cancel aborts it), so without this its live stream AND its final reply would be
// silently dropped by send() — the turn finishes into the local store but a viewer on the Hub never
// sees it (it only reappears if they re-open the session). Buffer the turn-OUTPUT messages emitted
// during an outage and replay them on reconnect, so the Hub re-forwards them to whoever's watching.
// Bounded ring (newest kept) so a long turn over a long outage can't grow unbounded — dropping the
// OLDEST preserves the terminal 'done'/'error', which is the one event that must survive. Control/list
// messages (register/pong/sessions/caps/runs) are regenerated on reconnect, so they're never buffered.
const outbox = new Outbox<RunnerToHub>(3000);
function send(m: RunnerToHub): void {
  if (ws && ws.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(m)); return; }
  if (m.t === "agent_event" || m.t === "context_manifest" || m.t === "execution_event" || m.t === "execution_usage_record" || m.t === "execution_delegate_result" || m.t === "stream" || m.t === "message") outbox.push(m);
}
/** Replay turn output buffered during an outage. Called right after a reconnect's `welcome` (socket
 *  OPEN again), before the fresh session/caps push, so the resumed stream lands in order. */
function flushOutbox(): void {
  if (!outbox.size) return;
  const pending = outbox.drain();
  console.log(`[runner] reconectado — reenviando ${pending.length} evento(s) de turno bufferizados`);
  for (const m of pending) send(m);
}
const terminals = new TerminalManager({
  defaultCwd: CWD,
  max: Math.max(1, Number(process.env.JARVIS_TERMINAL_MAX || 4)),
  onOutput: (terminal, data) => send({ t: "terminal_output", terminalId: terminal.id, data }),
  onExit: (terminal, exitCode, signal) => send({ t: "terminal_closed", terminalId: terminal.id, exitCode, signal }),
});
// BRW-IDE-00 F1 — browser remoto DESTA máquina (perfil do dono em ~/.jarvis/browser/owner). O Chrome só
// sobe no primeiro `browser_open`; quem decide quem pode ver é o Hub (só o dono). Frames vão como
// mensagem BINÁRIA na mesma conexão, sem deflate (JPEG não comprime e o zlib só gastaria CPU dos dois
// lados). "O mais recente vence" no produtor: com o link entupido (bufferedAmount) o frame espera e é
// substituído pelo próximo — nunca enfileira. `JARVIS_BROWSER=0` desliga; `JARVIS_BROWSER_PATH` escolhe.
const BROWSER_BACKLOG_BYTES = 2 * 1024 * 1024;
// BRW-IDE-00 F2 — a IA desta máquina vê/dirige o browser daqui (perfil de sistema `agent` + níveis da
// spec §3.1, aplicados AQUI, na máquina dona do browser). `JARVIS_BROWSER_AGENT=0` desliga só a IA
// (o browser do dono continua); sem browser não há o que oferecer.
const BROWSER_AGENT_ON = !["0", "off", "false", "no"].includes(String(process.env.JARVIS_BROWSER_AGENT ?? "1").trim().toLowerCase());
const browser = new BrowserManager({
  connect: (url) => new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 }),
  rootDir: join(JDIR, "browser"),
  allowedProfiles: BROWSER_AGENT_ON ? ["owner", "agent"] : ["owner"],
  idleMs: Math.max(0, Number(process.env.JARVIS_BROWSER_IDLE_MIN ?? 10)) * 60000,
  maxFps: Number(process.env.JARVIS_BROWSER_FPS) || 15,
  onState: (state) => send({ t: "browser_state", state }),
  onFrame: (frame) => { if (ws && ws.readyState === WebSocket.OPEN) ws.send(frame, { binary: true, compress: false }); },
  canSend: () => !!ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < BROWSER_BACKLOG_BYTES,
  log: (event, data) => console.log(`[runner] ${event} ${JSON.stringify(data || {})}`),
});
async function handleBrowserOp(m: any): Promise<void> {
  try {
    switch (m.t) {
      case "browser_open": {
        if (updateInProgress) throw new Error("máquina drenando para atualização — tente novamente após ela reconectar");
        const state = await browser.open(m.profile === "agent" ? "agent" : "owner");
        send({ t: "browser_state", reqId: typeof m.reqId === "string" ? m.reqId : undefined, state });
        return;
      }
      // abas/navegação: o estado novo sai pelo onState do próprio gerenciador
      case "browser_tab": await browser.tab(m.op, { pageId: m.pageId, url: m.url, profile: m.profile === "agent" ? "agent" : "owner" }); return;
      case "browser_nav": await browser.navigate(String(m.pageId), { url: m.url, action: m.action }); return;
      case "browser_input": browser.input(String(m.pageId), m.input); return;
      case "browser_view": await browser.view(String(m.pageId), m.on !== false, { maxWidth: m.maxWidth, maxHeight: m.maxHeight }); return;
      case "browser_feedback": browser.feedback(String(m.pageId), Number(m.delivered) || 0, Number(m.dropped) || 0); return;
      case "browser_viewport": await browser.setViewport(String(m.pageId), Number(m.width) > 0 ? { width: m.width, height: m.height, mobile: m.mobile === true, scale: m.scale } : null); return;
      case "browser_dialog": await browser.dialog(String(m.pageId), m.accept === true, typeof m.promptText === "string" ? m.promptText : undefined); return;
      case "browser_shutdown": await browser.shutdown(m.profile === "agent" ? "agent" : "owner", "pedido do dono"); return;
      // F2 — o dono liga/desliga o nível 3 para uma sessão daqui; `all` + off = "Assumir".
      case "browser_agent_grant":
        if (m.all === true && m.on !== true) { browserAgent.revokeAll("assumir"); return; }
        if (m.on === true && !BROWSER_AGENT_ON) throw new Error("a IA não tem browser nesta máquina (JARVIS_BROWSER_AGENT=0)");
        browserAgent.setOwnerDrive(String(m.sessionId || ""), m.on === true);
        return;
      case "browser_grab": {
        const reqId = typeof m.reqId === "string" ? m.reqId : "";
        try { send({ t: "browser_grab_result", reqId, ok: true, grab: await browserAgent.grab(String(m.pageId), Number(m.x), Number(m.y)) }); }
        catch (error: any) { send({ t: "browser_grab_result", reqId, ok: false, error: String(error?.message ?? error).slice(0, 300) }); }
        return;
      }
    }
  } catch (error: any) {
    send({ t: "browser_error", reqId: typeof m.reqId === "string" ? m.reqId : undefined, pageId: typeof m.pageId === "string" ? m.pageId : undefined, message: String(error?.message ?? error).slice(0, 300) });
  }
}

// BRW-IDE-00 F2 — as ferramentas de browser da IA DESTA máquina. Endpoint loopback com token POR TURNO
// (só turno do dono recebe um — o Hub decide no `send`). Sem link com o Hub tudo é recusado: não há
// auditoria nem botão "Assumir" para o dono. As ações vão ao Hub para o audit.log (sem conteúdo).
const browserAgent = new BrowserAgentService(browser, {
  canAct: () => !!ws && ws.readyState === WebSocket.OPEN,
  onAction: (action) => send({ t: "browser_agent_action", action }),
  onGrants: (grants) => send({ t: "browser_agent_state", grants }),
});
let BROWSER_AGENT_URL = "";
if (BROWSER_AGENT_ON && browser.available) {
  const browserAgentServer = createServer((req, res) => {
    if ((req.url || "").split("?")[0] !== "/internal/browser") { res.writeHead(404).end(); return; }
    serveBrowserBridgeHttp(browserAgent, req, res);
  });
  browserAgentServer.on("error", (e: any) => console.error("[runner] ponte de browser:", String(e?.message ?? e)));
  browserAgentServer.listen(0, "127.0.0.1", () => {
    const addr = browserAgentServer.address();
    const port = addr && typeof addr === "object" ? addr.port : 0;
    if (port) BROWSER_AGENT_URL = `http://127.0.0.1:${port}/internal/browser`;
  });
  browserAgentServer.unref();
}

// --- Manual permission mode (Fase 3) — approval bridge on THIS machine -------------------------
// The Claude adapter spawns a stdio MCP bridge here (the turn runs on this machine), and that bridge
// POSTs one request per tool. The Hub does this in-process against its own HTTP server; a runner has
// no UI at all, so it holds the bridge's response open, relays the ask to the Hub over the existing
// WS, and answers when the user decides. Guards mirror the Hub: loopback-only + a per-process token.
// The port is ephemeral and published via env, which is exactly where the adapter reads it from.
const PERM_TOKEN = randomBytes(24).toString("hex");
// Same window as the Hub. Past it the request fails CLOSED (deny) so a turn can never hang forever
// waiting on a human who is not there.
const PERM_TIMEOUT_MS = 5 * 60 * 1000;
interface PermissionDecision { behavior: "allow" | "deny"; updatedInput?: unknown; message?: string }
const pendingPermissions = new Map<string, { timer: ReturnType<typeof setTimeout>; settle: (d: PermissionDecision) => void }>();
/** Fail every in-flight approval closed. Called when the Hub link drops: nobody can answer anymore,
 *  and silently waiting out the full timeout would just freeze the turn for five minutes. */
function denyAllPendingPermissions(reason: string): void {
  for (const [, p] of pendingPermissions) p.settle({ behavior: "deny", message: reason });
}
const permServer = createServer((req, res) => {
  const ra = req.socket.remoteAddress || "";
  const isLocal = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
  const bearerOk = String(req.headers["authorization"] || "") === "Bearer " + PERM_TOKEN;
  if (req.method !== "POST" || (req.url || "").split("?")[0] !== "/internal/perm") { res.writeHead(404).end(); return; }
  let body = ""; let tooBig = false;
  req.on("data", (chunk) => { body += chunk; if (body.length > 256 * 1024) { tooBig = true; req.destroy(); } });
  req.on("error", () => { try { res.writeHead(400).end(); } catch { /* ignore */ } });
  req.on("end", () => {
    if (tooBig) { try { res.writeHead(413).end(); } catch { /* ignore */ } return; }
    let d: any; try { d = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    if (!isLocal || !(bearerOk || d?.token === PERM_TOKEN)) { res.writeHead(401).end(); return; }
    const sessionId = typeof d?.sessionId === "string" ? d.sessionId : "";
    // No live Hub means no UI to ask; deny immediately instead of burning the whole timeout.
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ behavior: "deny", message: "Hub desconectado — negado por segurança" }));
      return;
    }
    const id = randomUUID();
    const settle = (decision: PermissionDecision) => {
      const p = pendingPermissions.get(id); if (!p) return; // already answered/timed out
      clearTimeout(p.timer); pendingPermissions.delete(id);
      try {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(decision));
      } catch { /* bridge gone; nothing to do */ }
    };
    const timer = setTimeout(() => settle({ behavior: "deny", message: "Tempo esgotado — negado por segurança" }), PERM_TIMEOUT_MS);
    pendingPermissions.set(id, { timer, settle });
    // A dropped bridge connection must not leak a pending entry that only a timeout would clear.
    req.on("aborted", () => settle({ behavior: "deny", message: "Conexão encerrada" }));
    send({ t: "permission_request", sessionId, id, tool: typeof d?.toolName === "string" ? d.toolName : "", input: d?.input ?? {}, cwd: sessCwd(sessionId) });
  });
});
permServer.on("error", (e: any) => console.error("[runner] permission bridge:", String(e?.message ?? e)));
permServer.listen(0, "127.0.0.1", () => {
  const addr = permServer.address();
  const port = addr && typeof addr === "object" ? addr.port : 0;
  if (!port) return;
  process.env.JARVIS_PERM_TOKEN = PERM_TOKEN;
  process.env.JARVIS_PERM_URL = `http://127.0.0.1:${port}/internal/perm`;
});
permServer.unref(); // never keep the process alive on its own account

// --- Ponte de tarefas (TSK-11) — a IA DESTA máquina mexendo nas tarefas do projeto dela -----------
// Mesmo desenho da ponte de permissão acima, e pelo mesmo motivo: quem tem a credencial é o Hub, e
// esta máquina não decide nada. Ela recebe a chamada do MCP local, encaminha a INTENÇÃO pelo WS que
// já existe e devolve o que o Hub responder. O Hub resolve a conexão pelo vínculo do projeto DESTA
// máquina — é o que impede uma máquina de alcançar a conta de um projeto que não está nela.
//
// Desligar: `JARVIS_TASK_BRIDGE=0` no runner.env desta máquina (nasce ligada).
const TASK_BRIDGE_ON = String(process.env.JARVIS_TASK_BRIDGE ?? "1") !== "0";
// TSK-12 — configurar a allowlist de MCP DESTA máquina pela tela. Nasce ligada; `=0` no runner.env
// devolve a postura antiga (só quem tem acesso ao disco daqui configura).
const TASK_MCP_REMOTE_EDIT = String(process.env.JARVIS_TASK_MCP_REMOTE_EDIT ?? "1") !== "0";
// UPD-02 — usar o corpo do updater entregue pelo Hub. Nasce ligado; `=0` devolve a postura antiga
// (só o que esta máquina gerou roda aqui), e é também a saída se algum dia isso der errado.
const UPDATER_FROM_HUB = String(process.env.JARVIS_UPDATER_FROM_HUB ?? "1") !== "0";
const TASK_TOKEN = randomBytes(24).toString("hex");
const TASK_TIMEOUT_MS = 60 * 1000;
const pendingTaskCalls = new Map<string, { timer: ReturnType<typeof setTimeout>; settle: (payload: unknown) => void }>();
/** Link caiu: ninguém mais pode responder. Falhar fechado agora é melhor do que pendurar o turno. */
function failAllPendingTasks(reason: string): void {
  for (const [, p] of pendingTaskCalls) p.settle({ ok: false, error: reason });
}
const taskServer = createServer((req, res) => {
  const ra = req.socket.remoteAddress || "";
  const isLocal = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
  const bearerOk = String(req.headers["authorization"] || "") === "Bearer " + TASK_TOKEN;
  if (req.method !== "POST" || (req.url || "").split("?")[0] !== "/internal/task") { res.writeHead(404).end(); return; }
  let body = ""; let tooBig = false;
  req.on("data", (chunk) => { body += chunk; if (body.length > 128 * 1024) { tooBig = true; req.destroy(); } });
  req.on("error", () => { try { res.writeHead(400).end(); } catch { /* ignore */ } });
  req.on("end", () => {
    if (tooBig) { try { res.writeHead(413).end(); } catch { /* ignore */ } return; }
    let d: any; try { d = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    if (!isLocal || !(bearerOk || d?.token === TASK_TOKEN)) { res.writeHead(401).end(); return; }
    const answer = (payload: unknown): void => {
      try { res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(payload)); }
      catch { /* a ponte já se foi */ }
    };
    // Sem Hub vivo não há cofre nem aprovação: recusa com motivo, em vez de queimar o timeout inteiro
    // e devolver silêncio para a IA.
    if (!ws || ws.readyState !== WebSocket.OPEN) { answer({ ok: false, error: "Hub desconectado — recusado por segurança" }); return; }
    const reqId = randomUUID();
    const settle = (payload: unknown): void => {
      const p = pendingTaskCalls.get(reqId); if (!p) return;
      clearTimeout(p.timer); pendingTaskCalls.delete(reqId); answer(payload);
    };
    const timer = setTimeout(() => settle({ ok: false, error: "tempo esgotado esperando o Hub" }), TASK_TIMEOUT_MS);
    pendingTaskCalls.set(reqId, { timer, settle });
    req.on("aborted", () => settle({ ok: false, error: "conexão encerrada" }));
    send({ t: "task_bridge", reqId, sessionId: typeof d?.sessionId === "string" ? d.sessionId : "",
      op: d?.op === "get" || d?.op === "create" ? d.op : "search",
      args: (d?.args && typeof d.args === "object" ? d.args : {}) as Record<string, unknown> });
  });
});
taskServer.on("error", (e: any) => console.error("[runner] ponte de tarefas:", String(e?.message ?? e)));
if (TASK_BRIDGE_ON) {
  taskServer.listen(0, "127.0.0.1", () => {
    const addr = taskServer.address();
    const port = addr && typeof addr === "object" ? addr.port : 0;
    if (!port) return;
    process.env.JARVIS_TASK_TOKEN = TASK_TOKEN;
    process.env.JARVIS_TASK_URL = `http://127.0.0.1:${port}/internal/task`;
  });
  taskServer.unref();
}

async function maybeSelfUpdate(reason: string, forceCheck = false): Promise<void> {
  if (RUNNER_SELF_UPDATE_MS <= 0) return;
  const now = Date.now();
  if (!forceCheck && now - lastSelfUpdateCheckAt < Math.min(RUNNER_SELF_UPDATE_MS, 60_000)) return;
  lastSelfUpdateCheckAt = now;
  let status;
  try { status = await updateCheck(RUNNER_ROOT, true); }
  catch (error: any) { console.warn(`[runner] auto-update (${reason}): check falhou: ${String(error?.message ?? error).slice(0, 160)}`); return; }
  const decision = runnerSelfUpdateDecision(status, {
    busy: activeRuns.size > 0 || managedRuns.size > 0,
    updateInProgress,
  });
  if (!decision.update) {
    if (decision.retryable || /rejeit|desconect/i.test(reason)) console.warn(`[runner] auto-update (${reason}): ${decision.reason}`);
    return;
  }
  updateInProgress = true;
  const requestId = `self:${Date.now()}`;
  console.warn(`[runner] auto-update (${reason}): ${decision.reason}; alvo ${decision.targetCommit}`);
  // CAUSA-RAIZ do incidente de node_modules corrompido: no Windows, `npm ci` IN-PROCESS apaga
  // node_modules inteiro enquanto o PRÓPRIO runner (node -> tsx -> esbuild.exe filho) ainda segura
  // arquivos abertos (ex. node_modules/@esbuild/win32-x64/esbuild.exe) — a exclusão trava nesse
  // arquivo, o npm ci aborta com o node_modules já destruído, tsx some, o runner nunca mais sobe, e
  // cada tentativa seguinte (a cada desconexão) repete o mesmo wipe. O handoff (mata o runner
  // primeiro, libera o lock, SÓ DEPOIS roda git+npm ci num processo externo) é o único caminho
  // seguro nessa plataforma — NUNCA cair para updateApply in-process aqui no Windows.
  if (process.platform === "win32") {
    // Disjuntor: cada tentativa autônoma custa uma queda (o updater mata o runner). Não insistir
    // sozinho no mesmo alvo evita a máquina se derrubar em loop — ver autonomousUpdateAttempt.
    const attempt = autonomousUpdateAttempt(readUpdateAttempts(), decision.targetCommit!);
    if (!attempt.allow) { console.warn(`[runner] auto-update (${reason}): ${attempt.reason}`); updateInProgress = false; return; }
    writeUpdateAttempts({ target: decision.targetCommit, failures: attempt.failures, at: Date.now() });
    const handoff = await handoffWindowsRunnerUpdate({ requestId, targetCommit: decision.targetCommit, force: false }, status);
    if (handoff.handed) return; // handoff mata este processo (process.exit) — não há mais "depois" neste caminho
    // Nada foi tocado: o runner segue de pé no código velho. Devolve a tentativa ao contador para
    // que uma recusa de preflight (que não custou queda) não gaste o crédito do disjuntor.
    writeUpdateAttempts({ target: decision.targetCommit, failures: attempt.failures - 1, at: Date.now() });
    console.warn(`[runner] auto-update (${reason}): ${handoff.reason}`);
    updateInProgress = false;
    return;
  }
  let result: UpdateResult;
  try { result = await updateApply(RUNNER_ROOT, { targetCommit: decision.targetCommit }); }
  catch (error: any) { result = { ok: false, retryable: true, log: "falha inesperada no auto-update: " + String(error?.message ?? error) }; }
  console.log("[runner] auto-update:", result.ok ? "ok" : "falhou", "-", result.log.replace(/\n/g, " ").slice(0, 180));
  if (result.ok) {
    try {
      writeJsonAtomic(UPDATE_RECEIPT_FILE, {
        requestId, targetCommit: String(decision.targetCommit || result.current || ""),
        current: String(result.current || await repoCommit(RUNNER_ROOT)).replace("+dirty", ""),
        preparedAt: Date.now(), autonomous: true, reason,
      }, { pretty: true });
    } catch (error: any) {
      result = { ok: false, log: result.log + "\nERRO ao persistir comprovante do auto-update: " + String(error?.message ?? error), behind: result.behind };
    }
  }
  send({ t: "update_done", requestId, ok: result.ok, dirty: !!result.dirty, behind: result.behind ?? 0, log: result.log.slice(0, 600), current: result.current, restartRequired: result.restartRequired, rolledBack: result.rolledBack, retryable: result.retryable });
  if (result.ok && result.restartRequired !== false) void drainAndExit();
  else updateInProgress = false;
}

/** `handed:true` → este processo vai morrer em ~500ms (o updater externo assumiu). Caso contrário,
 *  NADA foi tocado e o runner segue de pé: `reason` é o que dizer ao Hub/dono. */
type HandoffOutcome = { handed: true } | { handed: false; reason: string; retryable: boolean };

async function handoffWindowsRunnerUpdate(m: any, known?: UpdateStatus): Promise<HandoffOutcome> {
  if (process.platform !== "win32") return { handed: false, reason: "handoff externo existe só no Windows", retryable: false };
  const requestId = typeof m.requestId === "string" && m.requestId ? m.requestId : `update:${Date.now()}`;
  const targetCommit = typeof m.targetCommit === "string" && m.targetCommit ? m.targetCommit.replace("+dirty", "") : (await repoCommit(RUNNER_ROOT)).replace("+dirty", "");
  // PREFLIGHT com o runner VIVO. O updater externo mata este processo para poder mexer no checkout,
  // então tudo que dá para conferir antes (é git clone? o fetch funciona? o alvo existe aqui? a
  // árvore está limpa?) tem de ser conferido ANTES — senão uma recusa banal custa a máquina fora do
  // ar até o launcher ressuscitar, e volta a custar na tentativa seguinte, para sempre.
  let status = known;
  if (!status) {
    try { status = await updateCheck(RUNNER_ROOT, true); }
    catch (error: any) { return { handed: false, retryable: true, reason: "não consegui inspecionar o checkout antes de atualizar: " + String(error?.message ?? error).slice(0, 200) }; }
  }
  const targetResolved = !!(await resolveCommit(RUNNER_ROOT, targetCommit));
  const preflight = updatePreflight({ status, targetResolved, targetCommit, force: !!m.force });
  if (!preflight.proceed) {
    console.warn(`[runner] update ${targetCommit.slice(0, 12)} recusado no preflight (runner intacto): ${preflight.reason}`);
    return { handed: false, reason: preflight.reason, retryable: preflight.retryable !== false };
  }
  const scriptPath = join(JDIR, `runner-update-${Date.now()}.ps1`);
  cleanupRunnerUpdateScripts();
  try {
    writeFileSync(UPDATE_LOCK_FILE, JSON.stringify({ requestId, targetCommit, pid: process.pid, provisional: true, phase: "handoff", at: Date.now() }), "utf8");
    // #3: o updater loga num arquivo PRÓPRIO (runner-update.log). Antes escrevia no runner.log, que o
    // launcher mantém aberto (*>>): uma sharing violation engolia todo o rastro do updater ao morrer.
    // BOM UTF-8 (﻿): o script tem comentários acentuados e é rodado por `powershell.exe` (PS 5.1),
    // que, sem BOM, decodifica como CP1252 e transforma chars de 3 bytes (— …) em aspas fantasma que
    // quebram o parser — o updater morreria "antes da 1ª linha". Mesmo motivo do fix dos launchers.
    // UPD-02: o CORPO do updater pode vir do Hub. Confere o hash ANTES de gravar — conteúdo que não
    // bate com o anunciado não roda, e a máquina cai no corpo local, que é o comportamento de sempre
    // (e a rota de rollback). O cabeçalho é sempre local: root, pid e token são dela.
    const recebido = typeof m.script === "string" ? m.script : "";
    const anunciado = typeof m.scriptSha256 === "string" ? m.scriptSha256 : "";
    const confere = !!recebido && !!anunciado && createHash("sha256").update(recebido, "utf8").digest("hex") === anunciado;
    const doHub = confere && UPDATER_FROM_HUB;
    if (recebido && !doHub) console.warn(`[runner] updater do Hub NÃO usado (${!UPDATER_FROM_HUB ? "JARVIS_UPDATER_FROM_HUB=0" : "hash divergente"}) — seguindo com o corpo local`);
    const corpo = doHub ? recebido : windowsUpdaterBody();
    const corpoSha = createHash("sha256").update(corpo, "utf8").digest("hex");
    const cabecalho = windowsUpdaterHeader({ requestId, targetCommit, root: RUNNER_ROOT, resultFile: UPDATE_RESULT_FILE, receiptFile: UPDATE_RECEIPT_FILE, logFile: join(JDIR, "runner-update.log"), lockFile: UPDATE_LOCK_FILE, pid: process.pid, force: !!m.force, reportUrl: UPDATE_REPORT_URL, runnerId: RUNNER_ID, token: TOKEN, scriptSha256: corpoSha, fromHub: doHub });
    // O que EXECUTOU fica em disco, com o hash no nome do relatório: auditar depois não pode depender
    // de o processo ter sobrevivido para contar o que rodou.
    writeFileSync(scriptPath, "﻿" + cabecalho + corpo, "utf8");
    console.log(`[runner] updater ${doHub ? "do Hub" : "local"} sha256=${corpoSha.slice(0, 12)} → ${scriptPath}`);
    // Spawnar "powershell.exe" direto com detached:true não sobrevive de forma confiável à saída
    // do processo pai no Windows (PS 5.1) — o updater podia morrer em silêncio antes da 1ª linha
    // (era a causa do incidente anterior: lock órfão, notebook offline ~30min). Rotear por
    // "cmd /c start /b" é o padrão que realmente destaca o processo do job/console do pai.
    const updater = spawn("cmd.exe", ["/c", "start", "\"\"", "/b", "powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", scriptPath], { detached: true, stdio: "ignore", windowsHide: true });
    updater.unref();
    // #2 (ajustado): o pid do `cmd.exe` spawnado aqui NÃO é o do updater real — cmd.exe encerra
    // quase imediatamente após o "start" disparar o powershell. Escrevemos um pid provisório (o
    // deste próprio processo runner) só para não deixar o lock sem pid; o SCRIPT gravado no arquivo
    // (detachedWindowsRunnerUpdateScript) se auto-registra com `$PID` real como primeiríssima ação —
    // essa segunda escrita, feita pelo processo que realmente vive até o fim, é a que conta para o
    // launcher detectar corretamente se o updater morreu (start-runner.ps1).
  } catch (error: any) {
    try { unlinkSync(UPDATE_LOCK_FILE); } catch { /* ignore */ }
    const reason = "update externo Windows indisponível: " + String(error?.message ?? error).slice(0, 160);
    console.warn("[runner] " + reason);
    return { handed: false, reason, retryable: true };
  }
  console.log("[runner] update entregue ao script externo; encerrando processo para liberar node_modules");
  setTimeout(() => process.exit(0), 500).unref();
  return { handed: true };
}

// --- live mirror of native CLI sessions: tail the jsonl and push new turns as an
//     EXTERNAL Claude Code (or us) appends them, so the Hub UI updates without refresh. ---
interface Tail { path: string; claude: boolean; offset: number; buf: string; paused: boolean; timer: ReturnType<typeof setInterval>; }
const tails = new Map<string, Tail>();
const MAX_TAILS = 4;
function pollTail(sid: string): void {
  const t = tails.get(sid); if (!t || t.paused) return;
  let size = 0; try { size = statSync(t.path).size; } catch { return; }
  if (size <= t.offset) return;
  const len = size - t.offset; const fd = openSync(t.path, "r"); const b = Buffer.alloc(len);
  try { readSync(fd, b, 0, len, t.offset); } finally { closeSync(fd); }
  t.offset = size; t.buf += b.toString("utf8");
  const lines = t.buf.split("\n"); t.buf = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    for (const e of parseNativeEvents(line, t.claude)) {
      if (e.kind === "message") send({ t: "message", sessionId: sid, message: { role: e.role, text: e.text, ts: e.ts } });
      else send({ t: "activity", sessionId: sid, name: e.name, summary: e.summary, detail: e.detail, path: e.path, adds: e.adds, dels: e.dels, rows: e.rows, background: e.background });
    }
  }
}
function startTail(sid: string): void {
  if (tails.has(sid)) return;
  const f = nativeFilePath(sid); if (!f) return;
  if (tails.size >= MAX_TAILS) { const oldest = tails.keys().next().value; if (oldest) stopTail(oldest); }
  let size = 0; try { size = statSync(f.path).size; } catch { /* new file */ }
  tails.set(sid, { path: f.path, claude: f.claude, offset: size, buf: "", paused: false, timer: setInterval(() => pollTail(sid), 1000) });
}
function stopTail(sid: string): void { const t = tails.get(sid); if (t) { clearInterval(t.timer); tails.delete(sid); } }

// Availability is cached because register runs on every reconnect. Probes are read-only
// version/login-status checks and must never create an inference turn or throwaway session.
// A negative result must NOT stick: probing right before the user runs `claude auth login` would
// otherwise pin the machine to "no AI" for the whole TTL. Success is cached for an hour, failure
// only long enough to avoid a probe storm, so the machine recovers on its own after a login.
let agentsCache: { at: number; list: string[] } | null = null;
let agentsCacheReady = false;
const OK_TTL = 3_600_000, FAIL_TTL = 30_000;
function availableAgentsSnapshot(): string[] { return agentsCacheReady ? (agentsCache?.list || []) : agents.names(); }
async function availableAgents(): Promise<string[]> {
  if (agentsCache && Date.now() - agentsCache.at < (agentsCache.list.length ? OK_TTL : FAIL_TTL)) return agentsCache.list;
  const out: string[] = [];
  for (const n of agents.names()) { try { if (await agents.get(n).available()) out.push(n); } catch { /* skip */ } }
  // Report HONESTLY: an empty list means nothing here is usable (e.g. `claude login` missing /
  // token expired → 401). The old fallback listed every agent anyway, which made the machine
  // look healthy in the UI and turned a clear auth problem into a mystery 401 on send.
  if (!out.length) console.warn('[runner] nenhuma IA disponível — autentique nesta máquina (ex.: `claude login`)');
  agentsCache = { at: Date.now(), list: out };
  agentsCacheReady = true;
  return out;
}
async function agentUsageSnapshot(): Promise<Record<string, unknown | null>> {
  const agentUsage: Record<string, unknown | null> = {};
  for (const name of agents.names()) { const a = agents.get(name); try { agentUsage[name] = a.usage ? await a.usage() : null; } catch { agentUsage[name] = null; } }
  return agentUsage;
}
async function publishAgentCatalog(): Promise<void> {
  const [available, descriptors, agentUsage] = await Promise.all([availableAgents(), agents.describe(), agentUsageSnapshot()]);
  send({ t: "caps", agent: DEFAULT_AGENT, caps: descriptors, agents: available, agentUsage });
}

function nativeDisplayTitleForSession(s: any): string {
  try {
    const key = nativeSessionKeysForManaged(s)[0] || null;
    const h = key ? nativeHistory(key) : null;
    return h?.title || s.title;
  } catch {
    return s.title;
  }
}
function nativeSessionKeysForManaged(s: any): string[] {
  const keys: string[] = [];
  const names = [s.agent, ...agents.names().filter((name) => name !== s.agent)];
  for (const name of names) {
    try {
      const nid = agents.get(name).nativeSessionId?.(s.id);
      const key = nid ? nativeIdForAgent(name, nid) : null;
      if (key && !keys.includes(key)) keys.push(key);
    } catch { /* ignore unavailable adapter */ }
  }
  return keys;
}
function allSessions(): RunnerSession[] {
  const own = store.list().map((s: any) => ({ id: s.id, title: nativeDisplayTitleForSession(s), agent: s.agent, cwd: s.cwd, updatedAt: s.updatedAt, source: "managed" as const, writable: true, started: s.count > 0 }));
  const native = filterUnboundNativeSessions(listNative(), own, (s) => {
    return nativeSessionKeysForManaged(s);
  }).map((n) => ({ id: n.id, title: n.title, agent: n.agent, cwd: n.cwd, updatedAt: n.updatedAt, source: "native" as const, writable: n.agent === "claude-code" || n.agent === "codex", started: true }));
  return [...own, ...native].sort((a, b) => b.updatedAt - a.updatedAt);
}
function recentDirsList(sessions: RunnerSession[], n = 10): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const s of sessions) {
    const d = (s.cwd || "").trim();
    if (!d || seen.has(d)) continue;
    seen.add(d); out.push(d);
    if (out.length >= n) break;
  }
  return out;
}
function pushSessions(): void {
  const sessions = allSessions();
  send({ t: "sessions", sessions, recentDirs: recentDirsList(sessions) });
}
function pushRuns(): void { send({ t: "runs", active: [...activeRuns, ...managedRuns] }); }
function pushExecutionManifest(reqId: string): void {
  send({ t: "execution_manifest", reqId, entries: EXECUTIONS_ENABLED ? executionStore.manifest() : [] });
}
function pushExecutionEvents(reqId: string, rootExecutionId: string, afterSeq: number, limit?: number): void {
  if (!EXECUTIONS_ENABLED) { send({ t: "error", reqId, message: "acompanhamento de execuções desativado neste Runner" }); return; }
  const entry = executionStore.manifest().find((item) => item.rootExecutionId === rootExecutionId);
  if (!entry) { send({ t: "error", reqId, message: "execução não encontrada neste Runner" }); return; }
  const page = executionStore.events(rootExecutionId, afterSeq, limit);
  if (page.events.length && page.events[0].seq !== afterSeq + 1) {
    send({ t: "error", reqId, message: `replay indisponível: primeiro evento retido é ${page.events[0].seq}, esperado ${afterSeq + 1}` });
    return;
  }
  send({ t: "execution_events", reqId, rootExecutionId, journalId: entry.journalId,
    events: page.events, nextSeq: page.nextSeq });
}

const LIVE_EXECUTION_STATES = new Set(["queued", "running", "waiting_input"]);
const NATIVE_EXECUTION_STALE_MS = 10 * 60_000;
function reconcileNativeExecutions(sessionId: string): number {
  if (!isNativeId(sessionId) || activeRuns.has(sessionId)) return 0;
  const h = nativeHistory(sessionId);
  if (!h) return 0;
  let changed = 0;
  const assistants = h.messages.filter((m) => m.role === "assistant" && m.text && m.completion === "completed");
  for (const snapshot of executionStore.rootsForSession(sessionId)) {
    const root = snapshot.nodes.find((node) => node.executionId === snapshot.rootExecutionId);
    if (!root || !LIVE_EXECUTION_STATES.has(root.state)) continue;
    const started = root.startedAt || root.queuedAt || 0;
    const reply = assistants.find((m) => m.ts >= started - 1000);
    if (reply) {
      executionStore.append(root.rootExecutionId, root.executionId, { kind: "summary", text: reply.text.slice(0, 20_000) });
      executionStore.append(root.rootExecutionId, root.executionId, { kind: "state_changed", from: root.state, to: "succeeded", reason: "Resposta nativa reconciliada pelo transcript." });
      changed++;
    } else if (started && Date.now() - started > NATIVE_EXECUTION_STALE_MS) {
      executionStore.append(root.rootExecutionId, root.executionId, { kind: "state_changed", from: root.state, to: "orphaned", reason: "Terminal nativo não observado; nenhum processo ativo rastreável no Jarvis." });
      changed++;
    }
  }
  return changed;
}

async function doHistory(reqId: string, sessionId: string): Promise<void> {
  if (isNativeId(sessionId)) {
    reconcileNativeExecutions(sessionId);
    const h = nativeHistory(sessionId);
    if (!h) { send({ t: "error", reqId, message: "sessão nativa não encontrada" }); return; }
    const live = pendingActivityReplay(executionStore, sessionId, h.messages);
    send({ t: "history", reqId, sessionId, title: h.title, agent: h.agent, cwd: h.cwd, writable: h.agent === "claude-code" || h.agent === "codex", inputTokens: h.inputTokens, contextWindowTokens: h.contextWindowTokens, model: h.model, effort: h.effort, permissionMode: sessionPermissionMode(sessionId), total: h.messages.length, messages: h.messages.map((m) => ({ role: m.role, text: m.text, ts: m.ts, name: m.name, detail: m.detail, path: m.path, adds: m.adds, dels: m.dels, rows: m.rows, activity: m.activity, interrupted: m.interrupted })), files: sessionFiles(sessionId), liveActivity: live?.events, liveState: live?.state, liveTurnId: live?.turnId, liveUpdatedAt: live?.updatedAt, liveTruncated: live?.truncated });
    startTail(sessionId); // live-mirror new turns (external CLI) to the Hub
  } else {
    if (store.isHidden(sessionId)) { send({ t: "error", reqId, message: "sessão interna não pode ser aberta pelo chat" }); return; }
    const s = store.ensure(sessionId);
    await reconcileFromNative(s);
    const all = store.history(s.id);
    const nid = agents.get(s.agent).nativeSessionId?.(s.id);
    const nativeKey = nid ? nativeIdForAgent(s.agent, nid) : null, nh = nativeKey ? nativeHistory(nativeKey) : null, lastUsage = [...all].reverse().find((m: any) => m.usage)?.usage;
    const nativeFiles = nativeKey ? sessionFiles(nativeKey) : [], derivedFiles = touchedFilesFromMessages(all), paths = new Set(nativeFiles.map((f) => f.path));
    const live = pendingActivityReplay(executionStore, s.id, all);
    send({
      t: "history", reqId, sessionId: s.id, title: nh?.title || s.title, agent: s.agent, cwd: s.cwd,
      writable: true, total: all.length, nativeId: nid, inputTokens: nh?.inputTokens, contextWindowTokens: nh?.contextWindowTokens, model: nh?.model || lastUsage?.model, effort: nh?.effort || lastUsage?.effort, permissionMode: sessionPermissionMode(s.id),
      messages: all.map((m: any) => ({
        role: m.role, text: m.text, ts: m.ts, agent: m.agent, speaker: m.speaker,
        images: m.images, files: m.files, activity: m.activity, usage: m.usage, contextManifest: m.contextManifest, interrupted: m.interrupted, restored: m.restored,
      })),
      files: [...nativeFiles, ...derivedFiles.filter((f) => !paths.has(f.path))],
      liveActivity: live?.events, liveState: live?.state, liveTurnId: live?.turnId,
      liveUpdatedAt: live?.updatedAt, liveTruncated: live?.truncated,
    });
  }
}

/** cwd / agent of a session on THIS machine (managed or native), for "@" search, "!" and "#" memory. */
function sessCwd(sid?: string): string {
  const cwd = !sid ? CWD : isNativeId(sid) ? (nativeInfo(sid)?.cwd || CWD) : (store.get(sid)?.cwd || CWD);
  ensureWorkspaceRoot(cwd);
  return cwd;
}

/** Run a command and return stdout ("" on failure/timeout) — feeds Design Mode preview discovery. */
function previewExec(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cmd, args, { windowsHide: true });
      let out = "";
      let settled = false;
      const finish = (v: string) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill(); } catch { /* already gone */ } resolve(v); };
      const timer = setTimeout(() => finish(out), 2500);
      child.stdout?.on("data", (d) => { out += String(d); if (out.length > 512_000) finish(out); });
      child.on("error", () => finish(""));
      child.on("close", () => finish(out));
    } catch { resolve(""); }
  });
}
function sessAgent(sid?: string): string | undefined { if (!sid) return undefined; if (isNativeId(sid)) return nativeInfo(sid)?.agent; return store.get(sid)?.agent; }

interface PendingMemoryPreview {
  preview: MemoryAppendPreview;
  sessionId?: string;
  actor?: ContextActor;
  agent?: string;
  cwd: string;
  expiresAt: number;
}
const pendingMemoryPreviews = new Map<string, PendingMemoryPreview>();
const MEMORY_PREVIEW_TTL_MS = 5 * 60_000;
function cleanExpiredMemoryPreviews(): void {
  const now = Date.now();
  for (const [token, pending] of pendingMemoryPreviews) if (pending.expiresAt <= now) pendingMemoryPreviews.delete(token);
}

// Live turns on this machine, so a {t:cancel} from the Hub can kill the actual agent process.
const runAborts = new Map<string, AbortController>();
// Canonical execution controls are keyed by the exact root, never just by session: cancelling an
// old turn must not accidentally abort a newer turn that happens to reuse the same conversation.
const executionAborts = new Map<string, AbortController>();

function runnerManagedSecurity(agent: string, write: boolean): ManagedExecutionSecurity | undefined {
  if (agent === "mock" && process.env.JARVIS_ENABLE_MOCK === "1" && !write) return { commitPrevention: "provider_config", readOnlyEnforcement: "provider_sandbox" };
  if (agent === "claude-code") return { commitPrevention: "provider_config", readOnlyEnforcement: write ? undefined : "provider_sandbox" };
  if (agent === "codex" && !write) return { commitPrevention: "provider_config", readOnlyEnforcement: "provider_sandbox" };
  if (agent === "aider" && write) return { commitPrevention: "provider_config" };
  return undefined;
}
const runnerManagedExecution = new ManagedExecutionService({
  runnerId: RUNNER_ID, store: executionStore, agents, worktrees: new ManagedWorktreeManager(EXECUTION_WORKTREE_ROOT),
  hiddenSessions: {
    async create(input) {
      const existing = store.get(input.idHint);
      if (existing) {
        if (!store.isHidden(input.idHint) || existing.rootExecutionId !== input.rootExecutionId || existing.executionId !== input.executionId || existing.agent !== input.agent || existing.cwd !== input.cwd) {
          throw new Error(`binding de sessão interna divergente para ${input.idHint}`);
        }
      } else store.ensure(input.idHint, { title: input.title, agent: input.agent, cwd: input.cwd, hidden: true, rootExecutionId: input.rootExecutionId, executionId: input.executionId });
      return { sessionId: input.idHint };
    },
    append(sessionId, message) { store.add(sessionId, { role: message.role, text: message.text, ts: message.at }); },
  },
  securityFor: (task) => runnerManagedSecurity(task.agent, task.write === true),
  invoke: async (input) => {
    const reply = await input.adapter.send(input.sessionId, input.prompt, input.cwd, {
      model: input.task.model, effort: input.task.effort, signal: input.signal,
      managed: { workspaceAccess: input.lease.access, preventCommits: true },
    }, input.onEvent);
    if (reply.usage) send({ t: "execution_usage_record", rootExecutionId: executionStore.findNode(input.lease.executionId)?.rootExecutionId || input.task.id, sessionId: input.sessionId, agent: input.task.agent, usage: { ...reply.usage, costKind: reply.usage.costKind || "unavailable", source: reply.usage.source || "adapter não declarou a origem do uso" } });
    return reply;
  },
  onEvent: (event) => send({ t: "execution_event", sessionId: event.rootExecutionId, event }),
  onChildUsage: (input) => send({ t: "execution_usage_record", rootExecutionId: input.rootExecutionId, sessionId: input.sessionId, agent: input.agent, usage: input.usage }),
});

type ExecutionDelegateCommand = Extract<HubToRunner, { t: "execution_delegate" }>;
type ExecutionDelegateResult = Extract<RunnerToHub, { t: "execution_delegate_result" }>;
const DELEGATE_RESULTS_FILE = join(JDIR, "execution-delegate-results.json");
const delegateResults = (() => {
  try {
    const rows = JSON.parse(readFileSync(DELEGATE_RESULTS_FILE, "utf8"));
    return new Map<string, ExecutionDelegateResult>((Array.isArray(rows) ? rows : []).filter((row: any) => row?.t === "execution_delegate_result" && typeof row.requestId === "string" && typeof row.ok === "boolean").slice(-500).map((row: ExecutionDelegateResult) => [row.requestId, row]));
  } catch { return new Map<string, ExecutionDelegateResult>(); }
})();
function rememberDelegateResult(result: ExecutionDelegateResult): void {
  delegateResults.set(result.requestId, result); while (delegateResults.size > 500) { const oldest = delegateResults.keys().next().value; if (oldest) delegateResults.delete(oldest); else break; }
  try { writeJsonAtomic(DELEGATE_RESULTS_FILE, [...delegateResults.values()]); } catch { /* outbox still preserves the live reply */ }
  send(result);
}
function handleExecutionDelegate(command: ExecutionDelegateCommand): void {
  const cached = delegateResults.get(command.requestId); if (cached) { send(cached); return; }
  const plan: ManagedExecutionPlan = { ...command.plan, tasks: command.plan.tasks.map((task) => ({ ...task, write: task.write === undefined ? EXECUTION_DEFAULT_WRITE : task.write })) };
  const policy: ManagedExecutionPolicyInput = { ...command.policy,
    maxConcurrency: Math.min(EXECUTION_MAX_CONCURRENCY, command.policy?.maxConcurrency ?? EXECUTION_MAX_CONCURRENCY),
    maxDepth: Math.min(EXECUTION_MAX_DEPTH, command.policy?.maxDepth ?? EXECUTION_MAX_DEPTH) };
  let accepted = false; const ctrl = new AbortController();
  managedRuns.add(plan.rootExecutionId); executionAborts.set(plan.rootExecutionId, ctrl); pushRuns();
  void runnerManagedExecution.run(plan, { title: command.title, policy, signal: ctrl.signal,
    onAccepted: (rootExecutionId) => { accepted = true; rememberDelegateResult({ t: "execution_delegate_result", requestId: command.requestId, ok: true, rootExecutionId }); },
  }).catch((error) => {
    const message = String((error as Error)?.message || error);
    if (!accepted) rememberDelegateResult({ t: "execution_delegate_result", requestId: command.requestId, ok: false, error: message });
    console.error(`[runner] workflow gerenciado ${plan.rootExecutionId} falhou: ${message}`);
  }).finally(() => {
    managedRuns.delete(plan.rootExecutionId); if (executionAborts.get(plan.rootExecutionId) === ctrl) executionAborts.delete(plan.rootExecutionId); pushRuns();
  });
}

function councilFinalSummary(rootExecutionId: string, finalTaskId: string): string | undefined {
  const finalId = managedChildExecutionId(rootExecutionId, finalTaskId);
  const final = executionStore.findNode(finalId)?.node;
  if (final?.summary?.trim()) return final.summary;
  return executionStore.findNode(rootExecutionId)?.node.summary;
}

function handleCouncilStart(command: {
  requestId: string;
  sessionId: string;
  requestText: string;
  mode: "quick" | "technical" | "critical" | "deep";
  finalTaskId: string;
  title?: string;
  plan: ManagedExecutionPlan;
  policy?: ManagedExecutionPolicyInput;
}): void {
  if (store.isHidden(command.sessionId)) { send({ t: "error", reqId: command.requestId, message: "sessão interna não aceita Conselho" }); return; }
  if (isNativeId(command.sessionId)) { send({ t: "error", reqId: command.requestId, message: "Conselho ainda não grava resultado em sessão nativa" }); return; }
  const s = store.get(command.sessionId);
  if (!s) { send({ t: "error", reqId: command.requestId, message: "sessão não encontrada" }); return; }
  const at = Date.now();
  store.add(command.sessionId, { role: "user", text: command.requestText, ts: at, agent: "jarvis" });
  send({ t: "message", sessionId: command.sessionId, message: { role: "user", text: command.requestText, ts: at, agent: "jarvis" } });
  pushSessions();

  const ctrl = new AbortController();
  managedRuns.add(command.plan.rootExecutionId); executionAborts.set(command.plan.rootExecutionId, ctrl); pushRuns();
  void runnerManagedExecution.run(command.plan, { title: command.title, policy: command.policy, signal: ctrl.signal })
    .then((report) => {
      const text = formatCouncilFinalMessage({
        mode: command.mode,
        rootExecutionId: command.plan.rootExecutionId,
        summary: councilFinalSummary(command.plan.rootExecutionId, command.finalTaskId),
        failed: report.state !== "succeeded",
      });
      const ts = Date.now();
      store.add(command.sessionId, { role: "assistant", text, ts, agent: "jarvis" });
      send({ t: "message", sessionId: command.sessionId, message: { role: "assistant", text, ts, agent: "jarvis" } });
      pushSessions();
    })
    .catch((error) => send({ t: "error", reqId: command.requestId, message: "Conselho: " + String((error as Error)?.message || error) }))
    .finally(() => {
      managedRuns.delete(command.plan.rootExecutionId);
      if (executionAborts.get(command.plan.rootExecutionId) === ctrl) executionAborts.delete(command.plan.rootExecutionId);
      pushRuns();
    });
}


/** Espaço de Soluções NESTA máquina. Espelha handleCouncilStart: o Hub montou o plano e é dono da
 *  posse; aqui rodam os candidatos e o juiz, e a mensagem final entra no store DESTA máquina —
 *  é onde a sessão vive. O cálculo do vencedor vem do core, o mesmo que o Hub usa no caminho local. */
function handleTournamentStart(command: {
  requestId: string;
  sessionId: string;
  requestText: string;
  mode: SolutionWorkspaceMode;
  judgeTaskId: string;
  candidateTaskIds: string[];
  title?: string;
  plan: ManagedExecutionPlan;
  policy?: ManagedExecutionPolicyInput;
}): void {
  const flowLabel = command.mode === "benchmark" ? "Benchmark" : command.mode === "audit" ? "Auditoria" : "Revisão paralela";
  if (store.isHidden(command.sessionId)) { send({ t: "error", reqId: command.requestId, message: `sessão interna não aceita ${flowLabel}` }); return; }
  if (isNativeId(command.sessionId)) { send({ t: "error", reqId: command.requestId, message: `${flowLabel} ainda não grava resultado em sessão nativa` }); return; }
  const s = store.get(command.sessionId);
  if (!s) { send({ t: "error", reqId: command.requestId, message: "sessão não encontrada" }); return; }
  const at = Date.now();
  store.add(command.sessionId, { role: "user", text: command.requestText, ts: at, agent: "jarvis" });
  send({ t: "message", sessionId: command.sessionId, message: { role: "user", text: command.requestText, ts: at, agent: "jarvis" } });
  pushSessions();

  const ctrl = new AbortController();
  managedRuns.add(command.plan.rootExecutionId); executionAborts.set(command.plan.rootExecutionId, ctrl); pushRuns();
  void runnerManagedExecution.run(command.plan, { title: command.title, policy: command.policy, signal: ctrl.signal })
    .then((report) => {
      const judgeSummary = councilFinalSummary(command.plan.rootExecutionId, command.judgeTaskId);
      const verdict = parseJudgeScores(judgeSummary);
      const scores = new Map(verdict.scores.map((sc) => [sc.id, sc.score]));
      const results = tournamentCandidateResults(executionStore, command.plan.rootExecutionId, command.candidateTaskIds, scores);
      const outcome = selectTournamentWinner(results, { declaredWinnerId: verdict.declaredWinnerId });
      const text = formatTournamentFinalMessage({ rootExecutionId: command.plan.rootExecutionId, outcome, summary: report.state === "succeeded" ? judgeSummary : undefined, mode: command.mode });
      const ts = Date.now();
      store.add(command.sessionId, { role: "assistant", text, ts, agent: "jarvis" });
      send({ t: "message", sessionId: command.sessionId, message: { role: "assistant", text, ts, agent: "jarvis" } });
      pushSessions();
    })
    .catch((error) => send({ t: "error", reqId: command.requestId, message: `${flowLabel}: ` + String((error as Error)?.message || error) }))
    .finally(() => {
      managedRuns.delete(command.plan.rootExecutionId);
      if (executionAborts.get(command.plan.rootExecutionId) === ctrl) executionAborts.delete(command.plan.rootExecutionId);
      pushRuns();
    });
}


/* ------------------------------------------------------------------ Debate NESTA maquina
 * O LAÇO é o do core (runDebate) — o mesmo que o Hub usa quando a sessão é dele. O que muda aqui
 * são só os efeitos colaterais e, principalmente, QUEM ESCOLHE OS DEBATENTES: disponibilidade de
 * CLI é fato desta máquina, então o Hub não teria como decidir sem chutar.
 */
interface RunnerLiveDebate {
  debateId: string;
  sessionId: string;
  pending: string[];
  all: string[];
  closed: boolean;
}
const liveDebates = new Map<string, RunnerLiveDebate>();
function liveDebateForSession(sessionId: string): RunnerLiveDebate | undefined {
  let found: RunnerLiveDebate | undefined;
  for (const d of liveDebates.values()) if (d.sessionId === sessionId) found = d;
  return found;
}

/** Opções compatíveis com o que a IA realmente oferece. Meta-análise pura: MCP desligado, como no Hub. */
async function debateAgentOpts(agent: AgentAdapter, requestedModel?: string, requestedEffort?: string): Promise<SendOpts> {
  const caps = await agent.capabilities();
  const model = requestedModel && caps.models.some((m) => m.id === requestedModel) ? requestedModel : undefined;
  const selected = model ? caps.models.find((m) => m.id === model) : undefined;
  const effort = requestedEffort && selected?.efforts.includes(requestedEffort) ? requestedEffort : undefined;
  return { model, effort, noMcp: true };
}

/** Recado do usuário para o debate vivo desta máquina. Publica no chat daqui (o Hub relaya) e
 *  enfileira para a próxima rodada; a síntese ainda responde o que chegou tarde. */
function handleDebateInterject(m: { reqId: string; sessionId: string; text: string; msgId?: string }): void {
  const live = liveDebateForSession(m.sessionId);
  const recado = String(m.text || "").trim().slice(0, DEBATE_INTERJECTION_MAX_CHARS);
  if (!live || live.closed || !recado) {
    send({ t: "debate_said", reqId: m.reqId, ok: false, sessionId: m.sessionId, msgId: m.msgId, message: "Nenhum debate aceitando recado nesta sessão." });
    return;
  }
  live.pending.push(recado);
  live.all.push(recado);
  const ts = Date.now();
  const shown = `💬 Recado ao debate: ${recado}`;
  store.add(live.sessionId, { role: "user", text: shown, ts, agent: "jarvis" });
  send({ t: "message", sessionId: live.sessionId, message: { role: "user", text: shown, ts, agent: "jarvis" } });
  pushSessions();
  send({ t: "debate_said", reqId: m.reqId, ok: true, sessionId: live.sessionId, debateId: live.debateId, pending: live.pending.length, msgId: m.msgId, message: "Recado anotado — entra na próxima etapa do debate (a rodada seguinte, ou o veredito final se o debate fechar antes)." });
}

async function handleDebateStart(command: {
  requestId: string;
  sessionId: string;
  debateId: string;
  requestText: string;
  topic: string;
  agents?: string[];
  effortLevel: string;
  maxRounds: number;
  policy?: ManagedExecutionPolicyInput;
}): Promise<void> {
  const fail = (message: string): void => { send({ t: "error", reqId: command.requestId, message }); };
  if (store.isHidden(command.sessionId)) { fail("sessão interna não aceita Debate"); return; }
  if (isNativeId(command.sessionId)) { fail("Debate ainda não grava resultado em sessão nativa"); return; }
  const s = store.get(command.sessionId);
  if (!s) { fail("sessão não encontrada"); return; }

  // Seleção NESTA máquina: 2+ IAs distintas, disponíveis e com one-shot. Cada uma usa o SEU modelo
  // default e o esforço mapeado para a escala dela.
  const effortLevel = normalizeEffortLevel(command.effortLevel);
  const wanted = new Set((command.agents || []).filter(Boolean));
  const debaters: DebateDebater[] = [];
  let idx = 0;
  for (const name of agents.names()) {
    if (wanted.size && !wanted.has(name)) continue;
    const a = agents.get(name);
    if (!a.oneShot) continue;
    try { if (!(await a.available())) continue; } catch { continue; }
    let model: string | undefined, effort: string | undefined;
    try { const caps = await a.capabilities(); const m = caps.models.find((x) => x.id === (caps as any).defaultModel) || caps.models[0]; model = m?.id; effort = resolveEffortLevel(effortLevel, m?.efforts, (m as any)?.defaultEffort); }
    catch { /* a IA decide */ }
    debaters.push({ id: `p${++idx}`, agent: name, model, effort, label: name });
  }
  if (debaters.length < 2) { fail("Debate exige ao menos 2 IAs disponíveis nesta máquina (com suporte a análise one-shot)"); return; }

  const maxRounds = clampDebateRounds(command.maxRounds);
  const cwd = s.cwd || CWD;
  const debateId = command.debateId;
  const at = Date.now();
  store.add(command.sessionId, { role: "user", text: command.requestText, ts: at, agent: "jarvis" });
  send({ t: "message", sessionId: command.sessionId, message: { role: "user", text: command.requestText, ts: at, agent: "jarvis" } });
  pushSessions();

  const ctrl = new AbortController();
  managedRuns.add(debateId); executionAborts.set(debateId, ctrl); pushRuns();
  const live: RunnerLiveDebate = { debateId, sessionId: command.sessionId, pending: [], all: [], closed: false };
  liveDebates.set(debateId, live);
  send({ t: "debate_started", sessionId: command.sessionId, debateId, debaters: debaters.map((d) => d.label), maxRounds });

  let useManaged = false;
  if (EXECUTIONS_ENABLED) {
    try { await runnerManagedExecution.openRoot({ rootExecutionId: debateId, runnerId: RUNNER_ID, cwd, title: `🗣️ Debate · ${command.topic.split(/\r?\n/)[0].slice(0, 120)}` }); useManaged = true; }
    catch (error) { console.error(`[runner] debate ${debateId} sem trabalho gerenciado: ${String((error as Error)?.message || error)}`); }
  }
  const emitProgress = (round: number, phase: string, states: Array<{ label: string; state: string }>, interjected: number): void => {
    send({ t: "debate_progress", sessionId: command.sessionId, debateId, round, maxRounds, phase, rootExecutionId: useManaged ? debateId : undefined, debaters: states, interjected, canSay: !live.closed });
  };
  const postAssistant = (text: string): void => {
    const ts = Date.now();
    store.add(command.sessionId, { role: "assistant", text, ts, agent: "jarvis" });
    send({ t: "message", sessionId: command.sessionId, message: { role: "assistant", text, ts, agent: "jarvis" } });
    pushSessions();
  };
  // O juiz é o primeiro debatente: já provamos que existe aqui e que faz one-shot. Escolher pela
  // config do Hub nomearia uma IA que pode não estar instalada nesta máquina.
  const judge = agents.get(debaters[0].agent);

  let converged = false, failed = false, roundsDone = 0;
  const host: DebateHost = {
    postAssistant,
    emitProgress: (p) => emitProgress(p.round, p.phase, p.debaters, p.interjected),
    drainInterjections: () => live.pending.splice(0),
    allInterjections: () => [...live.all],
    closeInterjections: () => { live.closed = true; },
    runRound: async ({ round, promptFor, onState }): Promise<DebateRoundOutcome> => {
      if (useManaged) {
        const plan: ManagedExecutionPlan = { rootExecutionId: debateId, runnerId: RUNNER_ID, tasks: debaters.map((d) => ({ id: `r${round}-${d.id}`, title: `${d.label} · rodada ${round}`, prompt: promptFor(d), agent: d.agent, cwd, depth: 1, write: false, model: d.model, effort: d.effort })) };
        const report = await runnerManagedExecution.run(plan, {
          continueRoot: true,
          phase: { id: `r${round}`, title: `Rodada ${round}/${maxRounds}` },
          policy: { ...(command.policy || {}), maxConcurrency: debaters.length, maxDepth: 2, maxTasks: debaters.length },
          signal: ctrl.signal,
        });
        const byId = new Map(report.tasks.map((rec) => [rec.task.id, rec]));
        let anyFailed = false;
        const states: string[] = [];
        const responses = debaters.map((d) => {
          const rec = byId.get(`r${round}-${d.id}`);
          const ok = rec?.state === "succeeded";
          const text = (rec?.summary || "").trim();
          if (!ok) anyFailed = true;
          states.push(ok ? "done" : "failed");
          return { id: d.id, label: d.label, text: ok && text ? text : `(falha: ${rec?.error || rec?.state || "sem resposta"})` };
        });
        return { responses, failed: anyFailed, states };
      }
      let anyFailed = false;
      const states: string[] = debaters.map(() => "running");
      const responses = await Promise.all(debaters.map(async (d, i) => {
        try {
          const a = agents.get(d.agent);
          const opts = await debateAgentOpts(a, d.model, d.effort);
          const reply = a.oneShot ? await a.oneShot(promptFor(d), opts) : await a.send("__debate__", promptFor(d), cwd, opts);
          states[i] = "done"; onState(i, "done");
          return { id: d.id, label: d.label, text: (reply.text || "").trim() || "(sem resposta)" };
        } catch (e: any) {
          anyFailed = true; states[i] = "failed"; onState(i, "failed");
          return { id: d.id, label: d.label, text: "(falha: " + String(e?.message ?? e) + ")" };
        }
      }));
      return { responses, failed: anyFailed, states };
    },
    oneShotJudge: async (prompt) => {
      const opts = await debateAgentOpts(judge);
      const reply = judge.oneShot ? await judge.oneShot(prompt, opts) : await judge.send("__debatejudge__", prompt, cwd, opts);
      return reply.text || "";
    },
    publishRoundVerdict: (round, verdict: DebateVerdict) => {
      if (useManaged) runnerManagedExecution.publishSummary(debateId, managedPhaseExecutionId(debateId, `r${round}`), `Juiz: ${verdict.converged ? "consenso" : "ainda diverge"} (confiança ${(verdict.confidence * 100).toFixed(0)}%) — ${verdict.reason}`);
    },
    get aborted() { return ctrl.signal.aborted; },
  };

  try {
    const result = await runDebate(host, { topic: command.topic, debaters, maxRounds });
    roundsDone = result.rounds; converged = result.converged; failed = result.failed;
    if (ctrl.signal.aborted && live.pending.length) postAssistant(`_Observação: ${live.pending.length} recado(s) enviado(s) durante o debate não foram usados — o debate foi cancelado antes da rodada seguinte._`);
  } catch (error: any) {
    failed = true;
    fail("Debate: " + String(error?.message ?? error));
  } finally {
    emitProgress(roundsDone, "done", [], 0);
    if (useManaged) {
      const state = ctrl.signal.aborted ? "cancelled" : failed ? "failed" : "succeeded";
      const outcome = converged ? `Consenso em ${roundsDone} rodada(s)` : `Sem consenso em ${roundsDone} rodada(s)`;
      try { runnerManagedExecution.closeRoot(debateId, state, `${outcome} · ${debaters.length} IAs`); }
      catch (error) { console.error(`[runner] debate ${debateId} não encerrou o trabalho: ${String((error as Error)?.message || error)}`); }
    }
    liveDebates.delete(debateId);
    managedRuns.delete(debateId);
    if (executionAborts.get(debateId) === ctrl) executionAborts.delete(debateId);
    pushRuns();
  }
}

type ExecutionControlCommand = Extract<HubToRunner, { t: "execution_control" }>;
type ExecutionControlResult = Extract<RunnerToHub, { t: "execution_control_result" }>;
const CONTROL_RESULTS_FILE = join(JDIR, "execution-control-results.json");
const CONTROL_RESULT_LIMIT = 500;

function loadExecutionControlResults(): Map<string, ExecutionControlResult> {
  try {
    const parsed = JSON.parse(readFileSync(CONTROL_RESULTS_FILE, "utf8"));
    if (!Array.isArray(parsed)) return new Map();
    return new Map(parsed.flatMap((row: unknown) => {
      const value = row as Partial<ExecutionControlResult>;
      return value?.t === "execution_control_result" && typeof value.requestId === "string"
        && typeof value.executionId === "string" && typeof value.ok === "boolean"
        && Array.isArray(value.affectedIds) && Array.isArray(value.unsupportedIds)
        ? [[value.requestId, value as ExecutionControlResult] as const] : [];
    }).slice(-CONTROL_RESULT_LIMIT));
  } catch { return new Map(); }
}

const executionControlResults = loadExecutionControlResults();

function rememberExecutionControl(result: ExecutionControlResult): void {
  executionControlResults.set(result.requestId, result);
  while (executionControlResults.size > CONTROL_RESULT_LIMIT) {
    const oldest = executionControlResults.keys().next().value;
    if (oldest) executionControlResults.delete(oldest); else break;
  }
  try { writeJsonAtomic(CONTROL_RESULTS_FILE, [...executionControlResults.values()]); }
  catch (error) { console.warn("[runner] não foi possível persistir resultado de controle:", String(error)); }
  send(result);
}

function handleExecutionControl(command: ExecutionControlCommand): void {
  const cached = executionControlResults.get(command.requestId);
  if (cached) { send(cached); return; }
  const found = executionStore.findNode(command.executionId);
  let result: ExecutionControlResult;
  if (!found) {
    result = { t: "execution_control_result", requestId: command.requestId, executionId: command.executionId,
      ok: false, affectedIds: [], unsupportedIds: [command.executionId], error: "execução não encontrada neste Runner" };
  } else if (command.action !== "cancel" && command.action !== "cancel_subtree") {
    result = { t: "execution_control_result", requestId: command.requestId, executionId: command.executionId,
      ok: false, affectedIds: [], unsupportedIds: [command.executionId],
      error: `controle ${command.action} não é suportado por este Runner` };
  } else if (found.node.executionId !== found.node.rootExecutionId) {
    result = { t: "execution_control_result", requestId: command.requestId, executionId: command.executionId,
      ok: false, affectedIds: [], unsupportedIds: [command.executionId],
      error: "cancelamento por nó não é suportado; cancele a execução raiz" };
  } else {
    const ctrl = executionAborts.get(found.rootExecutionId);
    if (!ctrl || ctrl.signal.aborted) {
      result = { t: "execution_control_result", requestId: command.requestId, executionId: command.executionId,
        ok: false, affectedIds: [], unsupportedIds: [], error: "a execução raiz não está ativa" };
    } else {
      ctrl.abort();
      result = { t: "execution_control_result", requestId: command.requestId, executionId: command.executionId,
        ok: true, affectedIds: [command.executionId], unsupportedIds: [] };
    }
  }
  rememberExecutionControl(result);
}

async function executeRunnerAgentTurn(sessionId: string, selected: AgentAdapter, agentInput: string, cwd: string, opts: SendOpts, ctrl: AbortController): Promise<Awaited<ReturnType<AgentAdapter["send"]>> & { activity: AgentEvent[] }> {
  const turnId = opts.turnId || randomUUID();
  const sequencer = createEventSequencer(turnId);
  const bridge = createAgentEventBridge(turnId, sequencer);
  const activity: AgentEvent[] = [];
  turnsWithWork.delete(sessionId);
  const profile = EXECUTION_ADAPTER_PROFILES[selected.name as keyof typeof EXECUTION_ADAPTER_PROFILES];
  const rootExecutionId = executionRootId(RUNNER_ID, sessionId, turnId);
  const tracker = new ExecutionTracker(executionStore, {
    runnerId: RUNNER_ID, sessionId, turnId, agent: selected.name, cwd,
    model: opts.model, effort: opts.effort, profile,
  }, EXECUTIONS_ENABLED ? (event) => send({ t: "execution_event", sessionId, event }) : undefined,
  (usage) => send({ t: "execution_usage_record", rootExecutionId, sessionId, agent: selected.name, usage }));
  executionAborts.set(tracker.rootExecutionId, ctrl);
  const emit = (event: AgentEvent, project = true): void => {
    if (activity.length < 600) activity.push(event);
    // Marca a sessão assim que o turno produz trabalho de verdade: é o que o `dropLast` consulta para
    // recusar apagar a pergunta. `activity` é truncado em 600 eventos; este sinal não pode ser.
    if (turnProducedWork([event])) turnsWithWork.add(sessionId);
    if (project) {
      try { tracker?.handleAgentEvent(event); }
      catch (error) { console.warn(`[runner] falha ao projetar execução ${tracker?.rootExecutionId || turnId}:`, String(error)); }
    }
    send({ t: "agent_event", sessionId, agent: selected.name, event });
  };
  try {
    emit(bridge.accepted()); emit(bridge.started());
    const prior = store.history(sessionId).slice(0, -1).filter((m) => m.role === "user" || m.role === "assistant").map((m) => ({ role: m.role as "user" | "assistant", text: m.text }));
    const reply = await selected.send(sessionId, agentInput, cwd, { ...opts, permissionMode: opts.permissionMode ?? sessionPermissionMode(sessionId), turnId, history: prior, signal: ctrl.signal }, (ev) => {
      if (isProviderExecutionEvent(ev)) {
        let projected: ReturnType<ExecutionTracker["handleProviderEvent"]> | undefined;
        let projectionFailed = false;
        try { projected = tracker?.handleProviderEvent(ev); }
        catch (error) { projectionFailed = true; console.warn(`[runner] falha ao projetar subprocesso em ${tracker?.rootExecutionId || turnId}:`, String(error)); }
        if (ev.kind === "execution_activity") {
          const childActivity = projected?.activity || (!tracker || projectionFailed ? redactProviderExecutionActivity(ev.event, cwd) : undefined);
          if (childActivity) {
            const event = bridge.provider({ ...childActivity, parentId: ev.providerId });
            event.executionId = projected?.executionId;
            emit(event, false);
          }
        }
      } else emit(bridge.provider(ev));
    });
    if (reply.usage || opts.model || opts.effort || opts.fastMode) reply.usage = { costKind: "unavailable", source: "Jarvis turn selection", ...reply.usage, model: reply.usage?.model || opts.model, effort: reply.usage?.effort || opts.effort, fastMode: reply.usage?.fastMode || opts.fastMode || undefined };
    if (reply.usage) emit(bridge.usage(reply.usage));
    emit(bridge.completed(reply.text));
    return { ...reply, activity };
  } catch (e: any) {
    if (ctrl.signal.aborted || String(e?.message) === ABORTED) { if (!sequencer.terminal) emit(bridge.cancelled("Cancelada por solicitação do usuário.")); }
    else if (!sequencer.terminal) emit(bridge.failed(String(e?.message ?? e), "PROVIDER_ERROR"));
    // Mesma regra do Hub: o que a IA já produziu viaja no erro para runManagedTurn PERSISTIR, em vez
    // de o cancelamento apagar o turno inteiro do histórico desta máquina.
    attachPartialTurn(e, activity);
    throw e;
  } finally {
    if (executionAborts.get(tracker.rootExecutionId) === ctrl) executionAborts.delete(tracker.rootExecutionId);
  }
}

async function reconcileFromNative(s: ReturnType<typeof store.ensure>, beforeTurn = false): Promise<void> {
  try {
    const nid = agents.get(s.agent).nativeSessionId?.(s.id);
    await recoverSessionHistory({ store, sessionId: s.id, executions: executionStore,
      nativeKey: nid ? nativeIdForAgent(s.agent, nid) : null, isBusy: () => !beforeTurn && activeRuns.has(s.id) });
  } catch (error) { console.warn("[runner] history recovery failed", s.id, String(error)); }
}

// IDE-WS-01 — explicit roots, owner-only routing in the Hub, and filesystem events on this machine.
// The state file is local to the Runner; only sanitized state/event metadata crosses the wire.
const workspace = new WorkspaceService({ stateFile: join(JDIR, "workspace.json"), bootstrapRoot: CWD });
workspace.start((event) => send({ t: "workspace_event", event }));

function ensureWorkspaceRoot(path: string | undefined): void {
  if (!path || !existsSync(path)) return;
  try { workspace.store.addRoot(path, "Projeto"); } catch { /* a session can still be listed while its folder is unavailable */ }
}

function workspaceError(error: unknown): { error: string; code?: string } {
  const e = error as { message?: unknown; code?: unknown };
  return { error: String(e?.message || error).slice(0, 300), ...(typeof e?.code === "string" ? { code: e.code } : {}) };
}

async function handleWorkspaceMessage(m: any): Promise<void> {
  const reqId = typeof m.reqId === "string" ? m.reqId : "";
  try {
    if (m.t === "workspace_list") { send({ t: "workspace_state", reqId, state: workspace.state() }); return; }
    if (m.t === "workspace_add") { send({ t: "workspace_state", reqId, state: workspace.addRoot(String(m.path || ""), typeof m.label === "string" ? m.label : undefined) }); return; }
    if (m.t === "workspace_remove") { send({ t: "workspace_state", reqId, state: workspace.removeRoot(String(m.rootId || "")) }); return; }
    if (m.t === "workspace_activate") { send({ t: "workspace_state", reqId, state: workspace.activate(String(m.rootId || "")) }); return; }
    if (m.t === "workspace_link_set") { send({ t: "workspace_state", reqId, state: workspace.setQuickLink(String(m.path || ""), typeof m.label === "string" ? m.label : undefined, m.remove === true) }); return; }
    if (m.t === "workspace_listdir") {
      const listing = await workspace.list(String(m.rootId || ""), typeof m.path === "string" ? m.path : undefined);
      send({ t: "workspace_listdir_result", reqId, rootId: listing.rootId, path: listing.path, parent: listing.parent, entries: listing.entries, files: listing.files, drives: listing.drives, error: listing.error });
      return;
    }
    if (m.t === "workspace_op") {
      const result = await workspace.operate({ op: m.op, source: m.source, destination: m.destination, cwd: m.cwd, rootId: m.rootId, destinationRootId: m.destinationRootId, content: m.content, recursive: m.recursive === true });
      send({ t: "workspace_op_result", reqId, result });
      if (result.ok) {
        const rootId = result.destinationRootId || result.rootId;
        if (rootId) workspace.emit({ rootId, kind: result.op === "delete" ? "deleted" : result.op === "move" || result.op === "rename" ? "renamed" : "changed", path: result.destination || result.source, oldPath: result.op === "move" || result.op === "rename" ? result.source : undefined });
      }
      return;
    }
    if (m.t === "git_file_status") { send({ t: "git_file_status_result", reqId, result: await workspace.gitStatus(String(m.path || ""), typeof m.cwd === "string" ? m.cwd : undefined, typeof m.rootId === "string" ? m.rootId : undefined) }); return; }
    if (m.t === "git_file_diff") { send({ t: "git_file_diff_result", reqId, result: await workspace.gitDiff({ path: String(m.path || ""), cwd: typeof m.cwd === "string" ? m.cwd : undefined, rootId: typeof m.rootId === "string" ? m.rootId : undefined, comparison: m.comparison, commit: typeof m.commit === "string" ? m.commit : undefined }) }); return; }
    if (m.t === "git_file_history") { send({ t: "git_file_history_result", reqId, result: await workspace.gitHistory(String(m.path || ""), typeof m.cwd === "string" ? m.cwd : undefined, typeof m.rootId === "string" ? m.rootId : undefined) }); return; }
  } catch (error) {
    const failure = workspaceError(error);
    if (m.t === "workspace_listdir") { send({ t: "workspace_listdir_result", reqId, rootId: String(m.rootId || ""), path: String(m.path || ""), parent: String(m.path || ""), entries: [], error: failure.error }); return; }
    if (m.t === "workspace_op") { send({ t: "workspace_op_result", reqId, result: { ok: false, op: m.op, error: failure.error, code: failure.code } }); return; }
    if (m.t === "git_file_status") { send({ t: "git_file_status_result", reqId, result: { ok: false, path: String(m.path || ""), error: failure.error, code: failure.code } }); return; }
    if (m.t === "git_file_diff") { send({ t: "git_file_diff_result", reqId, result: { ok: false, path: String(m.path || ""), changed: false, comparison: m.comparison, commit: m.commit, error: failure.error, code: failure.code } }); return; }
    if (m.t === "git_file_history") { send({ t: "git_file_history_result", reqId, result: { ok: false, path: String(m.path || ""), commits: [], error: failure.error, code: failure.code } }); return; }
    send({ t: "workspace_state", reqId, state: workspace.state(), error: failure.error });
  }
}

async function doSend(
  sessionId: string,
  text: string,
  agentName?: string,
  cwd?: string,
  opts?: SendOpts,
  attachments: Array<{ name: string; content: string; image?: boolean; binary?: boolean; mime?: string; size?: number }> = [],
  turnId?: string,
  speaker?: string,
  actor?: ContextActor,
  contextPrefix?: string,
  browserForTurn = false,
): Promise<void> {
  if (store.isHidden(sessionId)) { send({ t: "error", message: "sessão interna não aceita envio pelo chat" }); return; }
  if (turnId && !seenTurns.add(turnId)) { console.log(`[runner] turno duplicado ignorado (turnId=${turnId})`); return; }
  // One turn per session (authoritative): a second send while one runs = two agents on one repo.
  if (activeRuns.has(sessionId)) { send({ t: "busy", message: "Já há um processamento nesta sessão — aguarde terminar ou toque em Parar." }); return; }
  const ctrl = new AbortController();
  const effectiveTurnId = turnId || randomUUID();
  // F2 — ponte de browser deste turno (o Hub só marca `browser` em turno do DONO). O token morre no
  // `finally` abaixo, e com ele a liberação do nível 3 desta sessão (expira no fim do turno, §3.1).
  const browserToken = browserForTurn && BROWSER_AGENT_ON && BROWSER_AGENT_URL && browser.available
    ? browserAgent.openTurn(sessionId, { turnId: effectiveTurnId, readOnly: (opts?.permissionMode ?? sessionPermissionMode(sessionId)) === "plan" })
    : undefined;
  if (browserToken) opts = { ...opts, browserTools: { url: BROWSER_AGENT_URL, token: browserToken } };
  runAborts.set(sessionId, ctrl);
  activeRuns.add(sessionId); pushRuns();
  // pause the native tail so our own turn isn't double-broadcast (already streamed below)
  const tail = isNativeId(sessionId) ? tails.get(sessionId) : undefined;
  if (tail) tail.paused = true;
  let streamAgent: string | undefined;
  try {
    let agent: AgentAdapter, useCwd: string;
    if (isNativeId(sessionId)) {
      const info = nativeInfo(sessionId);
      if (!info) throw new Error("sessão nativa não encontrada");
      agent = agents.get(info.agent); streamAgent = agent.name; useCwd = info.cwd || CWD;
      const built = buildTurnAttachments(attachments, text, {
        inlineMax: 48 * 1024,
        persistMax: 128 * 1024,
        saveImage: (name, bytes) => {
          const dir = join(JDIR, "pasted"); mkdirSync(dir, { recursive: true });
          const p = join(dir, `${Date.now()}-${String(name || "img").replace(/[^\w.-]/g, "_")}`);
          writeFileSync(p, bytes); return p;
        },
        saveFile: (name, bytes) => {
          const dir = join(JDIR, "attachments"); mkdirSync(dir, { recursive: true });
          const p = join(dir, `${Date.now()}-${String(name || "file").replace(/[^\w.-]/g, "_")}`);
          writeFileSync(p, bytes); return p;
        },
        previewImage: (name, bytes) => imageDataUrl(name, bytes),
      });
      const bang = await expandBang(built.agentText, useCwd);
      const cmdExp = bang ? null : expandCommand(built.agentText, useCwd, cmdAgentOf(agent.name));
      const manifestAgentText = bang ? bang.expanded : (cmdExp ? cmdExp.expanded : built.agentText);
      const agentInput = contextPrefix ? `${contextPrefix}\n\n${manifestAgentText}` : manifestAgentText;
      const prior = (nativeHistory(sessionId)?.messages || []).filter((message) => message.role === "user" || message.role === "assistant");
      const manifest = buildContextManifest({
        turnId: effectiveTurnId, sessionId, runnerId: RUNNER_ID, agent: agent.name, cwd: useCwd, actor,
        continuity: agent.sessionContinuity?.() || "none",
        nativeSessionId: sessionId.includes(":") ? sessionId.slice(sessionId.indexOf(":") + 1) : undefined,
        history: prior, showText: built.showText, agentText: manifestAgentText, images: built.images, files: built.files,
      });
      try { contextManifests.append(manifest); } catch (error) { console.warn("[runner] manifesto de contexto não persistido:", String(error)); }
      send({ t: "context_manifest", sessionId, manifest });
      send({ t: "message", sessionId, message: { role: "user", text: built.showText, ts: Date.now(), agent: agent.name, images: built.images, files: built.files, contextManifest: manifest } });
      await executeRunnerAgentTurn(sessionId, agent, agentInput, useCwd, { ...opts, turnId: effectiveTurnId }, ctrl);
    } else {
      const existing = store.get(sessionId);
      // The Hub may resolve an automatic IA immediately before the first turn. Rebind only while
      // the session is still empty; Store enforces that a started conversation never changes IA.
      if (existing && agentName && existing.agent !== agentName) store.reconfigure(sessionId, { agent: agentName });
      const s = store.ensure(sessionId, agentName ? { agent: agentName, cwd: cwd || CWD } : undefined);
      // doSend owns the session lock, but the NEW provider turn has not started yet.
      await reconcileFromNative(s, true);
      agent = agents.get(s.agent); streamAgent = agent.name; useCwd = s.cwd || CWD;
      const built = buildTurnAttachments(attachments, text, {
        inlineMax: 48 * 1024,
        persistMax: 128 * 1024,
        saveImage: (name, bytes) => {
          const dir = join(JDIR, "pasted"); mkdirSync(dir, { recursive: true });
          const p = join(dir, `${Date.now()}-${String(name || "img").replace(/[^\w.-]/g, "_")}`);
          writeFileSync(p, bytes); return p;
        },
        saveFile: (name, bytes) => {
          const dir = join(JDIR, "attachments"); mkdirSync(dir, { recursive: true });
          const p = join(dir, `${Date.now()}-${String(name || "file").replace(/[^\w.-]/g, "_")}`);
          writeFileSync(p, bytes); return p;
        },
        previewImage: (name, bytes) => imageDataUrl(name, bytes),
      });
      const bang = await expandBang(built.agentText, useCwd);
      const cmdExp = bang ? null : expandCommand(built.agentText, useCwd, cmdAgentOf(agent.name));
      const manifestAgentText = bang ? bang.expanded : (cmdExp ? cmdExp.expanded : built.agentText);
      const agentInput = contextPrefix ? `${contextPrefix}\n\n${manifestAgentText}` : manifestAgentText;
      const ctx: TurnCtx = {
        ensure: (sid) => store.ensure(sid),
        resolveAgentName: (name) => agents.get(name).name,
        add: (sid, msg) => store.add(sid, msg),
        broadcast: (sid, message) => send({ t: "message", sessionId: sid, message: (message as any).message }),
        pushSessions,
        now: () => Date.now(),
        speak: async () => {},
        buildContextManifest: ({ turnId: manifestTurnId, sid, agentName: manifestAgent, cwd: manifestCwd, showText, agentText, actor: manifestActor, images, files }) => {
          const selected = agents.get(manifestAgent);
          return buildContextManifest({
            turnId: manifestTurnId, sessionId: sid, runnerId: RUNNER_ID, agent: selected.name, cwd: manifestCwd,
            actor: manifestActor, continuity: selected.sessionContinuity?.() || "none", nativeSessionId: selected.nativeSessionId?.(sid),
            history: store.history(sid), showText, agentText, images, files,
          });
        },
        recordContextManifest: (manifest) => {
          try { contextManifests.append(manifest); } catch (error) { console.warn("[runner] manifesto de contexto não persistido:", String(error)); }
          send({ t: "context_manifest", sessionId: manifest.sessionId, manifest });
        },
        runAgentTurn: async (sid, name, agentText, turnCwd, turnOpts) => {
          const selected = agents.get(name);
          return executeRunnerAgentTurn(sid, selected, agentText, turnCwd, { ...turnOpts, fastMode: opts?.fastMode, browserTools: opts?.browserTools }, ctrl);
        },
        afterStored: (sid, storedTurnId) => send({ t: "activity_committed", sessionId: sid, turnId: storedTurnId }),
      };
      await runManagedTurn(ctx, sessionId, {
        showText: built.showText, agentText: agentInput, manifestAgentText, model: opts?.model, effort: opts?.effort, fastMode: opts?.fastMode, turnId: effectiveTurnId,
        actor, speaker, images: built.images, files: built.files,
        onError: (message) => {
          if (!(ctrl.signal.aborted || message === ABORTED)) send({ t: "error", message });
        },
      });
    }
  } catch (e: any) {
    // User-initiated cancel: not an error — tell the UI it stopped and stay quiet otherwise.
    if (!(ctrl.signal.aborted || String(e?.message) === ABORTED)) {
      send({ t: "error", message: String(e?.message ?? e) });
    }
  } finally {
    const managed = !isNativeId(sessionId) ? store.get(sessionId) : undefined;
    if (managed) {
      const nativeId = agents.get(managed.agent).nativeSessionId?.(sessionId);
      if (nativeId) send({ t: "session", sessionId, nativeId });
    }
    if (runAborts.get(sessionId) === ctrl) runAborts.delete(sessionId);
    browserAgent.closeTurn(browserToken);
    activeRuns.delete(sessionId); pushRuns();
    if (tail) { try { tail.offset = statSync(tail.path).size; tail.buf = ""; } catch { /* ignore */ } tail.paused = false; }
  }
}

let reconnectDelay = 1000;
// Turnos em andamento seguem rodando (e CUSTANDO crédito) durante uma queda — por design, pra
// sobreviver a blip transiente e dar replay no reconnect. Mas numa queda SUSTENTADA (Hub fora por
// minutos) o turno abandonado vira crédito à toa: ninguém vai consumir o resultado. Passado este
// limite CONTÍNUO offline, abortamos os turnos ativos — o abort do adaptador dispara killTree
// (taskkill /T) e mata a árvore do agente, encerrando o custo. Limiar generoso de propósito, pra NÃO
// matar um turno legítimo durante um restart normal do Hub (~15s) ou um flap (que reseta o timer no
// reconnect). Configurável via JARVIS_RUNNER_OUTAGE_ABORT_SEC; 0 desliga.
const OUTAGE_ABORT_MS = Math.max(0, Number(process.env.JARVIS_RUNNER_OUTAGE_ABORT_SEC || 180) * 1000);
let outageAbortTimer: ReturnType<typeof setTimeout> | null = null;
function armOutageAbort(): void {
  if (!OUTAGE_ABORT_MS || outageAbortTimer) return;
  if (!runAborts.size && !executionAborts.size) return; // nada rodando → nada a abortar
  outageAbortTimer = setTimeout(() => {
    outageAbortTimer = null;
    const n = runAborts.size + executionAborts.size;
    if (!n) return;
    console.warn(`[runner] Hub offline há ${OUTAGE_ABORT_MS / 1000}s — abortando ${n} turno(s) abandonado(s) para não custar crédito à toa`);
    for (const [, ctrl] of [...runAborts, ...executionAborts]) { try { ctrl.abort(); } catch { /* ignore */ } }
  }, OUTAGE_ABORT_MS);
  outageAbortTimer.unref?.();
}
function clearOutageAbort(): void { if (outageAbortTimer) { clearTimeout(outageAbortTimer); outageAbortTimer = null; } }
function connect(): void {
  const sock = new WebSocket(HUB_URL);
  ws = sock;
  // Inverse heartbeat / half-open detection. The Hub pings every 20s; ANY inbound frame refreshes
  // this clock. A dead TCP half-open (Hub crashed, NAT dropped the mapping) never fires 'close', so
  // the socket would sit "OPEN" for minutes while every turn event is written into the void (send()
  // only buffers to the outbox when readyState !== OPEN). If three ping cycles pass with no traffic,
  // terminate the socket ourselves — that fires 'close', which reconnects and re-arms the outbox.
  let lastInbound = Date.now();
  const hb = setInterval(() => {
    if (sock.readyState !== WebSocket.OPEN) return;
    if (Date.now() - lastInbound > 60000) { console.warn("[runner] Hub sem ping há 60s — encerrando socket meio-aberto"); try { sock.terminate(); } catch { /* ignore */ } }
  }, 20000);
  hb.unref?.();
  sock.on("open", async () => {
    reconnectDelay = 1000;
    clearOutageAbort(); // reconectou → cancela o abort armado; turnos preservados seguem via replay
    const info: RunnerInfo = {
      runnerId: RUNNER_ID, host: hostname(), os: platform(), agents: availableAgentsSnapshot(),
      agentDescriptors: agents.describeSnapshot(), agentUsage: {}, protocolVersion: RUNNER_PROTOCOL_VERSION,
      version: VERSION, build: await repoVersion(RUNNER_ROOT), commit: await repoCommit(RUNNER_ROOT), updateReceipt: updateReceipt(), updateResult: readUpdateResult(), label: process.env.JARVIS_LABEL || undefined,
      // Só os NOMES da allowlist de MCP desta máquina: é o que a tela de Configurações precisa para
      // mostrar o que está ligado aqui. Comando, env e segredo não saem do disco local.
      taskMcpServers: Object.keys(loadTaskMcpConfig().servers),
      taskBridge: TASK_BRIDGE_ON,
      // O caminho é DESTA máquina. A tela mostrava o do Hub para todo mundo — caminho de outro
      // computador, apresentado como "na própria máquina".
      taskMcpConfigFile: taskMcpConfigFile(),
      // Quais USOS cada servidor declara (v2). A tela precisa disso para não oferecer "criar" onde a
      // máquina só sabe listar — e para não esconder que sabe.
      taskMcpUses: Object.fromEntries(Object.keys(loadTaskMcpConfig().servers).map((n) => [n, { list: true, create: !!loadTaskMcpConfig().creates[n] }])),
      taskMcpRemoteEdit: TASK_MCP_REMOTE_EDIT,
      // BRW-IDE-00 F1: há navegador e o kill switch não está ligado (o Chrome só sobe sob demanda).
      browser: browser.available,
      // F2: a IA daqui recebe as ferramentas de browser (e o perfil "IA" aparece no painel do dono).
      browserAgent: BROWSER_AGENT_ON && browser.available,
      sessionSearch: sessionIndexSupported(),
      workspace: true,
    };
    send({ t: "register", token: TOKEN, info });
    void publishAgentCatalog().catch((e) => console.warn("[runner] catálogo de IAs não publicado:", String(e?.message ?? e)));
  });
  sock.on("message", async (data, isBinary) => {
    lastInbound = Date.now();
    // Binário do Hub só existia para o túnel da IDE (BRW-IDE-00 F4, removida em 2026-10-26). Hub antigo
    // ainda pode mandar: descarta antes do JSON.parse.
    if (isBinary) return;
    let m: any; try { m = JSON.parse(data.toString()); } catch { return; }
    if (!m || typeof m !== "object" || typeof m.t !== "string") return; // drop junk / non-object frames
    try {
      if (m.t === "welcome") {
        console.log(`[runner] registered as ${RUNNER_ID} (${hostname()})`);
        // UPD-01 Fase 1: booting AND reaching the Hub proves the running commit works — mark it as the
        // known-good rollback point, so start-runner.ps1 can roll a LATER bad commit back to this one.
        void repoCommit(RUNNER_ROOT).then((c) => { const cur = c.replace("+dirty", ""); if (cur) { writeBootState(confirmBoot(cur, Date.now())); clearUpdateAttemptsIfLanded(cur); } }).catch(() => { /* best-effort */ });
        clearUpdateResult();
        flushOutbox();
        pushExecutionManifest(`welcome:${RUNNER_ID}`);
        pushSessions(); pushRuns(); void publishAgentCatalog().catch((e) => console.warn("[runner] catálogo de IAs não publicado:", String(e?.message ?? e)));
        send({ t: "workspace_state", state: workspace.state() });
        if (BROWSER_AGENT_ON && browser.available) send({ t: "browser_agent_state", grants: browserAgent.grants() });
        return;
      }
      if (m.t === "reject") {
        console.error(`[runner] rejected by hub: ${m.reason}`);
        void maybeSelfUpdate(`rejeitado pelo Hub: ${String(m.reason || "").slice(0, 120)}`, true);
        sock.close();
        return;
      }
      if (m.t === "ping") { send({ t: "pong" }); return; }
      if (m.t === "validate_model" && typeof m.reqId === "string") {
        const reqId = m.reqId;
        const agentName = typeof m.agent === "string" ? m.agent.trim() : "";
        let result: ModelValidationResult;
        try {
          const adapter = agentName && agents.has(agentName) ? agents.get(agentName) : undefined;
          result = adapter?.validateModel
            ? await adapter.validateModel(typeof m.model === "string" && m.model.trim() ? m.model.trim() : undefined)
            : { ok: false, agent: agentName, model: typeof m.model === "string" && m.model.trim() ? m.model.trim() : "auto", source: "unavailable", message: "Esta IA não expõe validação de modelo pelo Runner.", checkedAt: Date.now() };
        } catch (error: any) {
          result = { ok: false, agent: agentName, model: typeof m.model === "string" && m.model.trim() ? m.model.trim() : "auto", source: "unknown", message: String(error?.message || error || "falha ao validar o modelo").slice(0, 500), checkedAt: Date.now() };
        }
        let catalog: Awaited<ReturnType<typeof agents.describe>> | undefined;
        if (result.ok) {
          agentsCache = null; agentsCacheReady = false;
          await agents.refresh(agentName);
          await publishAgentCatalog();
          catalog = await agents.describe();
        }
        send({ t: "model_validated", reqId, ...result, ...(catalog ? { agents: catalog } : {}) });
        return;
      }
      // Manual permission mode: the user answered a tool approval this machine is blocked on. The Hub
      // already checked session access before forwarding; an unknown id means it was settled already.
      // TSK-12 — ler / gravar / testar a allowlist DESTA máquina. Validar e gravar acontece AQUI: o
      // arquivo é daqui, o binário é daqui, e a credencial que ele usa é daqui.
      if (m.t === "task_mcp_config" && typeof m.reqId === "string") {
        const cfg = loadTaskMcpConfig();
        send({ t: "task_mcp_config", reqId: m.reqId, configFile: taskMcpConfigFile(), schemaVersion: TASK_MCP_SCHEMA_VERSION, servers: describeTaskMcpServers(cfg), error: cfg.error });
        return;
      }
      if (m.t === "task_mcp_config_set" && typeof m.reqId === "string" && typeof m.name === "string") {
        const reqId = m.reqId, nome = m.name;
        if (!TASK_MCP_REMOTE_EDIT) { send({ t: "task_mcp_config_set", reqId, ok: false, error: "edição remota desligada nesta máquina (JARVIS_TASK_MCP_REMOTE_EDIT=0)" }); return; }
        try {
          const atual = loadTaskMcpConfig();
          const servers = { ...atual.servers };
          if (m.remove === true) {
            if (!servers[nome]) { send({ t: "task_mcp_config_set", reqId, ok: false, error: `esta máquina não tem servidor chamado "${nome}"` }); return; }
            delete servers[nome];
          } else {
            const v = validateTaskMcpServerInput(nome, m.server);
            if (!v.ok) { send({ t: "task_mcp_config_set", reqId, ok: false, error: v.error }); return; }
            servers[v.name] = v.server;
          }
          writeTaskMcpConfig(servers);
          console.log(`[runner] task-mcp: ${m.remove === true ? "removido" : "salvo"} ${nome}`);
          send({ t: "task_mcp_config_set", reqId, ok: true });
        } catch (e: any) { send({ t: "task_mcp_config_set", reqId, ok: false, error: String(e?.message ?? e) }); }
        return;
      }
      if (m.t === "task_mcp_test" && typeof m.reqId === "string" && typeof m.name === "string") {
        const reqId = m.reqId;
        void (async () => {
          try {
            // `refresh` de propósito: testar tem de perguntar ao servidor AGORA, não repetir o que o
            // cache guardou há 60s — senão "testado" prova o passado.
            const listing = await listTasksFromMcp({ wanted: m.name, refresh: true });
            if ("error" in listing) { send({ t: "task_mcp_test", reqId, ok: false, error: listing.error }); return; }
            send({ t: "task_mcp_test", reqId, ok: true, count: listing.files.length, sample: listing.files.slice(0, 3).map((f) => f.title) });
          } catch (e: any) { send({ t: "task_mcp_test", reqId, ok: false, error: String(e?.message ?? e) }); }
        })();
        return;
      }
      // TSK-13 — criar tarefa NA FONTE DESTA MÁQUINA. Escrever é da máquina, como ler: o Hub manda a
      // intenção já aprovada pelo dono, e a contenção de caminho acontece aqui, ao lado do disco.
      if (m.t === "task_local_write" && typeof m.reqId === "string" && typeof m.sessionId === "string") {
        const reqId = m.reqId;
        try {
          const { root } = resolveFeaturesRoot(sessCwd(m.sessionId), typeof m.featuresDir === "string" ? m.featuresDir : undefined);
          const nome = featureFileName(String(m.title || ""));
          const destino = join(root, nome);
          // Criar não é editar: sobrescrever silenciosamente a tarefa de outra pessoa seria perda.
          if (existsSync(destino)) { send({ t: "task_local_write", reqId, ok: false, error: `já existe um arquivo ${nome} nessa pasta` }); return; }
          mkdirSync(root, { recursive: true });
          writeFileSync(destino, featureFileContent(String(m.title || ""), typeof m.description === "string" ? m.description : undefined), "utf8");
          const rel = relative(sessCwd(m.sessionId), destino).split(sep).join("/");
          console.log(`[runner] tarefa criada: ${rel}`);
          send({ t: "task_local_write", reqId, ok: true, key: rel });
        } catch (e: any) { send({ t: "task_local_write", reqId, ok: false, error: String(e?.message ?? e).slice(0, 400) }); }
        return;
      }
      if (m.t === "task_mcp_create" && typeof m.reqId === "string") {
        const reqId = m.reqId;
        void (async () => {
          try {
            const criado = await createTaskViaMcp({ wanted: typeof m.server === "string" ? m.server : undefined, title: String(m.title || ""), description: typeof m.description === "string" ? m.description : undefined });
            if ("error" in criado) { send({ t: "task_mcp_create", reqId, ok: false, error: criado.error }); return; }
            send({ t: "task_mcp_create", reqId, ok: true, key: criado.key, url: criado.url });
          } catch (e: any) { send({ t: "task_mcp_create", reqId, ok: false, error: String(e?.message ?? e).slice(0, 400) }); }
        })();
        return;
      }
      if (m.t === "task_bridge_result" && typeof m.reqId === "string") {
        const { t: _t, reqId, ...payload } = m as Record<string, unknown> & { t: string; reqId: string };
        pendingTaskCalls.get(reqId)?.settle(payload);
        return;
      }
      // O `git remote` do projeto está no disco DESTA máquina. O Hub pergunta porque calcular lá
      // devolveria o remote de outro repositório — e é esse valor que barra criar tarefa na conta
      // errada. Sem resposta, o Hub trata como "não posso afirmar" e não auto-aprova.
      if (m.t === "git_remote" && typeof m.reqId === "string" && typeof m.cwd === "string") {
        const reqId = m.reqId, dir = m.cwd;
        execFile("git", ["-C", dir, "remote", "get-url", "origin"], { timeout: 3_000, windowsHide: true }, (err, stdout) => {
          send({ t: "git_remote", reqId, cwd: dir, url: err ? undefined : String(stdout || "").trim().slice(0, 300) || undefined });
        });
        return;
      }
      if (m.t === "permission_decision" && typeof m.id === "string") {
        const pending = pendingPermissions.get(m.id);
        if (pending) pending.settle(m.behavior === "allow"
          ? { behavior: "allow", updatedInput: m.updatedInput }
          : { behavior: "deny", message: "Negado pelo usuário" });
        return;
      }
      if (m.t.startsWith("workspace_") || m.t.startsWith("git_file_")) { void handleWorkspaceMessage(m); return; }
      if (m.t.startsWith("browser_")) { void handleBrowserOp(m); return; }
      if (m.t.startsWith("ide_")) return; // VS Code da máquina (F4) removido em 2026-10-26; Hub antigo ainda pode pedir
      if (m.t === "terminal_open") {
        if (updateInProgress) { send({ t: "terminal_error", reqId: m.reqId, message: "máquina drenando para atualização — tente novamente após ela reconectar" }); return; }
        try {
          const terminal = terminals.open({ cwd: m.cwd, shell: m.shell, title: m.title, cols: m.cols, rows: m.rows });
          send({ t: "terminal_opened", reqId: m.reqId, terminal });
        } catch (error: any) {
          // O Hub troca esta mensagem por "erro no terminal remoto" (texto de runner não é confiável);
          // sem este log o motivo real não ficaria em lugar nenhum.
          console.error(`[runner] terminal não abriu: ${String(error?.message ?? error)}`);
          send({ t: "terminal_error", reqId: m.reqId, message: String(error?.message ?? error) });
        }
        return;
      }
      if (m.t === "terminal_list") { send({ t: "terminal_list", reqId: m.reqId, terminals: terminals.list() }); return; }
      if (m.t === "terminal_input" && typeof m.terminalId === "string" && typeof m.data === "string") {
        if (!terminals.input(m.terminalId, m.data)) send({ t: "terminal_error", terminalId: m.terminalId, message: "terminal não encontrado" });
        return;
      }
      if (m.t === "terminal_resize" && typeof m.terminalId === "string") {
        if (!terminals.resize(m.terminalId, m.cols, m.rows)) send({ t: "terminal_error", terminalId: m.terminalId, message: "terminal não encontrado" });
        return;
      }
      if (m.t === "terminal_close" && typeof m.terminalId === "string") {
        if (!terminals.close(m.terminalId)) send({ t: "terminal_error", terminalId: m.terminalId, message: "terminal não encontrado" });
        return;
      }
      if (updateInProgress && ["send", "execution_delegate", "council_start", "framework_publish", "new", "configure"].includes(m.t)) {
        send({ t: "error", reqId: m.reqId, message: "máquina drenando para atualização — tente novamente após ela reconectar" }); return;
      }
      if (m.t === "execution_manifest_request" && typeof m.reqId === "string") {
        pushExecutionManifest(m.reqId); return;
      }
      if (m.t === "execution_read" && typeof m.reqId === "string" && typeof m.rootExecutionId === "string") {
        const afterSeq = Number.isSafeInteger(m.afterSeq) && m.afterSeq >= 0 ? m.afterSeq : 0;
        const limit = Number.isSafeInteger(m.limit) && m.limit > 0 ? Math.min(m.limit, 1000) : undefined;
        pushExecutionEvents(m.reqId, m.rootExecutionId, afterSeq, limit); return;
      }
      if (m.t === "execution_control" && typeof m.requestId === "string" && typeof m.executionId === "string"
        && ["cancel", "cancel_subtree", "steer", "retry"].includes(m.action)) {
        handleExecutionControl(m as ExecutionControlCommand); return;
      }
      if (m.t === "execution_delegate" && typeof m.requestId === "string" && m.plan && typeof m.plan === "object") {
        if (!EXECUTIONS_ENABLED) { rememberDelegateResult({ t: "execution_delegate_result", requestId: m.requestId, ok: false, error: "acompanhamento de trabalhos está desabilitado neste Runner" }); return; }
        handleExecutionDelegate(m as ExecutionDelegateCommand); return;
      }
      if (m.t === "council_start" && typeof m.requestId === "string" && typeof m.sessionId === "string" && m.plan && typeof m.plan === "object") {
        if (!EXECUTIONS_ENABLED) { send({ t: "error", reqId: m.requestId, message: "acompanhamento de trabalhos está desabilitado neste Runner" }); return; }
        handleCouncilStart(m as any); return;
      }
      if (m.t === "tournament_start" && typeof m.requestId === "string" && typeof m.sessionId === "string" && m.plan && typeof m.plan === "object") {
        if (!EXECUTIONS_ENABLED) { send({ t: "error", reqId: m.requestId, message: "acompanhamento de trabalhos está desabilitado neste Runner" }); return; }
        handleTournamentStart(m as any); return;
      }
      if (m.t === "debate_start" && typeof m.requestId === "string" && typeof m.sessionId === "string" && typeof m.topic === "string") {
        void handleDebateStart(m as any); return;
      }
      if (m.t === "debate_interject" && typeof m.reqId === "string" && typeof m.sessionId === "string" && typeof m.text === "string") {
        handleDebateInterject(m as any); return;
      }
      if (m.t === "framework_publish" && typeof m.requestId === "string" && typeof m.hash === "string" && Array.isArray(m.files)) {
        // Materialize the published Framework Jarvis onto this machine (idempotent by hash). The core
        // routine guards against path traversal, so a bad frame throws instead of writing outside root.
        try {
          const result = materializeFramework({ version: Number(m.version) || 0, hash: m.hash, files: m.files }, {});
          frameworkProvenance.append({ at: Date.now(), runnerId: RUNNER_ID, version: result.version, hash: result.hash, written: result.written, removed: result.removed, skipped: result.skipped });
          send({ t: "framework_published", requestId: m.requestId, ok: true, version: result.version, hash: result.hash, written: result.written, removed: result.removed, skipped: result.skipped });
        } catch (e: any) {
          send({ t: "framework_published", requestId: m.requestId, ok: false, error: "framework: " + String(e?.message ?? e) });
        }
        return;
      }
      if (m.t === "list") { pushSessions(); return; }
      // A pasta de features é do DISCO DESTA MÁQUINA. O Hub manda a pasta configurada; a contenção
      // e o cache são os mesmos do core, para os dois lados não divergirem.
      if (m.t === "task_local_list" && typeof m.reqId === "string" && typeof m.sessionId === "string") {
        const reqId = m.reqId, sessionId = m.sessionId;
        try {
          const { rel, root } = resolveFeaturesRoot(sessCwd(sessionId), typeof m.featuresDir === "string" ? m.featuresDir : undefined);
          const listing = localTaskCache.list(
            `runner ${root}`,
            root,
            (content, relPath) => { const parsed = parseFeatureTask(content, relPath); return { key: parsed.task.key, title: parsed.title, description: parsed.description }; },
            localTaskFs,
            { refresh: m.refresh === true, relPrefix: rel },
          );
          send({ t: "task_local_list", reqId, sessionId, dir: rel, files: listing.files, cached: listing.cached, scannedAt: listing.scannedAt });
        } catch (error) {
          send({ t: "task_local_list", reqId, sessionId, dir: "", files: [], cached: false, scannedAt: Date.now(), error: String((error as Error)?.message || error) });
        }
        return;
      }
      // E — fonte MCP: o servidor roda AQUI, porque é aqui que existem binário, credencial e rede
      // dele. O Hub manda só o NOME; a receita vem da allowlist do disco desta máquina, e o segredo
      // é resolvido neste processo — nunca sobe para o Hub nem para o cliente.
      if (m.t === "task_mcp_list" && typeof m.reqId === "string" && typeof m.sessionId === "string") {
        const reqId = m.reqId, sessionId = m.sessionId;
        const wanted = typeof m.server === "string" ? m.server : undefined;
        const refuse = (error: string): void => send({ t: "task_mcp_list", reqId, sessionId, server: wanted || "", files: [], scannedAt: Date.now(), error });
        try {
          const listing = await listTasksFromMcp({ wanted, refresh: m.refresh === true });
          if ("error" in listing) { refuse(listing.error); return; }
          send({ t: "task_mcp_list", reqId, sessionId, server: listing.label, files: listing.files, scannedAt: listing.scannedAt });
        } catch (error: any) {
          refuse(String(error?.message ?? error).slice(0, 400));
        }
        return;
      }
      if (m.t === "new") {
        const cwd = (typeof m.cwd === "string" && m.cwd && existsSync(m.cwd)) ? m.cwd : CWD;
        ensureWorkspaceRoot(cwd);
        // Seed like the Hub: existing project inherits from its last started session; a new project
        // falls back to this machine's configured defaults. Explicit agent picked in the dialog wins.
        const seed = { ...resolveSessionDefaults(sessionDefaultsDoc, cwd) };
        const inherited = store.inheritForCwd(cwd);
        if (inherited) for (const k of ["agent", "model", "effort", "permissionMode"] as const) { const v = inherited[k]; if (v) (seed as Record<string, unknown>)[k] = v; }
        const explicitAgent = agents.names().includes(m.agent) ? m.agent : undefined;
        const agentName = explicitAgent || (seed.agent && agents.names().includes(seed.agent) ? seed.agent : agents.default);
        const permissionMode = normalizePermissionMode(typeof m.permissionMode === "string" ? m.permissionMode : undefined) ?? seed.permissionMode;
        const id = randomUUID();
        // Fan-out (protocolo 16): titulo, sessao-mae e a mensagem semeada vem do Hub. A subsessao
        // nasce AQUI, no disco da maquina do projeto — criar no Hub poria a conversa da tarefa numa
        // maquina que nao e a dela, que e justamente o engano que a listagem por projeto tirou.
        const titulo = typeof m.title === "string" && m.title.trim() ? m.title.trim().slice(0, 60) : undefined;
        const mae = typeof m.parentSessionId === "string" && m.parentSessionId ? m.parentSessionId : undefined;
        const s = store.ensure(id, { agent: agentName, cwd, permissionMode, ...(titulo ? { title: titulo } : {}), ...(mae ? { parentSessionId: mae } : {}) });
        if (typeof m.seed === "string" && m.seed.trim()) store.add(id, { role: "assistant", text: m.seed, ts: Date.now(), agent: "jarvis" });
        send({ t: "history", reqId: m.reqId, sessionId: id, title: s.title, agent: s.agent, cwd: s.cwd, writable: true, total: 0, messages: [], model: seed.model, effort: seed.effort, permissionMode: s.permissionMode });
        pushSessions();
        return;
      }
      // O recado da mae do fan-out ("abri N conversas"). NAO e turno: nada vai para a IA, so entra
      // no historico — sem isso, N conversas apareceriam na lista e a que as pediu nao teria linha
      // nenhuma sobre elas.
      if (m.t === "session_note" && typeof m.sessionId === "string" && typeof m.text === "string") {
        if (store.get(m.sessionId) && m.text.trim()) { store.add(m.sessionId, { role: "assistant", text: m.text, ts: Date.now(), agent: "jarvis" }); pushSessions(); }
        return;
      }
      if (m.t === "file_download_read") {
        try {
          const path = m.explorer === true && !m.rootId ? m.path
            : workspace.store.resolvePath(m.path, m.cwd, m.rootId, false).path;
          const chunk = await readDownloadChunk({ ...m, path });
          send({ t: "file_download_chunk", reqId: m.reqId, chunk });
        } catch (error) {
          send({ t: "file_download_chunk", reqId: m.reqId, error: workspaceError(error).error });
        }
        return;
      }
      if (m.t === "readfile" && typeof m.path === "string") {
        try {
          // The project Explorer can open arbitrary files in read-only mode. Workspace roots
          // remain mandatory for all project mutations and for the regular editor path.
          const content = m.explorer === true
            ? readProjectFile(m.path, typeof m.cwd === "string" ? m.cwd : undefined)
            : workspace.read(m.path, typeof m.cwd === "string" ? m.cwd : undefined, typeof m.rootId === "string" ? m.rootId : undefined);
          send({ t: "filecontent", reqId: m.reqId, rootId: m.rootId, ...content });
        }
        catch (error) { send({ t: "filecontent", reqId: m.reqId, rootId: m.rootId, path: m.path, name: basename(String(m.path)), error: workspaceError(error).error }); }
        return;
      }
      // BRW-IDE-00 F3 — editor leve. A autorização (só o dono) é do Hub; aqui ficam as guardas do disco.
      if (m.t === "writefile" && typeof m.reqId === "string" && typeof m.path === "string" && typeof m.content === "string") {
        const reqId = m.reqId, path = m.path;
        // Gravar no meio de um update (git pull) sujaria o checkout e abortaria a atualização.
        if (updateInProgress) { send({ t: "filesaved", reqId, path, rootId: m.rootId, ok: false, error: "máquina drenando para atualização — tente novamente após ela reconectar" }); return; }
        void workspace.write(path, typeof m.cwd === "string" ? m.cwd : undefined, m.content, {
          expectedMtimeMs: typeof m.expectedMtimeMs === "number" ? m.expectedMtimeMs : undefined,
          expectedSize: typeof m.expectedSize === "number" ? m.expectedSize : undefined,
          force: m.force === true, create: m.create === true,
        }, typeof m.rootId === "string" ? m.rootId : undefined).then((r) => {
          send({ t: "filesaved", reqId, rootId: m.rootId, ...r });
          if (r.ok) { try { const root = workspace.store.rootForPath(r.path || path, typeof m.cwd === "string" ? m.cwd : undefined); workspace.emit({ rootId: root.root.id, kind: "changed", path: r.path || path }); } catch { /* result already delivered */ } }
        }, (e) => send({ t: "filesaved", reqId, path, rootId: m.rootId, ok: false, error: String(e?.message ?? e).slice(0, 200) }));
        return;
      }
      if (m.t === "searchfiles" && typeof m.reqId === "string" && typeof m.cwd === "string" && typeof m.query === "string") {
        const reqId = m.reqId, cwd = m.cwd, query = m.query;
        void workspace.search(cwd, query, { regex: m.regex === true, caseSensitive: m.caseSensitive === true, max: typeof m.max === "number" ? m.max : undefined }, typeof m.rootId === "string" ? m.rootId : undefined)
          .then((r) => send({ t: "searchresults", reqId, cwd, rootId: m.rootId, query, ...r }), (e) => send({ t: "searchresults", reqId, cwd, rootId: m.rootId, query, results: [], truncated: false, error: String(e?.message ?? e).slice(0, 200) }));
        return;
      }
      if (m.t === "readdiff" && typeof m.path === "string" && typeof m.sessionId === "string") {
        if (store.isHidden(m.sessionId)) { send({ t: "error", reqId: m.reqId, message: "sessão interna não expõe diff pelo chat" }); return; }
        const diffId = isNativeId(m.sessionId) ? m.sessionId : (() => { const s = store.get(m.sessionId); const nid = s && agents.get(s.agent).nativeSessionId?.(s.id); return s && nid ? (nativeIdForAgent(s.agent, nid) || "") : ""; })();
        const managed = !diffId ? store.history(m.sessionId) : [];
        send({ t: "filediff", reqId: m.reqId, ...(diffId ? sessionFileDiff(diffId, m.path) : fileDiffFromMessages(managed, m.path)) });
        return;
      }
      if (m.t === "delete" && (typeof m.sessionId === "string" || Array.isArray(m.sessionIds))) {
        const ids: string[] = Array.isArray(m.sessionIds) ? m.sessionIds.filter((x: any) => typeof x === "string") : [m.sessionId];
        const deletedIds: string[] = [];
        for (const sid of ids) {
          if (activeRuns.has(sid)) continue;
          if (isNativeId(sid)) { stopTail(sid); if (deleteNative(sid)) { executionStore.deleteSession(sid); deletedIds.push(sid); } }
          else {
            if (store.isHidden(sid)) continue;
            const s = store.get(sid);
            if (s) {
              const ag = agents.get(s.agent);
              if (m.alsoNative && ag.nativeSessionId) { const nid = ag.nativeSessionId(sid); const key = nid && nativeIdForAgent(s.agent, nid); if (key) deleteNative(key); }
              ag.forgetSession?.(sid);
            }
            if (store.delete(sid)) { executionStore.deleteSession(sid); deletedIds.push(sid); }
          }
        }
        send({ t: "deleted", reqId: m.reqId, sessionId: m.sessionId, ids: deletedIds, ok: deletedIds.length === ids.length, okCount: deletedIds.length });
        pushSessions();
        return;
      }
      if (m.t === "open" && typeof m.sessionId === "string") { await doHistory(m.reqId, m.sessionId); return; }
      if (m.t === "listdir") {
        // Mesma regra do Hub (core/dir-listing): caminho digitado é normalizado aqui, na máquina dona da
        // home, e o erro volta dentro do `dirs` para o seletor mostrar.
        send({ t: "dirs", reqId: m.reqId, ...(await listDirectoryAsync(m.path, { files: !!m.files })), requested: typeof m.path === "string" ? m.path : "" });
        return;
      }
      if (m.t === "configure" && typeof m.sessionId === "string") {
        if (store.isHidden(m.sessionId)) { send({ t: "error", reqId: m.reqId, message: "sessão interna não pode ser configurada pelo chat" }); return; }
        const s = store.get(m.sessionId);
        if (!s) { send({ t: "error", reqId: m.reqId, message: "sessão não encontrada" }); return; }
        const agentName = agents.names().includes(m.agent) ? m.agent : undefined;
        const cwd = (typeof m.cwd === "string" && m.cwd && existsSync(m.cwd)) ? m.cwd : undefined;
        ensureWorkspaceRoot(cwd);
        if (!store.reconfigure(s.id, { agent: agentName, cwd })) { send({ t: "error", reqId: m.reqId, message: "sessão já iniciada — agente e pasta travados" }); return; }
        const ns = store.get(s.id)!;
        const all = store.history(ns.id);
        send({ t: "history", reqId: m.reqId, sessionId: ns.id, title: ns.title, agent: ns.agent, cwd: ns.cwd, writable: true, total: all.length, permissionMode: sessionPermissionMode(ns.id), messages: all.map((x: any) => ({ role: x.role, text: x.text, ts: x.ts })) });
        pushSessions();
        return;
      }
      if (m.t === "send" && typeof m.sessionId === "string") {
        if (m.contextPrefix !== undefined && (typeof m.contextPrefix !== "string" || m.contextPrefix.length > 32_768)) {
          send({ t: "error", message: "contexto pessoal inválido ou acima do limite" });
          return;
        }
        { const pm = normalizePermissionMode(typeof m.opts?.permissionMode === "string" ? m.opts.permissionMode : undefined); if (pm) setSessionPermissionMode(m.sessionId, pm); }
        await doSend(
          m.sessionId, String(m.text ?? ""), m.agent, m.cwd,
          { model: m.model ?? m.opts?.model, effort: m.effort ?? m.opts?.effort, fastMode: (m.fastMode ?? m.opts?.fastMode) === true, permissionMode: normalizePermissionMode(typeof m.opts?.permissionMode === "string" ? m.opts.permissionMode : undefined) },
          Array.isArray(m.attachments) ? m.attachments : [],
          typeof m.turnId === "string" ? m.turnId : undefined,
          typeof m.speaker === "string" ? m.speaker : undefined,
          m.actor,
          m.contextPrefix,
          m.browser === true,
        );
        return;
      }
      if (m.t === "caps") { await publishAgentCatalog(); return; }
      if (m.t === "session_search" && typeof m.reqId === "string") {
        const reqId = m.reqId;
        const raw = m.filters && typeof m.filters === "object" ? m.filters : {};
        const filters: SessionIndexFilters = {
          agent: typeof raw.agent === "string" ? raw.agent.slice(0, 40) : undefined,
          since: Number(raw.since) > 0 ? Number(raw.since) : undefined,
          cwd: typeof raw.cwd === "string" ? raw.cwd.slice(0, 1000) : undefined,
        };
        const r = await sessionIndex.search(String(m.query || "").slice(0, 500), filters, Math.max(1, Math.min(100, Number(m.limit) || 60)));
        // Sem índice pronto aqui: o Hub cai na busca antiga para esta máquina.
        if (!r) { send({ t: "session_search_result", reqId, hits: null, unavailable: true }); return; }
        const own = store.list();
        const byId = new Map(own.map((s: any) => [s.id, s] as const));
        const exclude = new Set<string>(own.flatMap((s: any) => nativeSessionKeysForManaged(s)));
        const hits = toSessionSearchHits(r.hits, {
          managed: (k) => { const s: any = byId.get(k); if (!s) return null; const nk = nativeSessionKeysForManaged(s)[0]; return { key: s.id, agent: s.agent, cwd: s.cwd, title: (nk && nativeTitleCached(nk)) || s.title, updatedAt: s.updatedAt }; },
          excludeNative: exclude,
          nativeTitle: (k) => nativeTitleCached(k),
        });
        send({ t: "session_search_result", reqId, hits, tooShort: !!r.tooShort });
        return;
      }
      if (m.t === "usage" && typeof m.reqId === "string") {
        const name = typeof m.agent === "string" && agents.names().includes(m.agent) ? m.agent : DEFAULT_AGENT;
        const adapter = agents.get(name);
        if (!adapter.usage) { send({ t: "usage_info", reqId: m.reqId, agent: name, plan: null, planStatus: "unsupported" }); return; }
        try {
          const plan = await adapter.usage();
          send({ t: "usage_info", reqId: m.reqId, agent: name, plan, planStatus: plan ? "available" : "not_reported" });
        } catch (e: any) {
          send({ t: "usage_info", reqId: m.reqId, agent: name, plan: null, planStatus: "error", planError: String(e?.message ?? e).slice(0, 240) });
        }
        return;
      }
      if (m.t === "commands") { const cwd = sessCwd(m.sessionId); send({ t: "command_list", reqId: m.reqId, cwd, commands: listCommandsPublic(cwd) }); return; }
      if (m.t === "mention") { if (typeof m.sessionId === "string" && store.isHidden(m.sessionId)) { send({ t: "error", reqId: m.reqId, message: "sessão interna não expõe arquivos pelo chat" }); return; } send({ t: "mention_list", reqId: m.reqId, files: listMentionFiles(sessCwd(m.sessionId), typeof m.q === "string" ? m.q : "") }); return; }
      if (m.t === "preview_query" && typeof m.sessionId === "string") {
        const cwd = sessCwd(m.sessionId);
        try {
          const candidates = await detectPreviewCandidates(cwd, { platform: platform(), exec: previewExec, now: () => Date.now() });
          send({ t: "preview_list", reqId: m.reqId, sessionId: m.sessionId, candidates });
        } catch { send({ t: "preview_list", reqId: m.reqId, sessionId: m.sessionId, candidates: [] }); }
        return;
      }
      if (m.t === "memory_preview" && typeof m.text === "string") {
        if (typeof m.sessionId === "string" && store.isHidden(m.sessionId)) { send({ t: "error", reqId: m.reqId, message: "sessão interna não aceita memória pelo chat" }); return; }
        try {
          cleanExpiredMemoryPreviews();
          const cwd = sessCwd(m.sessionId), agent = cmdAgentOf(sessAgent(m.sessionId));
          const preview = previewMemoryAppend(m.text, cwd, agent);
          const token = randomUUID(), expiresAt = Date.now() + MEMORY_PREVIEW_TTL_MS;
          pendingMemoryPreviews.set(token, { preview, sessionId: m.sessionId, actor: m.actor, agent: agent || undefined, cwd, expiresAt });
          send({ t: "memory_preview", reqId: m.reqId, sessionId: m.sessionId, token, target: preview.file, note: preview.note, appendText: preview.appendText, beforeHash: preview.beforeHash, exists: preview.exists, expiresAt });
        } catch (e: any) { send({ t: "error", reqId: m.reqId, message: "memória: " + String(e?.message ?? e) }); }
        return;
      }
      if (m.t === "memory_apply" && typeof m.token === "string") {
        cleanExpiredMemoryPreviews();
        const pending = pendingMemoryPreviews.get(m.token);
        pendingMemoryPreviews.delete(m.token);
        if (!pending) { send({ t: "memory_applied", reqId: m.reqId, token: m.token, ok: false, error: "prévia inexistente, expirada ou já aplicada" }); return; }
        try {
          const result = applyMemoryAppend(pending.preview);
          memoryProvenance.append({
            at: Date.now(), sessionId: pending.sessionId, runnerId: RUNNER_ID,
            userId: pending.actor?.userId, deviceId: pending.actor?.deviceId, agent: pending.agent, cwd: pending.cwd,
            target: result.file, beforeHash: result.beforeHash, afterHash: result.afterHash,
            noteHash: createHash("sha256").update(result.note).digest("hex"),
          });
          send({ t: "memory_applied", reqId: m.reqId, token: m.token, sessionId: pending.sessionId, ok: true, target: result.file, beforeHash: result.beforeHash, afterHash: result.afterHash });
          if (pending.sessionId) send({ t: "message", sessionId: pending.sessionId, message: { role: "assistant", text: "Anotado em " + result.file, ts: Date.now() } });
        } catch (e: any) { send({ t: "memory_applied", reqId: m.reqId, token: m.token, sessionId: pending.sessionId, ok: false, error: "memória: " + String(e?.message ?? e) }); }
        return;
      }
      if (m.t === "memory_cancel" && typeof m.token === "string") {
        pendingMemoryPreviews.delete(m.token);
        return;
      }
      if (m.t === "memory_append") {
        send({ t: "error", message: "escrita de memória exige prévia e confirmação pelo fluxo preview/apply" });
        return;
      }
      if (m.t === "dropLast" && typeof m.sessionId === "string") {
        if (store.isHidden(m.sessionId)) { send({ t: "error", message: "sessão interna não pode ser alterada pelo chat" }); return; }
        if (!isNativeId(m.sessionId)) {
          // "Desfazer o envio" só enquanto a IA não fez nada — ver o mesmo guard no Hub. Com trabalho
          // feito, o parcial do assistente já é a última mensagem (e dropLastUser vira no-op); este
          // guard cobre a corrida em que o dropLast chega antes de o parcial ser gravado.
          if (!turnsWithWork.has(m.sessionId)) {
            store.dropLastUser(m.sessionId);
            pushSessions();
          }
        }
        return;
      }
      if (m.t === "archive" && (typeof m.sessionId === "string" || Array.isArray(m.sessionIds))) {
        const ids: string[] = Array.isArray(m.sessionIds) ? m.sessionIds.filter((x: unknown): x is string => typeof x === "string") : (typeof m.sessionId === "string" ? [m.sessionId] : []);
        const archived = m.archived !== false;
        for (const sid of ids) { if (isNativeId(sid) || store.isHidden(sid)) continue; store.setArchived(sid, archived); }
        pushSessions();
        return;
      }
      if (m.t === "update") {
        if (updateInProgress) { send({ t: "update_done", requestId: m.requestId, ok: false, log: "outra atualização já está em andamento" }); return; }
        updateInProgress = true;
        console.log("[runner] update solicitado pelo Hub...", m.force ? "(forçado)" : "");
        const drainStarted = Date.now();
        while ((activeRuns.size || managedRuns.size) && Date.now() - drainStarted < 120_000) await new Promise((resolve) => setTimeout(resolve, 1000));
        if (activeRuns.size || managedRuns.size) {
          const log = `não foi possível drenar ${activeRuns.size + managedRuns.size} trabalho(s) em 120s; nenhum arquivo foi alterado`;
          send({ t: "update_done", requestId: m.requestId, ok: false, log }); updateInProgress = false; return;
        }
        const handoff = await handoffWindowsRunnerUpdate(m);
        if (handoff.handed) return;
        // Cinto de segurança: no Windows, se o handoff (que mata este processo primeiro) não pôde
        // ser entregue, NÃO cair para `updateApply` in-process — é exatamente o `npm ci` correndo
        // com o próprio esbuild.exe travado que corrompeu o node_modules no incidente anterior.
        // O motivo vai inteiro para o Hub: recusa de preflight aqui significa máquina INTACTA, e o
        // dono precisa ler o motivo (ex.: árvore suja) em vez de ver a máquina "atualizando" sempre.
        if (process.platform === "win32") {
          send({ t: "update_done", requestId: m.requestId, ok: false, retryable: handoff.retryable, log: handoff.reason });
          updateInProgress = false;
          return;
        }
        let r: UpdateResult;
        try { r = await updateApply(RUNNER_ROOT, { force: !!m.force, targetCommit: typeof m.targetCommit === "string" ? m.targetCommit : undefined }); }
        catch (error: any) { const log = "falha inesperada ao preparar atualização: " + String(error?.message ?? error); send({ t: "update_done", requestId: m.requestId, ok: false, log }); updateInProgress = false; return; }
        console.log("[runner] update:", r.ok ? "ok" : "falhou", "-", r.log.replace(/\n/g, " ").slice(0, 160));
        if (r.ok && typeof m.requestId === "string") {
          try { writeJsonAtomic(UPDATE_RECEIPT_FILE, { requestId: m.requestId, targetCommit: String(m.targetCommit || r.current || ""), current: String(r.current || await repoCommit(RUNNER_ROOT)).replace("+dirty", ""), preparedAt: Date.now() }, { pretty: true }); }
          catch (error) { r = { ok: false, log: r.log + "\nERRO ao persistir comprovante da atualização: " + String((error as any)?.message ?? error), behind: r.behind }; }
        }
        // Report back: this used to land only in THIS machine's console, so the Hub said
        // "atualizando N máquinas" and an abort here was invisible — you'd find out days later.
        send({ t: "update_done", requestId: m.requestId, ok: r.ok, dirty: !!r.dirty, behind: r.behind ?? 0, log: r.log.slice(0, 600), current: r.current, restartRequired: r.restartRequired, rolledBack: r.rolledBack, retryable: r.retryable });
        if (r.ok && r.restartRequired !== false) void drainAndExit();
        else updateInProgress = false;
        return;
      }
      if ((m.t === "cancel" || m.t === "stop") && typeof m.sessionId === "string") {
        const ctrl = runAborts.get(m.sessionId);
        const active = activeRuns.has(m.sessionId);
        let executionCancels = 0;
        for (const snapshot of executionStore.rootsForSession(m.sessionId)) {
          const root = snapshot.nodes.find((node) => node.executionId === snapshot.rootExecutionId);
          if (!root || !["queued", "running", "waiting_input"].includes(root.state)) continue;
          const executionCtrl = executionAborts.get(snapshot.rootExecutionId);
          if (executionCtrl && !executionCtrl.signal.aborted) { executionCtrl.abort(); executionCancels++; }
        }
        if (ctrl) ctrl.abort();
        send({ t: "cancel_result", sessionId: m.sessionId, active: !!ctrl || active || executionCancels > 0 });
        return;
      }
    } catch (e: any) { send({ t: "error", reqId: m?.reqId, message: String(e?.message ?? e) }); }
  });
  sock.on("close", () => {
    clearInterval(hb); ws = null;
    // Sem Hub ninguém assiste: para todo screencast (o Chrome desliga sozinho pelo idle depois).
    try { browser.stopAllViews(); } catch { /* ignore */ }
    // Sem Hub não há UI para responder: nega o que estava pendente em vez de segurar o turno por 5min.
    denyAllPendingPermissions("Hub desconectado — negado por segurança");
    failAllPendingTasks("Hub desconectado — recusado por segurança");
    // F2: sem Hub o dono não vê o "IA no controle" nem tem o "Assumir" — o nível 3 cai na hora.
    browserAgent.revokeAll("Hub desconectado");
    armOutageAbort(); // arma o corte de turnos abandonados se a queda persistir (flap reseta no reconnect)
    // #4: NÃO dispare auto-update numa queda transiente (ex.: 502 do túnel) — era o gatilho que criava
    // corrida com o update do Hub. Só considera após desconexão SUSTENTADA (backoff já cresceu); a
    // checagem periódica ("checagem periódica desconectada") cobre o caso realmente longo.
    if (reconnectDelay >= 8000) void maybeSelfUpdate("desconectado");
    setTimeout(connect, reconnectDelay); reconnectDelay = Math.min(reconnectDelay * 2, 15000);
    console.log(`[runner] disconnected; retrying in ${reconnectDelay / 1000}s`);
  });
  sock.on("error", (e: any) => { console.error("[runner] ws error:", e?.message ?? e); });
}

/** Wait for in-flight turns to finish (up to a deadline), then restart via the service manager. A
 *  restart mid-turn kills the agent's process tree — draining lets the running turn land its reply
 *  first; the deadline stops a stuck turn from blocking the update forever. */
async function drainAndExit(deadlineMs = 120000): Promise<void> {
  const start = Date.now();
  while (activeRuns.size && Date.now() - start < deadlineMs) await new Promise((r) => setTimeout(r, 1000));
  if (activeRuns.size) console.warn(`[runner] reiniciando com ${activeRuns.size} turno(s) ainda ativo(s) — deadline atingido`);
  await new Promise((r) => setTimeout(r, 250)); // let update_done leave the WebSocket; reconnect verification remains authoritative
  try { restartService("runner"); } catch { /* ignore */ }
  process.exit(0);
}
// Graceful shutdown: a service stop / SIGTERM otherwise leaves the spawned agent CLIs (running with
// bypassPermissions) orphaned — still working, still spending tokens, with nothing to collect the
// result. Abort every live turn (killTree fires via the AbortSignal) before exiting.
let shuttingDown = false;
function shutdown(sig: string): void {
  if (shuttingDown) return; shuttingDown = true;
  if (runAborts.size) console.log(`[runner] ${sig} — abortando ${runAborts.size} turno(s) em andamento`);
  for (const [, ctrl] of runAborts) { try { ctrl.abort(); } catch { /* ignore */ } }
  try { terminals.closeAll(); } catch { /* ignore */ }
  // Browser.close já sai agora (dá chance de o Chrome gravar cookies); o `exit` abaixo mata o que sobrar.
  void browser.shutdown(undefined, sig).catch(() => { /* ignore */ });
  void sessionIndex.close(); // fecha o banco do índice de busca na worker (leva milissegundos)
  setTimeout(() => process.exit(0), 300); // brief grace so killTree's taskkill can spawn
}
// Qualquer saída (inclusive o process.exit do drainAndExit do update) leva o Chrome junto: no Windows
// o filho não morre com o pai, e um Chrome órfão segurando o perfil já foi a causa de travar a máquina.
process.on("exit", () => { try { browser.shutdownSync(); } catch { /* ignore */ } });
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

console.log(`[runner] id=${RUNNER_ID} host=${hostname()} os=${platform()} -> ${HUB_URL}`);
console.log(browser.available ? `[runner] browser remoto disponível (${browser.executablePath})` : `[runner] browser remoto indisponível: ${browser.unavailableReason}`);
// Runner morto à força pode ter deixado Chrome órfão no perfil: recolhe no boot (assíncrono).
if (browser.available) setTimeout(() => { void browser.reapOrphans().catch(() => { /* ignore */ }); }, 5000).unref?.();
// Surface the #1 misconfig at boot instead of as a silent reject 20s later: an empty token means the
// Hub drops the register unless it runs with JARVIS_AUTH=off. Warn (not exit) so the auth-off case
// still works. Louder still when pointing at a REMOTE hub, where a missing token is almost never intended.
if (!TOKEN) {
  const remote = !/^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(HUB);
  console.warn(`[runner] ⚠ JARVIS_TOKEN vazio — com auth ligada (padrão) o Hub vai rejeitar o registro.`);
  if (remote) console.warn(`[runner] ⚠ Hub remoto (${HUB}) sem token: gere um com \`jarvis machine "<label>"\` no Hub e grave JARVIS_TOKEN=... em ~/.jarvis/runner.env.`);
}
try { const purged = purgeProbeJunk(); if (purged) console.log(`[runner] limpei ${purged} sessão(ões) de sondagem "ok"`); } catch { /* ignore */ }
try { const s = purgeScratch(); if (s) console.log(`[runner] limpei ${s} transcript(s) descartável(is) de one-shot`); } catch { /* ignore */ }
void (async () => { try {
  let n = 0;
  // Só a última semana: o histórico agora é lido sob demanda (store) e varrer todas as sessões o traria
  // de volta para a memória. A sessão antiga é reconciliada quando for aberta (doHistory faz isso).
  const since = Date.now() - 7 * 24 * 60 * 60_000;
  for (const meta of store.list().filter((m) => m.updatedAt >= since)) {
    const s = store.ensure(meta.id);
    const before = s.messages.length;
    await reconcileFromNative(s);
    if (s.messages.length > before) n++;
  }
  if (n) console.log(`[runner] reconciliei ${n} sessão(ões) com resposta nativa que tinha ficado invisível`);
} catch { /* ignore */ } })();
// A lista nativa agora é lida em segundo plano (2026-10-28): no boot ela ainda está vazia, então a
// reconciliação espera a primeira leitura em vez de varrer uma lista vazia.
void refreshNativeList().then((list) => { let n = 0; for (const meta of list) n += reconcileNativeExecutions(meta.id); if (n) console.log(`[runner] reconciliei ${n} execução(ões) nativas sem terminal observado`); }).catch(() => { /* ignore */ });
connect();
sessionIndex.start(); // 1ª montagem ~30 s depois do boot, em worker; depois só o que mudou
// keep native/managed session list fresh (native sessions can change out-of-band)
setInterval(() => { if (ws && ws.readyState === WebSocket.OPEN) pushSessions(); }, 6000);
if (RUNNER_SELF_UPDATE_MS > 0) {
  setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) void maybeSelfUpdate("checagem periódica desconectada");
  }, RUNNER_SELF_UPDATE_MS).unref?.();
}
