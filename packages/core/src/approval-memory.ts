/**
 * Aprovação LEMBRADA: "sempre" ou "nunca" para um tipo de pedido (teardown do OpenUltron, item 14).
 *
 * O risco vem desta tabela FIXA, nunca do pedido nem da IA: um texto convincente não pode se declarar
 * inofensivo. Só o que a tabela marca como lembrável aceita "sempre" — e a chave é estreita (tipo +
 * alvo), então dizer "sempre" para criar tarefa no projeto A não vale para o projeto B.
 *
 * E-mail fica de fora de propósito: cada mensagem é lida pelo dono antes de sair.
 */
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./persist.js";

export type ApprovalKind = "task_create" | "routine_background" | "mail_send";
export const APPROVAL_RISK: Readonly<Record<ApprovalKind, "medium" | "high">> = Object.freeze({ task_create: "medium", routine_background: "medium", mail_send: "high" });
export type RememberedDecision = "allow" | "deny";
export interface RememberedApproval { key: string; kind: ApprovalKind; label: string; decision: RememberedDecision; at: number }

const MAX_ENTRIES = 200;

export function isRememberable(kind: string): kind is ApprovalKind {
  return Object.hasOwn(APPROVAL_RISK, kind) && APPROVAL_RISK[kind as ApprovalKind] !== "high";
}

/** Chave do pedido. Os alvos entram por resumo: podem ser caminho ou texto longo (o prompt da rotina). */
export function approvalKey(kind: ApprovalKind, ...target: string[]): string {
  return `${kind}:${createHash("sha256").update(JSON.stringify(target.map((t) => String(t ?? "").trim()))).digest("hex").slice(0, 32)}`;
}

export class ApprovalMemory {
  private readonly file: string;
  private readonly now: () => number;
  private items: RememberedApproval[];
  constructor(opts: { dir?: string; now?: () => number } = {}) {
    this.file = join(opts.dir || join(process.env.JARVIS_HOME || homedir(), ".jarvis", "hub"), "approval-memory.json");
    this.now = opts.now || Date.now;
    const raw = readJson<{ items?: unknown }>(this.file, {});
    // Arquivo editado à mão não ganha poder: linha de tipo não lembrável é descartada na leitura.
    this.items = (Array.isArray(raw?.items) ? raw.items : []).filter((i: any): i is RememberedApproval =>
      !!i && typeof i.key === "string" && isRememberable(i.kind) && i.key.startsWith(i.kind + ":") && (i.decision === "allow" || i.decision === "deny")).slice(-MAX_ENTRIES);
  }
  get(key: string): RememberedDecision | undefined { return this.items.find((i) => i.key === key)?.decision; }
  list(): RememberedApproval[] { return this.items.map((i) => ({ ...i })).sort((a, b) => b.at - a.at); }
  remember(kind: string, key: string, label: string, decision: RememberedDecision): void {
    if (!isRememberable(kind) || !key.startsWith(kind + ":")) throw new Error("este tipo de pedido sempre precisa da sua confirmação");
    this.items = [...this.items.filter((i) => i.key !== key), { key, kind, label: String(label).slice(0, 200), decision, at: this.now() }].slice(-MAX_ENTRIES);
    this.save();
  }
  forget(key: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.key !== key);
    if (this.items.length === before) return false;
    this.save();
    return true;
  }
  private save(): void { writeJsonAtomic(this.file, { version: 1, items: this.items }, { pretty: true }); }
}
