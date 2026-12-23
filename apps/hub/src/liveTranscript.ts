/**
 * Transcrição das conversas do GPT-Live (2026-12-20).
 *
 * A conversa do GPT-Live corre direto entre o aparelho e a OpenAI; o Hub só via a frase que virava
 * pedido ao Jarvis. Sem o resto, "salva o resumo dessa entrevista" não tinha o que resumir. Agora o
 * aparelho manda cada fala completa (do usuário e do GPT-Live) e o Hub guarda tudo, sempre (decisão
 * do dono), num arquivo por sessão do GPT-Live: `<dir>/<liveSessionId>.jsonl`, 1ª linha = metadados.
 *
 * Arquivo próprio em vez da conversa do Jarvis: a fala que vira pedido já entra lá pelo fluxo normal
 * (duplicaria), e o resumo precisa do recorte exato de UMA sessão do GPT-Live.
 * Escrita só por append assíncrono e enfileirado por sessão — nada de I/O síncrono no event loop.
 */
import { appendFile, mkdir, open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export interface LiveTranscriptTurn { role: "user" | "assistant"; text: string; ts: number }
export interface LiveTranscriptMeta { liveSessionId: string; principal: string; runnerId?: string; sessionId?: string; startedAt: number }
export interface LiveTranscript { meta: LiveTranscriptMeta; turns: LiveTranscriptTurn[] }

const ID_RE = /^[A-Za-z0-9_-]{6,128}$/;
/** Teto por sessão: ~3 h de conversa contínua cabem folgados; acima disso para de gravar (e avisa no log). */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TURN_CHARS = 8_000;

export class LiveTranscriptStore {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly sizes = new Map<string, number>();
  private readonly full = new Set<string>();

  constructor(private readonly dir: string, private readonly onFull?: (liveSessionId: string) => void) {}

  private file(id: string): string { return join(this.dir, `${id}.jsonl`); }

  /** Acrescenta uma fala. A primeira fala de uma sessão grava os metadados antes. */
  append(meta: LiveTranscriptMeta, turn: LiveTranscriptTurn): Promise<void> {
    const id = meta.liveSessionId;
    const text = String(turn.text || "").trim().slice(0, MAX_TURN_CHARS);
    if (!ID_RE.test(id) || !text || (turn.role !== "user" && turn.role !== "assistant")) return Promise.resolve();
    const previous = this.queues.get(id) || Promise.resolve();
    const next = previous.then(async () => {
      let size = this.sizes.get(id);
      if (size === undefined) {
        await mkdir(this.dir, { recursive: true });
        size = await stat(this.file(id)).then((s) => s.size, () => -1);
        // Arquivo de antes de uma queda pode terminar no meio de uma linha: a próxima fala começa numa linha nova.
        if (size > 0 && !(await endsWithNewline(this.file(id), size))) { await appendFile(this.file(id), "\n", "utf8"); size += 1; }
        if (size < 0) {
          const header = `${JSON.stringify({ meta: { liveSessionId: id, principal: meta.principal, runnerId: meta.runnerId || "", sessionId: meta.sessionId || "", startedAt: meta.startedAt } })}\n`;
          await appendFile(this.file(id), header, "utf8");
          size = Buffer.byteLength(header);
        }
      }
      const line = `${JSON.stringify({ role: turn.role, text, ts: Number(turn.ts) || Date.now() })}\n`;
      if (size + Buffer.byteLength(line) > MAX_FILE_BYTES) {
        this.sizes.set(id, size);
        if (!this.full.has(id)) { this.full.add(id); this.onFull?.(id); }
        return;
      }
      await appendFile(this.file(id), line, "utf8");
      this.sizes.set(id, size + Buffer.byteLength(line));
    }).catch(() => { /* transcrição é best-effort: nunca derruba a conversa */ });
    this.queues.set(id, next);
    void next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); });
    return next;
  }

  /** Espera as gravações pendentes de uma sessão (o resumo precisa da última fala). */
  async settle(liveSessionId: string): Promise<void> { await (this.queues.get(liveSessionId) || Promise.resolve()); }

  async read(liveSessionId: string): Promise<LiveTranscript | undefined> {
    if (!ID_RE.test(liveSessionId)) return undefined;
    await this.settle(liveSessionId);
    const raw = await readFile(this.file(liveSessionId), "utf8").catch(() => "");
    if (!raw) return undefined;
    let meta: LiveTranscriptMeta | undefined;
    const turns: LiveTranscriptTurn[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const item = JSON.parse(line);
        if (item?.meta) meta = item.meta;
        else if ((item?.role === "user" || item?.role === "assistant") && typeof item.text === "string") turns.push({ role: item.role, text: item.text, ts: Number(item.ts) || 0 });
      } catch { /* linha cortada numa queda: ignora só ela */ }
    }
    return meta ? { meta, turns } : undefined;
  }

  /** Sessões do GPT-Live deste usuário, da mais recente para a mais antiga (só metadados). */
  async list(principal: string, limit = 20): Promise<Array<LiveTranscriptMeta & { updatedAt: number }>> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    const files = await Promise.all(names.filter((name) => name.endsWith(".jsonl")).map(async (name) => {
      const st = await stat(join(this.dir, name)).catch(() => undefined);
      return st ? { name, updatedAt: st.mtimeMs } : undefined;
    }));
    const out: Array<LiveTranscriptMeta & { updatedAt: number }> = [];
    for (const file of files.filter(Boolean).sort((a, b) => b!.updatedAt - a!.updatedAt)) {
      if (out.length >= limit) break;
      const meta = await firstLineMeta(join(this.dir, file!.name));
      if (meta && meta.principal === principal) out.push({ ...meta, updatedAt: file!.updatedAt });
    }
    return out;
  }
}

async function endsWithNewline(path: string, size: number): Promise<boolean> {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return true;
  try {
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } catch { return true; } finally { await handle.close().catch(() => {}); }
}

async function firstLineMeta(path: string): Promise<LiveTranscriptMeta | undefined> {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return undefined;
  try {
    const buffer = Buffer.alloc(2_048);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const line = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0];
    const parsed = JSON.parse(line);
    return parsed?.meta && typeof parsed.meta.liveSessionId === "string" ? parsed.meta : undefined;
  } catch { return undefined; } finally { await handle.close().catch(() => {}); }
}

/** Texto para o modelo: falas consecutivas do mesmo lado juntas; longa demais fica com o FINAL. */
export function transcriptText(turns: LiveTranscriptTurn[], maxChars = 60_000, timeZone?: string): { text: string; truncated: boolean; turns: number } {
  const merged: LiveTranscriptTurn[] = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) last.text = `${last.text} ${turn.text}`;
    else merged.push({ ...turn });
  }
  const clock = (ts: number) => ts ? new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }) : "--:--";
  const lines = merged.map((turn) => `[${clock(turn.ts)}] ${turn.role === "user" ? "Usuário" : "GPT-Live"}: ${turn.text}`);
  let text = lines.join("\n");
  const truncated = text.length > maxChars;
  if (truncated) text = `(início cortado)\n${text.slice(text.length - maxChars)}`;
  return { text, truncated, turns: merged.length };
}
