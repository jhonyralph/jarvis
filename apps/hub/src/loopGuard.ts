/**
 * Detector de laço (teardown do OpenUltron, item 22): a IA que repete exatamente a mesma chamada, ou o
 * mesmo ciclo curto de chamadas, sem nada diferente no meio. Só AVISA — quem para o turno é o dono.
 *
 * Compara ferramenta + argumentos inteiros (`argsKey`, calculado no adaptador): o resumo mostrado na
 * tela é cortado, e "Lendo app.js" cinco vezes costuma ser cinco trechos diferentes. Rodar o mesmo teste
 * depois de cada edição não conta, porque a edição no meio é outra chamada.
 */
import type { AgentEvent } from "@jarvis/protocol";

const REPEATS = 5, CYCLES = 4, MAX_PERIOD = 3, HISTORY = 48;
/** Esperar é repetir: acompanhar um processo ou um CI não é laço. */
const WAITING = /^(bashoutput|taskoutput|taskget|monitor|sleep|wait|schedulewakeup|write_stdin|.*_wait|.*wait_for.*)$/i;
const SLEEPS = /\b(sleep|start-sleep|timeout\s+\/t|wait-process|--watch)\b/i;

export interface AgentLoop { tool: string; times: number; period: number; level: 1 | 2 }
interface TurnState { turnId: string; calls: string[]; seen: Set<string>; level: 0 | 1 | 2 }

export class LoopGuard {
  private readonly turns = new Map<string, TurnState>();

  /** Devolve o laço na hora em que ele é percebido (nível 1) e outra vez se dobrar (nível 2). */
  observe(session: string, event: AgentEvent): AgentLoop | undefined {
    if (event.kind === "completed" || event.kind === "failed" || event.kind === "cancelled") { this.turns.delete(session); return undefined; }
    const tool = event.tool;
    if (event.kind !== "tool_started" || !tool?.argsKey) return undefined;
    let turn = this.turns.get(session);
    if (!turn || turn.turnId !== event.turnId) this.turns.set(session, turn = { turnId: event.turnId, calls: [], seen: new Set(), level: 0 });
    if (turn.seen.has(tool.callId)) return undefined; // o mesmo item reemitido pelo provedor
    turn.seen.add(tool.callId);
    // Subagentes rodam juntos: cada um é uma sequência própria e misturá-los esconderia (ou criaria) laços.
    if (tool.parentId || event.parentId) return undefined;
    if (WAITING.test(tool.name) || SLEEPS.test(tool.detail || tool.summary)) { turn.calls.length = 0; return undefined; }
    turn.calls.push(tool.argsKey);
    if (turn.calls.length > HISTORY) turn.calls.shift();
    for (let period = 1; period <= MAX_PERIOD; period++) {
      const times = repeats(turn.calls, period), first = period === 1 ? REPEATS : CYCLES;
      const level = times >= first * 2 ? 2 : times >= first ? 1 : 0;
      if (level > turn.level) { turn.level = level; return { tool: tool.name, times, period, level: level as 1 | 2 }; }
    }
    return undefined;
  }
}

/** Quantas vezes seguidas o último bloco de `period` chamadas aparece no fim da lista. */
function repeats(calls: string[], period: number): number {
  const end = calls.length;
  if (end < period || (period > 1 && new Set(calls.slice(end - period)).size === 1)) return 0;
  let same = 0;
  while (end - period - 1 - same >= 0 && calls[end - 1 - same] === calls[end - period - 1 - same]) same++;
  return Math.floor(same / period) + 1;
}

export function loopNotice(loop: AgentLoop): string {
  return loop.period === 1
    ? `A IA repetiu a mesma chamada ${loop.times} vezes seguidas (${loop.tool}). Pode estar em laço: confira ou pare o turno.`
    : `A IA repetiu ${loop.times} vezes o mesmo ciclo de ${loop.period} chamadas (a última: ${loop.tool}). Pode estar em laço: confira ou pare o turno.`;
}
