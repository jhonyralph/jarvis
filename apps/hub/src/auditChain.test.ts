import { test } from "node:test";
import assert from "node:assert/strict";
import { lastAuditHash, signAuditEntry, verifyAuditLines } from "./auditChain.js";

const KEY = Buffer.alloc(32, 7);

function chain(n: number, prev = ""): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const s = signAuditEntry({ ts: 1000 + i, event: "send", detail: `linha ${i} — ação` }, prev, KEY);
    out.push(s.line);
    prev = s.h;
  }
  return out;
}

test("signAuditEntry: linha é JSON válido com prev e h no fim", () => {
  const s = signAuditEntry({ ts: 1, event: "claim", userId: undefined }, "", KEY);
  const o = JSON.parse(s.line);
  assert.equal(o.prev, "");
  assert.equal(o.h, s.h);
  assert.equal(Object.keys(o).at(-1), "h");
  assert.equal("userId" in o, false);
});

test("verifyAuditLines: corrente íntegra, com legado antes", () => {
  const lines = ['{"ts":1,"event":"velho"}', ...chain(5)];
  assert.deepEqual(verifyAuditLines(lines, KEY), { ok: true, checked: 5, legacy: 1 });
});

test("verifyAuditLines: aponta edição, remoção, linha sem assinatura e chave errada", () => {
  const lines = chain(5);
  const edited = [...lines]; edited[2] = edited[2].replace("linha 2", "linha X");
  assert.deepEqual(verifyAuditLines(edited, KEY).broken, { index: 2, reason: "assinatura" });
  const removed = lines.filter((_, i) => i !== 2);
  assert.deepEqual(verifyAuditLines(removed, KEY).broken, { index: 2, reason: "sequencia" });
  const injected = [...lines.slice(0, 3), '{"ts":9,"event":"intruso"}', ...lines.slice(3)];
  assert.deepEqual(verifyAuditLines(injected, KEY).broken, { index: 3, reason: "sem_assinatura" });
  assert.deepEqual(verifyAuditLines(lines, Buffer.alloc(32, 8)).broken, { index: 0, reason: "assinatura" });
  assert.deepEqual(verifyAuditLines([...lines, "{quebrada"], KEY).broken, { index: 5, reason: "ilegivel" });
});

test("verifyAuditLines: a primeira linha assinada é âncora (anterior saiu na rotação)", () => {
  const all = chain(6);
  assert.equal(verifyAuditLines(all.slice(3), KEY).ok, true);
});

test("lastAuditHash: pega a última assinada; legado recomeça; ignora linha cortada", () => {
  const lines = chain(3);
  const last = JSON.parse(lines[2]).h;
  assert.equal(lastAuditHash(lines.join("\n") + "\n"), last);
  assert.equal(lastAuditHash("tado\":1}\n" + lines.join("\n")), last);
  assert.equal(lastAuditHash(lines.join("\n") + '\n{"ts":5,"event":"velho"}\n'), "");
  assert.equal(lastAuditHash(""), "");
  // a continuação depois de um reinício segue a corrente
  const next = signAuditEntry({ ts: 2000, event: "send" }, lastAuditHash(lines.join("\n")), KEY);
  assert.equal(verifyAuditLines([...lines, next.line], KEY).ok, true);
});
