import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Bounded "have I already seen this id?" set — the primitive behind idempotent turn execution.
 *
 * The Runner's concurrency guard (`activeRuns`) only stops a duplicate that arrives WHILE a turn is
 * running (it answers "busy"). It has no memory, so the SAME `{t:"send"}` re-delivered AFTER the
 * first finished (a client resend on reconnect, a queue re-flush, a WS-level redelivery) would run
 * the command a SECOND time. Tagging each send with a `turnId` and running it through this set makes
 * execution at-most-once: a turnId already seen is skipped.
 *
 * Insertion-ordered (Map) so it evicts the OLDEST id past the cap — a real LRU window, not a wipe.
 */
export interface SeenSet {
  /** Record `id`; returns true if it was NEW (process it), false if already seen (skip — duplicate). */
  add(id: string): boolean;
  has(id: string): boolean;
  readonly size: number;
}

export function createSeenSet(cap = 500): SeenSet {
  const seen = new Map<string, true>();
  return {
    add(id: string): boolean {
      if (seen.has(id)) return false;
      seen.set(id, true);
      if (seen.size > cap) {
        const oldest = seen.keys().next().value; // Map keeps insertion order → this is the oldest id
        if (oldest !== undefined) seen.delete(oldest);
      }
      return true;
    },
    has(id: string): boolean { return seen.has(id); },
    get size(): number { return seen.size; },
  };
}

/**
 * O mesmo conjunto, lembrado em disco: um id já recebido continua recebido depois de reiniciar o Hub.
 * Uma linha por id (append), compactado na abertura — reescrever o arquivo inteiro a cada mensagem
 * prenderia o event loop à toa. Falha de disco não barra a mensagem: vale a memória do processo.
 */
export function createFileSeenSet(file: string, cap = 2000): SeenSet {
  const set = createSeenSet(cap);
  try {
    const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    for (const id of lines.slice(-cap)) set.add(id);
    if (lines.length > cap) { writeFileSync(file + ".tmp", lines.slice(-cap).join("\n") + "\n"); renameSync(file + ".tmp", file); }
    else mkdirSync(dirname(file), { recursive: true });
  } catch { /* começa vazio */ }
  return {
    add(id: string): boolean {
      if (/[\r\n]/.test(id) || !set.add(id)) return false;
      try { appendFileSync(file, id + "\n"); } catch { /* fica só na memória */ }
      return true;
    },
    has: (id) => set.has(id),
    get size(): number { return set.size; },
  };
}

export interface DispatchFilter<T> {
  /** itens que devem ir para o agente nesta leva. */
  keep: T[];
  /** itens descartados por já terem sido despachados (ou por repetirem outro da mesma leva). */
  duplicates: T[];
}

/**
 * Protege o despacho LOCAL contra o mesmo item rodar duas vezes.
 *
 * O caminho remoto já era idempotente (o runner ignora um turnId repetido), mas o local não tinha
 * memória: um item que voltasse à fila — por re-flush periódico, reenvio do cliente ao reconectar ou
 * restauração após uma falha de despacho — era executado DE NOVO, gerando um turno duplicado (com
 * custo real). Aqui a leva é filtrada contra o que já foi despachado e contra repetições internas.
 *
 * Itens sem `msgId` passam sempre: não temos como identificá-los, e barrar por conteúdo impediria o
 * usuário de repetir a mesma mensagem de propósito.
 */
export function filterForDispatch<T extends { msgId?: string }>(items: T[], alreadyDispatched: (id: string) => boolean): DispatchFilter<T> {
  const keep: T[] = [], duplicates: T[] = [], inBatch = new Set<string>();
  for (const item of items) {
    const id = item?.msgId;
    if (!id) { keep.push(item); continue; }
    if (inBatch.has(id) || alreadyDispatched(id)) { duplicates.push(item); continue; }
    inBatch.add(id);
    keep.push(item);
  }
  return { keep, duplicates };
}
