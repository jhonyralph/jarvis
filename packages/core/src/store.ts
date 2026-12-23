/**
 * Local store (v1) — single source of truth. Each session is bound at creation to
 * an **agent** and a **working folder**, both **locked** once it exists (only the
 * model/effort change per message). All data lives on the Hub machine.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { readFile as readFileAsync, stat as statAsync } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeProjectPath, type ContextManifest, type PermissionMode } from "@jarvis/protocol";
import { writeJsonAtomic, writeTextAtomic, readJson } from "./persist.js";

export interface StoredMessage {
  role: "user" | "assistant" | "system";
  text: string;
  ts: number;
  agent?: string;
  speaker?: string; // identified enrolled speaker (voice messages only)
  images?: string[]; // served URLs (/pasted/<file>) of pasted/attached images, shown inline
  files?: Array<{ name: string; content?: string; path?: string; size?: number; binary?: boolean; mime?: string }>; // non-image attachments; large/binary content is path-only
  activity?: unknown[]; // assistant only: the buffered live stream events (tool/text/thinking, incl. sub-agent parentId) for that turn — lets a reload rebuild the SAME activity blocks (incl. finished sub-agents) instead of just the final text
  /** assistant only: o turno foi interrompido antes de terminar. A mensagem é o que a IA já tinha
   *  produzido — guardada de propósito, para o cancelamento não apagar o trabalho do histórico. */
  interrupted?: boolean;
  /** Turno reconstruído do transcript do provedor porque tinha sumido do store (history-gaps.ts).
   *  Marcado de propósito: o conteúdo é real, mas a rota até aqui não foi a normal. */
  restored?: boolean;
  usage?: {
    costUsd?: number;
    costKind?: "billed" | "estimated_api_equivalent" | "subscription_included" | "tokens_only" | "unavailable";
    source?: string;
    model?: string;
    effort?: string;
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
    contextTokens?: number;
  };
  contextManifest?: ContextManifest;
}

export interface SessionMeta {
  id: string;
  title: string;
  agent: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  lastMessage: string;
  count: number;
  archived?: boolean;
  /** Sessão que ABRIU esta (fan-out de tarefas). Ver `SessionData.parentSessionId`. */
  parentSessionId?: string;
  /** Sum of every message's recorded usage.costUsd — lets the client offer a "sort by cost" view. 0 when nothing was billed/estimated. */
  cost: number;
  /** Last permission mode chosen for this session (durable, mutable, inheritable). */
  permissionMode?: PermissionMode;
}

/**
 * Resumo das mensagens de uma sessão, guardado JUNTO dos metadados (2026-10-28).
 *
 * O boot lia o histórico inteiro de TODAS as sessões (279 arquivos, 271 MB) só para a lista mostrar
 * contagem, última mensagem e custo: ~51 s a frio, com o antivírus examinando cada arquivo. Agora a lista
 * usa este resumo e as mensagens de uma sessão só são lidas quando alguém precisa delas.
 */
interface MessageStats {
  count: number;
  /** Última mensagem (60 caracteres) — `SessionMeta.lastMessage`. */
  last: string;
  cost: number;
  /** Última fala do usuário e da IA (220 caracteres) — `digest`. */
  lastUser: string;
  lastAssistant: string;
}
const DIGEST_CAP = 220;
function computeStats(messages: StoredMessage[]): MessageStats {
  let cost = 0, lastUser = "", lastAssistant = "";
  for (const m of messages) {
    cost += m.usage?.costUsd ?? 0;
    if (m.role === "user") lastUser = m.text;
    else if (m.role === "assistant") lastAssistant = m.text;
  }
  return { count: messages.length, last: messages.at(-1)?.text.slice(0, 60) ?? "", cost,
    lastUser: (lastUser || "").slice(0, DIGEST_CAP), lastAssistant: (lastAssistant || "").slice(0, DIGEST_CAP) };
}
function validStats(v: unknown): v is MessageStats {
  const s = v as MessageStats | undefined;
  return !!s && typeof s.count === "number" && typeof s.last === "string" && typeof s.cost === "number"
    && typeof s.lastUser === "string" && typeof s.lastAssistant === "string";
}

