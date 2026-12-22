import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApprovalMemory, approvalKey, isRememberable } from "./approval-memory.js";

test("lembra por alvo, sobrevive ao reinício e pode ser esquecida", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-approval-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = approvalKey("task_create", "c:/a", "repo"), b = approvalKey("task_create", "c:/b", "repo");
  assert.notEqual(a, b);
  new ApprovalMemory({ dir }).remember("task_create", a, "Criar tarefa em A", "allow");
  const again = new ApprovalMemory({ dir });
  assert.deepEqual([again.get(a), again.get(b)], ["allow", undefined]);
  again.remember("task_create", a, "Criar tarefa em A", "deny");
  assert.deepEqual(again.list().map((i) => i.decision), ["deny"]);
  assert.equal(again.forget(a), true);
  assert.equal(new ApprovalMemory({ dir }).get(a), undefined);
});

test("risco vem da tabela: e-mail e tipo desconhecido nunca são lembrados, nem por arquivo editado", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-approval-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(["task_create", "routine_background", "mail_send", "toString", "risk"].map(isRememberable), [true, true, false, false, false]);
  const key = approvalKey("mail_send", "ana@firma.com");
  assert.throws(() => new ApprovalMemory({ dir }).remember("mail_send", key, "x", "allow"), /sempre precisa/);
  writeFileSync(join(dir, "approval-memory.json"), JSON.stringify({ items: [{ key, kind: "mail_send", decision: "allow", label: "x", at: 1 }, { key, kind: "task_create", decision: "allow", label: "x", at: 1 }] }));
  assert.equal(new ApprovalMemory({ dir }).get(key), undefined);
});
