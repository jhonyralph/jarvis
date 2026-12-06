import test from "node:test";
import assert from "node:assert/strict";
import { parseVoiceOwnershipCommand } from "./voiceOwnershipCommands.js";

test("parses slash and spoken ownership controls", () => {
  assert.deepEqual(parseVoiceOwnershipCommand("/voice status"), { kind: "status" });
  assert.deepEqual(parseVoiceOwnershipCommand("jarvis voice use desktop:Sala"), { kind: "use", deviceId: "desktop:Sala" });
  assert.deepEqual(parseVoiceOwnershipCommand("/voice failover on"), { kind: "failover", enabled: true });
  assert.deepEqual(parseVoiceOwnershipCommand("jarvis voice prioridade desktop:B 2"), { kind: "priority", deviceId: "desktop:B", position: 2 });
});

test("does not capture ordinary text and fails closed on malformed controls", () => {
  assert.equal(parseVoiceOwnershipCommand("quero falar sobre voice status"), null);
  assert.deepEqual(parseVoiceOwnershipCommand("/voice use caminho inválido"), { kind: "invalid", input: "/voice use caminho inválido" });
  assert.deepEqual(parseVoiceOwnershipCommand("jarvis voice unknown"), { kind: "invalid", input: "jarvis voice unknown" });
});
