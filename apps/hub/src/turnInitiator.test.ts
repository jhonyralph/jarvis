import { test } from "node:test";
import assert from "node:assert/strict";
import { turnInitiatorOf, TurnInitiatorRegistry, permissionAuditDetail } from "./turnInitiator.js";

test("turnInitiatorOf separa 'eu pedi' de 'rodou sozinho'", () => {
  assert.equal(turnInitiatorOf({ source: "user" }), "dono");
  assert.equal(turnInitiatorOf({ source: "queue" }), "dono", "mensagem do dono que esperou na fila");
  assert.equal(turnInitiatorOf({ source: "queue" }, { voice: true }), "voz", "fala que esperou na fila");
  assert.equal(turnInitiatorOf({ source: "voice" }), "voz");
  assert.equal(turnInitiatorOf({ source: "routine" }), "rotina");
  assert.equal(turnInitiatorOf({ source: "user" }, { turnId: "routine:abc:1" }), "rotina", "\"Rodar agora\" ainda é a rotina");
  assert.equal(turnInitiatorOf({ source: "system" }), "job");
  assert.equal(turnInitiatorOf({ source: "queue" }, { turnId: "job:42" }), "job");
  assert.equal(turnInitiatorOf(undefined), "desconhecido");
  assert.equal(turnInitiatorOf({ source: 7 }), "desconhecido");
});

test("TurnInitiatorRegistry: por máquina+sessão, o último vence, e tem teto", () => {
  const reg = new TurnInitiatorRegistry(2);
  reg.set("local", "s1", "dono");
  reg.set("pc-2", "s1", "rotina");
  assert.equal(reg.get("local", "s1"), "dono");
  assert.equal(reg.get("pc-2", "s1"), "rotina", "a mesma sessão em outra máquina é outra chave");
  reg.set("local", "s1", "job");
  assert.equal(reg.get("local", "s1"), "job");
  reg.set("local", "s3", "voz"); // estoura o teto: sai o mais antigo (pc-2/s1)
  assert.equal(reg.get("pc-2", "s1"), "desconhecido");
  assert.equal(reg.get("local", "s1"), "job");
  reg.set("local", "", "dono");
  assert.equal(reg.get("local", ""), "desconhecido", "sessão vazia não é registrada");
});

test("permissionAuditDetail: diz quem decidiu e quem iniciou, sem os argumentos da ferramenta", () => {
  assert.equal(
    permissionAuditDetail({ sessionId: "s1", tool: "Bash" }, { behavior: "allow" }, true, "dono"),
    "permitiu Bash sessão=s1 decidido_por=dono iniciador=dono",
  );
  assert.equal(
    permissionAuditDetail({ sessionId: "routine-ab", tool: "mcp__gmail__send" }, { behavior: "deny", message: "Tempo esgotado — negado por segurança" }, false, "rotina"),
    "negou mcp__gmail__send sessão=routine-ab decidido_por=Jarvis (Tempo esgotado — negado por segurança) iniciador=rotina",
  );
  assert.match(permissionAuditDetail({ sessionId: "s", tool: "" }, { behavior: "deny" }, false, "desconhecido"), /negou \(ferramenta\?\) .*Jarvis \(automática\)/);
  assert.equal(permissionAuditDetail({ sessionId: "x".repeat(600), tool: "T" }, { behavior: "allow" }, true, "dono").length, 400);
});