interface SessionData {
  id: string;
  title: string;
  agent: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  hidden?: boolean;
  /** User-archived: still listed (so it can be found), but filtered out of the default "Active" view. */
  archived?: boolean;
  rootExecutionId?: string;
  executionId?: string;
  /**
   * Sessão MÃE que abriu esta subsessão (fan-out de tarefas). Durável de propósito: antes disso o
   * único vínculo era o campo `ref` ecoado em UM frame de resposta — bastava recarregar a página, ou
   * reiniciar o Hub, para as filhas virarem N conversas órfãs sem nada que dissesse de onde vieram.
   * Imutável na prática: é a certidão de nascimento da sessão, não um estado que muda depois.
   */
  parentSessionId?: string;
  /** Permission mode chosen for this session. Unlike agent/cwd this is NOT locked — the user can
   *  switch it mid-conversation via the picker; the latest value is what new sessions inherit. */
  permissionMode?: PermissionMode;
  /** Resumo das mensagens (ver MessageStats) — mantido por este módulo, persistido com os metadados. */
  stats?: MessageStats;
}

function titleFromMessage(text: string, cap = 240): string {
  return text.replace(/\s+/g, " ").trim().slice(0, cap);
}

/** Honors JARVIS_HOME (matches auth.ts) so a sandboxed runner / test run can relocate all state. */
const JARVIS_HOME = process.env.JARVIS_HOME || homedir();

export class Store {
  private data: Record<string, SessionData> = {};
  private readonly file: string;
  private readonly msgDir: string;

  /** `dir` overrides the storage directory (tests / sandbox); defaults to ~/.jarvis/hub. */
  constructor(private defaults: { agent: string; cwd: string }, dir?: string) {
    const base = dir || join(JARVIS_HOME, ".jarvis", "hub");
    this.file = join(base, "sessions.json");
    // Message history lives OUT of sessions.json: one append-only JSONL per session under this dir.
    // Why: sessions.json used to inline every message, so a single ~50MB file was re-serialized,
    // fsync'd and `.bak`-copied SYNCHRONOUSLY on EVERY mutation (incl. each streamed chunk), freezing
    // the Hub event loop for tens of seconds — slow session creation, dropped runner pongs, EPERM on
    // the rename. Now sessions.json holds only metadata (tiny, cheap) and a message append is O(1).
    this.msgDir = join(base, "sessions");
    // readJson recovers from `.bak` if the primary is torn/corrupt, so a bad file degrades to the
    // last good snapshot instead of wiping every session (the old bare read fell straight to {}).
    const raw = readJson<Record<string, unknown>>(this.file, {});
    let migrated = false;
    for (const [id, v] of Object.entries(raw)) {
      if (Array.isArray(v)) continue; // drop v0 test data
      const s = v as Partial<SessionData>;
      // Old format inlined `messages`. If present, adopt them and rewrite to the per-session JSONL
      // ONCE (idempotent: a full overwrite, so a re-run after a crash can't duplicate lines). New
      // format has no inline messages → load them from the JSONL.
      const inline = Array.isArray(s.messages) ? (s.messages as StoredMessage[]) : null;
      // Sob demanda: com o resumo salvo, o histórico NÃO é lido no boot. Sem resumo (sessions.json de
      // antes desta versão), lê UMA vez para calculá-lo e solta — o próximo boot já não lê.
      let preload: StoredMessage[] | undefined = inline && inline.length ? inline : undefined;
      let stats = validStats(s.stats) ? s.stats : undefined;
      if (!stats) { stats = computeStats(preload ?? this.readMessages(id)); migrated = true; }
      const record: SessionData = {
        id,
        title: s.title || "Conversa",
        agent: s.agent || defaults.agent,
        cwd: s.cwd || defaults.cwd,
        createdAt: s.createdAt ?? Date.now(),
        updatedAt: s.updatedAt ?? Date.now(),
        messages: [],
        hidden: s.hidden === true,
        archived: s.archived === true,
        rootExecutionId: typeof s.rootExecutionId === "string" ? s.rootExecutionId : undefined,
        executionId: typeof s.executionId === "string" ? s.executionId : undefined,
        parentSessionId: typeof s.parentSessionId === "string" ? s.parentSessionId : undefined,
        permissionMode: typeof s.permissionMode === "string" ? (s.permissionMode as PermissionMode) : undefined,
        stats,
      };
      this.data[id] = this.bindMessages(record, preload);
      if (preload) { this.rewriteMessages(id, preload); migrated = true; }
      preload = undefined;
    }
    // Persist the stripped, metadata-only sessions.json once. writeJsonAtomic copies the previous
    // (possibly ~50MB) file to sessions.json.bak first, so the pre-migration data is preserved.
    if (migrated) this.flush();
  }

