/**
 * Corrente de assinaturas do registro de auditoria (~/.jarvis/audit.log) — teardown do OpenUltron, #8.
 *
 * Cada linha nova leva `prev` (a assinatura da linha anterior) e `h` = HMAC-SHA256(chave, linha sem
 * `h`). Apagar, trocar ou inserir uma linha no meio quebra a corrente a partir dali, e a verificação
 * aponta onde. Linhas antigas, de antes da corrente, contam como "legado" e não são cobradas.
 *
 * Limite, dito com franqueza: a chave mora na mesma máquina (~/.jarvis/audit.key, só do usuário).
 * Quem tem a conta do usuário pode reescrever o arquivo inteiro e reassinar. A corrente pega edição
 * à mão, truncamento no meio e ferramentas que mexem no arquivo sem conhecer a chave; não é um
 * cartório externo.
 *
 * Puro: quem chama traz a chave e as linhas. Testes em auditChain.test.ts.
 */
import { createHmac } from "node:crypto";

export function signAuditEntry(entry: Record<string, unknown>, prev: string, key: Buffer): { line: string; h: string } {
  const body = JSON.stringify({ ...entry, prev });
  const h = createHmac("sha256", key).update(body).digest("hex");
  return { line: body.slice(0, -1) + `,"h":"${h}"}`, h };
}

/** Assinatura da última linha assinada de um trecho final do arquivo ("" se não houver). */
export function lastAuditHash(tail: string): string {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (!l) continue;
    try {
      const o = JSON.parse(l);
      if (o && typeof o.h === "string") return o.h;
      return ""; // última linha completa é legado: a corrente recomeça
    } catch { /* linha cortada no começo do trecho: tenta a anterior */ }
  }
  return "";
}

export interface AuditChainReport {
  ok: boolean;
  /** Linhas assinadas conferidas. */
  checked: number;
  /** Linhas sem assinatura (anteriores à corrente). */
  legacy: number;
  /** Primeira quebra: posição (0 = primeira linha lida) e motivo. */
  broken?: { index: number; reason: "assinatura" | "sequencia" | "ilegivel" | "sem_assinatura" };
}

/** Confere a corrente nas linhas dadas, em ordem (a geração rodada `.1` antes da atual). A primeira
 *  linha assinada vale como âncora: a anterior a ela pode ter saído na rotação. */
export function verifyAuditLines(lines: string[], key: Buffer): AuditChainReport {
  let prevH: string | null = null;
  let checked = 0, legacy = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw) continue;
    let o: any;
    try { o = JSON.parse(raw); } catch { return { ok: false, checked, legacy, broken: { index: i, reason: "ilegivel" } }; }
    if (!o || typeof o.h !== "string") {
      if (prevH !== null) return { ok: false, checked, legacy, broken: { index: i, reason: "sem_assinatura" } };
      legacy++;
      continue;
    }
    const { h, ...rest } = o;
    const expected = createHmac("sha256", key).update(JSON.stringify(rest)).digest("hex");
    if (expected !== h) return { ok: false, checked, legacy, broken: { index: i, reason: "assinatura" } };
    if (prevH !== null && rest.prev !== prevH) return { ok: false, checked, legacy, broken: { index: i, reason: "sequencia" } };
    prevH = h;
    checked++;
  }
  return { ok: true, checked, legacy };
}
