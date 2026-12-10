/**
 * Quem INICIOU o turno em que uma ação aconteceu (teardown do OpenBot, 2026-12-10). A auditoria dizia
 * "a IA clicou X na sessão Y" — mas não se foi o dono pedindo na hora, uma rotina às 3 da manhã ou a
 * auto-continuação de um job em segundo plano. Sem isso, "eu pedi" e "rodou sozinho" ficam iguais no
 * audit.log. O Hub registra o iniciador quando DESPACHA um turno (local ou remoto) e as ações daquela
 * sessão (browser, escrita, decisão de permissão) carimbam esse valor.
 */
export type TurnInitiator = "dono" | "voz" | "rotina" | "job" | "desconhecido";

export interface TurnInitiatorHints {
  /** o turno veio de fala (voiceFlowId, speaker) */
  voice?: boolean;
  /** id do turno/mensagem: `job:<id>` = auto-continuação de job em segundo plano */
  turnId?: string;
}

/** Pura. `actor.source` é string solta no Hub ("user", "queue", "routine", "voice", "system"…). */
export function turnInitiatorOf(actor: { source?: unknown } | undefined | null, hints: TurnInitiatorHints = {}): TurnInitiator {
  const source = typeof actor?.source === "string" ? actor.source : "";
  if (source === "routine" || String(hints.turnId || "").startsWith("routine:")) return "rotina";
  // `system` só é usado hoje pela continuação de job (injectJobContinuation).
  if (source === "system" || String(hints.turnId || "").startsWith("job:")) return "job";
  if (source === "voice" || source === "wake" || hints.voice) return "voz";
  if (source === "user" || source === "queue") return "dono";
  return "desconhecido";
}

/** Último iniciador por (máquina, sessão). Limitado: é um carimbo de auditoria, não um histórico. */
export class TurnInitiatorRegistry {
  private readonly items = new Map<string, { initiator: TurnInitiator; at: number }>();
  constructor(private readonly max = 1000, private readonly now: () => number = () => Date.now()) {}
  private key(runnerId: string, sessionId: string): string { return `${runnerId}\u0000${sessionId}`; }
  set(runnerId: string, sessionId: string, initiator: TurnInitiator): void {
    if (!sessionId) return;
    const key = this.key(runnerId, sessionId);
    this.items.delete(key); // reinsere no fim: o Map vira uma LRU simples
    this.items.set(key, { initiator, at: this.now() });
    while (this.items.size > this.max) { const oldest = this.items.keys().next().value; if (oldest === undefined) break; this.items.delete(oldest); }
  }
  get(runnerId: string, sessionId: string): TurnInitiator {
    return this.items.get(this.key(runnerId, sessionId))?.initiator ?? "desconhecido";
  }
}

/**
 * Linha de auditoria de uma decisão de permissão (modo manual). Pura. Grava SÓ o nome da ferramenta —
 * os argumentos podem carregar conteúdo/segredo — e diz quem decidiu: o dono, ou o próprio Jarvis
 * (tempo esgotado, máquina desconectada, conexão encerrada).
 */
export function permissionAuditDetail(
  p: { sessionId: string; tool: string },
  d: { behavior: "allow" | "deny"; message?: string },
  decidedByOwner: boolean,
  initiator: TurnInitiator,
): string {
  const by = decidedByOwner ? "dono" : `Jarvis (${d.message || "automática"})`;
  return `${d.behavior === "allow" ? "permitiu" : "negou"} ${p.tool || "(ferramenta?)"} sessão=${p.sessionId} decidido_por=${by} iniciador=${initiator}`.slice(0, 400);
}