  /** Sessões cujo histórico já está em memória. */
  private readonly loaded = new Set<string>();
  /** `messages` passa a ser lido do JSONL no primeiro acesso (e fica em memória daí em diante). */
  private bindMessages(s: SessionData, preload?: StoredMessage[]): SessionData {
    let messages = preload;
    if (messages) this.loaded.add(s.id);
    const store = this;
    Object.defineProperty(s, "messages", {
      configurable: true, enumerable: true,
      get(): StoredMessage[] {
        if (!messages) { messages = store.readMessages(s.id); store.loaded.add(s.id); }
        return messages;
      },
      set(value: StoredMessage[]) { messages = value; store.loaded.add(s.id); },
    });
    return s;
  }
  private statsOf(s: SessionData): MessageStats {
    return s.stats ?? (s.stats = computeStats(s.messages));
  }
  /** Histórico desta sessão já está em memória? (diagnóstico / testes) */
  isLoaded(id: string): boolean { return this.loaded.has(id); }

  /** Pasta dos JSONL de mensagens (o índice de busca lê daqui, sem passar pelo Store). */
  messagesDir(): string { return this.msgDir; }

  private msgFile(id: string): string {
    // ids are UUIDs or fixed constants; sanitize defensively so nothing escapes msgDir.
    return join(this.msgDir, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`);
  }

  /** Texto pesquisável por sessão, guardado pela assinatura do arquivo (tamanho+data). */
  private readonly searchTexts = new Map<string, { sig: string; text: string }>();
  private searchTextChars = 0;
  /**
   * Texto de TODAS as mensagens de uma sessão, para a busca (2026-10-30). A busca chamava `history()`
   * em cada sessão: com o histórico sob demanda isso lia ~270 MB SÍNCRONO e travou o Hub por 61 s — e
   * ainda deixava todo o histórico preso na memória. Aqui a leitura é assíncrona, nada fica em
   * `messages`, e o texto (bem menor que o JSONL, que carrega atividade) é reaproveitado até o arquivo mudar.
   */
  async searchText(id: string): Promise<string> {
    const s = this.data[id];
    if (!s) return "";
    if (this.loaded.has(id)) return s.messages.map((m) => m.text || "").join("\n");
    const f = this.msgFile(id);
    let sig = "";
    try { const st = await statAsync(f); sig = `${st.size}:${st.mtimeMs}`; } catch { return ""; }
    const hit = this.searchTexts.get(id);
    if (hit && hit.sig === sig) return hit.text;
    let raw = "";
    try { raw = await readFileAsync(f, "utf8"); } catch { return ""; }
    const parts: string[] = [];
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try { const m = JSON.parse(line) as StoredMessage; if (m.text) parts.push(m.text); } catch { /* linha cortada */ }
    }
    const text = parts.join("\n");
    if (hit) this.searchTextChars -= hit.text.length;
    // Teto do cache (~64 M caracteres): passou, recomeça — a próxima busca relê sem travar nada.
    if (this.searchTextChars + text.length > 64_000_000) { this.searchTexts.clear(); this.searchTextChars = 0; }
    this.searchTexts.set(id, { sig, text });
    this.searchTextChars += text.length;
    return text;
  }

  /** Quantas mensagens a sessão tem — do resumo, sem ler o histórico. */
  messageCount(id: string): number {
    const s = this.data[id];
    return s ? this.statsOf(s).count : 0;
  }

  /** Última fala do dono e da IA, por inteiro, sem prender o Hub nem guardar o histórico em memória
   *  (índice semântico: antes ele lia o histórico de todas as sessões de uma vez, síncrono). */
  async lastTurnTexts(id: string): Promise<{ lastUser: string; lastAssistant: string }> {
    const s = this.data[id];
    if (!s) return { lastUser: "", lastAssistant: "" };
    const msgs = this.loaded.has(id) ? s.messages : await this.readMessagesAsync(id);
    let lastUser = "", lastAssistant = "";
    for (let i = msgs.length - 1; i >= 0 && (!lastUser || !lastAssistant); i--) {
      const m = msgs[i];
      if (!lastUser && m.role === "user") lastUser = m.text || "";
      else if (!lastAssistant && m.role === "assistant") lastAssistant = m.text || "";
    }
    return { lastUser, lastAssistant };
  }

  private async readMessagesAsync(id: string): Promise<StoredMessage[]> {
    let raw = "";
    try { raw = await readFileAsync(this.msgFile(id), "utf8"); } catch { return []; }
    const out: StoredMessage[] = [];
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try { out.push(JSON.parse(line) as StoredMessage); } catch { /* linha cortada */ }
    }
    return out;
  }

  /** Load a session's messages from its append-only JSONL, tolerating a torn trailing line. */
  private readMessages(id: string): StoredMessage[] {
    const f = this.msgFile(id);
    if (!existsSync(f)) return [];
    const out: StoredMessage[] = [];
    let raw = "";
    try { raw = readFileSync(f, "utf8"); } catch { return []; }
    for (const line of raw.split("\n")) {
      if (!line) continue;
      try { out.push(JSON.parse(line) as StoredMessage); } catch { /* skip a partial/torn line */ }
    }
    return out;
  }

  /** Append one message with an O(1) write — no full-store rewrite. */
  private appendMessage(id: string, msg: StoredMessage): void {
    try {
      mkdirSync(this.msgDir, { recursive: true });
      appendFileSync(this.msgFile(id), JSON.stringify(msg) + "\n");
    } catch { /* best-effort: the in-memory copy still serves this run */ }
  }

  /** Rewrite a session's whole JSONL (used by migration, reset, dropLastUser). Crash-safe. */
  private rewriteMessages(id: string, messages: StoredMessage[]): void {
    try {
      mkdirSync(this.msgDir, { recursive: true });
      writeTextAtomic(this.msgFile(id), messages.map((m) => JSON.stringify(m)).join("\n") + (messages.length ? "\n" : ""), { backup: false });
    } catch { /* best-effort */ }
  }

  /** Create if missing. agent + cwd are set here and never change afterwards. */
  ensure(id: string, opts?: { title?: string; agent?: string; cwd?: string; hidden?: boolean; rootExecutionId?: string; executionId?: string; parentSessionId?: string; permissionMode?: PermissionMode }): SessionData {
    let s = this.data[id];
    if (!s) {
      s = this.data[id] = {
        id,
        title: opts?.title || "Nova conversa",
        agent: opts?.agent || this.defaults.agent,
        cwd: opts?.cwd || this.defaults.cwd,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
        hidden: opts?.hidden === true,
        rootExecutionId: opts?.rootExecutionId,
        executionId: opts?.executionId,
        // Só na criação: uma sessão não "passa a ser filha" depois. `ensure` é idempotente, então
        // re-chamar com outra mãe NÃO reescreve o vínculo — reescrever apagaria a origem real.
        parentSessionId: opts?.parentSessionId,
        permissionMode: opts?.permissionMode,
        stats: computeStats([]),
      };
      this.bindMessages(s, []);
      this.flush();
    }
    return s;
  }

  /** Subsessões abertas por uma sessão mãe, da mais recente para a mais antiga. */
  childrenOf(parentSessionId: string): SessionData[] {
    if (!parentSessionId) return [];
    return Object.values(this.data)
      .filter((s) => s.parentSessionId === parentSessionId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Set the session's permission mode. Mutable at any time (the picker can switch mid-conversation),
   *  unlike agent/cwd which are locked once the session starts. Returns false if the session is gone. */
  setPermissionMode(id: string, mode: PermissionMode): boolean {
    const s = this.data[id];
    if (!s) return false;
    if (s.permissionMode === mode) return true;
    s.permissionMode = mode;
    this.flush();
    return true;
  }

  /** Settings a NEW session for `cwd` should inherit from the most recent STARTED session in the same
   *  folder: its agent, last-used model/effort (from that session's last message usage) and permission
   *  mode. Returns undefined when the project has no prior started session (a genuinely new project). */
  inheritForCwd(cwd: string): { agent?: string; model?: string; effort?: string; permissionMode?: PermissionMode } | undefined {
    const s = Object.values(this.data)
      .filter((x) => !x.hidden && x.cwd === cwd && this.statsOf(x).count > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!s) return undefined;
    const lastUsage = [...s.messages].reverse().find((m) => m.usage)?.usage;
    return { agent: s.agent, model: lastUsage?.model, effort: lastUsage?.effort, permissionMode: s.permissionMode };
  }

  get(id: string): SessionData | undefined {
    return this.data[id];
  }

  isHidden(id: string): boolean { return this.data[id]?.hidden === true; }

  /** Archive / unarchive a session. Archived sessions stay listed (with the flag) so they can still be
   *  found, but the client filters them out of the default "Active" view. */
  setArchived(id: string, archived: boolean): boolean {
    const s = this.data[id];
    if (!s) return false;
    s.archived = archived === true;
    this.flush();
    return true;
  }

  /** Clear a session's messages and (re)bind its agent/cwd — used by the voice
   *  "nova sessão" flow to start the fixed voice session fresh. */
  reset(id: string, opts?: { agent?: string; cwd?: string; title?: string }): SessionData {
    const s = this.ensure(id);
    s.messages = [];
    s.stats = computeStats([]);
    this.rewriteMessages(id, []);
    if (opts?.agent) s.agent = opts.agent;
    if (opts?.cwd) s.cwd = opts.cwd;
    s.title = opts?.title || s.title;
    s.updatedAt = Date.now();
    this.flush();
    return s;
  }

  /** Change agent/cwd — allowed ONLY while the session has no messages (still "new").
   *  Enforces the locked-session rule server-side: once a conversation starts, the
   *  agent and folder are frozen; only model/effort vary per message. */
  reconfigure(id: string, opts: { agent?: string; cwd?: string }): boolean {
    const s = this.data[id];
    if (!s || this.statsOf(s).count > 0) return false;
    if (opts.agent) s.agent = opts.agent;
    if (opts.cwd) s.cwd = opts.cwd;
    this.flush();
    return true;
  }

  /** Permanently drop a session (its messages go with it). Irreversible. */
  delete(id: string): boolean {
    if (!this.data[id]) return false;
    delete this.data[id];
    this.loaded.delete(id);
    try { rmSync(this.msgFile(id), { force: true }); } catch { /* history file may not exist */ }
    this.flush();
    return true;
  }

  add(id: string, msg: StoredMessage): void {
    const s = this.ensure(id);
    s.messages.push(msg);
    // Resumo incremental: somar não exige reler o histórico.
    const st = this.statsOf(s);
    s.stats = { count: s.messages.length, last: msg.text.slice(0, 60), cost: st.cost + (msg.usage?.costUsd ?? 0),
      lastUser: msg.role === "user" ? msg.text.slice(0, DIGEST_CAP) : st.lastUser,
      lastAssistant: msg.role === "assistant" ? msg.text.slice(0, DIGEST_CAP) : st.lastAssistant };
    s.updatedAt = msg.ts;
    if ((s.title === "Nova conversa" || !s.title) && msg.role === "user") s.title = titleFromMessage(msg.text);
    this.appendMessage(id, msg); // O(1) append — the message does NOT go through the metadata flush
    this.flush();
  }

  history(id: string): StoredMessage[] {
    return this.data[id]?.messages ?? [];
  }

  /** Reinsere turnos recuperados do transcript nativo, em ordem de tempo (ver history-gaps.ts).
   *
   *  Diferente de `add`, isto escreve no MEIO do histórico, então reescreve o JSONL inteiro em vez
   *  de anexar — é a mesma operação de `dropLastUser`, e pela mesma razão: append-only só serve
   *  enquanto o tempo anda para frente. Nada é substituído; o que já estava no store continua sendo
   *  a verdade e o restaurado apenas preenche o buraco. Devolve quantas mensagens entraram. */
  insertRestored(id: string, messages: StoredMessage[]): number {
    return this.applyHistoryRecovery(id, messages);
  }

  /** Recovery may enrich a previously recovered partial. Compare the exact message objects so a
   * concurrent turn cannot be overwritten; publish the new in-memory view only after fsync/rename. */
  applyHistoryRecovery(id: string, messages: StoredMessage[], replacements: Array<{ before: StoredMessage; after: StoredMessage }> = []): number {
    const s = this.data[id];
    if (!s || (!messages.length && !replacements.length)) return 0;
    if (replacements.some((r) => !s.messages.includes(r.before))) return 0;
    const keys = new Set(s.messages.map((m) => JSON.stringify([m.role, m.ts, m.text])));
    const restored = messages.filter((m) => {
      const key = JSON.stringify([m.role, m.ts, m.text]);
      if (keys.has(key)) return false;
      keys.add(key); return true;
    }).map((m) => ({ ...m, restored: true as const }));
    if (!restored.length && !replacements.length) return 0;
    const replaced = s.messages.map((m) => {
      const replacement = replacements.find((r) => r.before === m);
      return replacement ? { ...replacement.after, restored: true as const } : m;
    });
    const merged = [...replaced, ...restored].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    // Recovery must fail visibly and keep the in-memory view unchanged if persistence fails.
    writeTextAtomic(this.msgFile(id), merged.map((m) => JSON.stringify(m)).join("\n") + "\n");
    s.messages = merged;
    s.stats = computeStats(s.messages);
    s.updatedAt = s.messages.at(-1)?.ts ?? s.updatedAt;
    this.flush();
    return restored.length + replacements.length;
  }

  /** Remove the trailing USER message — a turn the user cancelled before any reply, "taking it back"
   *  to edit and resend. No-op if the last message isn't a user one (a reply already landed). */
  dropLastUser(id: string): boolean {
    const s = this.data[id];
    if (!s || !s.messages.length || s.messages[s.messages.length - 1].role !== "user") return false;
    s.messages.pop();
    s.stats = computeStats(s.messages);
    s.updatedAt = s.messages.at(-1)?.ts ?? s.updatedAt;
    this.rewriteMessages(id, s.messages);
    this.flush();
    return true;
  }

  /** Cheap cross-session context: the last N sessions (any agent) with title +
   *  last user/assistant message (truncated). Used by cross-session search. */
  digest(n = 8, cap = 220): Array<{ id: string; agent: string; cwd: string; title: string; updatedAt: number; lastUser: string; lastAssistant: string }> {
    return Object.values(this.data).filter((s) => !s.hidden)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, n)
      .map((s) => ({
        id: s.id,
        agent: s.agent,
        cwd: s.cwd,
        title: s.title,
        updatedAt: s.updatedAt,
        lastUser: this.statsOf(s).lastUser.slice(0, cap),
        lastAssistant: this.statsOf(s).lastAssistant.slice(0, cap),
      }));
  }

  /** Same bounded digest, restricted to one project binding. It never reads full histories. */
  digestByCwd(cwd: string, n = 3, cap = 220): Array<{ id: string; agent: string; cwd: string; title: string; updatedAt: number; lastUser: string; lastAssistant: string }> {
    const key = normalizeProjectPath(cwd);
    if (!key) return [];
    return Object.values(this.data).filter((s) => !s.hidden && normalizeProjectPath(s.cwd) === key)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(0, n))
      .map((s) => ({ id: s.id, agent: s.agent, cwd: s.cwd, title: s.title, updatedAt: s.updatedAt, lastUser: this.statsOf(s).lastUser.slice(0, cap), lastAssistant: this.statsOf(s).lastAssistant.slice(0, cap) }));
  }

  list(): SessionMeta[] {
    return Object.values(this.data).filter((s) => !s.hidden)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((s) => ({
        id: s.id,
        title: s.title,
        agent: s.agent,
        cwd: s.cwd,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        lastMessage: this.statsOf(s).last,
        count: this.statsOf(s).count,
        archived: s.archived === true,
        parentSessionId: s.parentSessionId,
        cost: this.statsOf(s).cost,
        permissionMode: s.permissionMode,
      }));
  }

  private flush(): void {
    // Atomic write (temp + fsync + rename) with a `.bak` of the previous good file — a crash
    // mid-write can no longer truncate sessions.json and take all history with it. Now writes
    // ONLY metadata (no messages), so this is a tiny, fast write regardless of history size —
    // that is what removed the multi-second event-loop stalls on every message.
    const meta: Record<string, Omit<SessionData, "messages">> = {};
    for (const [id, s] of Object.entries(this.data)) {
      // Copia campo a campo SEM tocar em `messages`: lê-lo carregaria o histórico de toda sessão.
      const rest: Record<string, unknown> = {};
      for (const key of Object.keys(s)) if (key !== "messages") rest[key] = (s as unknown as Record<string, unknown>)[key];
      meta[id] = rest as Omit<SessionData, "messages">;
    }
    writeJsonAtomic(this.file, meta, { pretty: true });
  }
}
