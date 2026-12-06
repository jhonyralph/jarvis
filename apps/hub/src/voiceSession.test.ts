import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VOICE_INTERVAL_MINUTES,
  defaultVoicePreferences,
  normalizeVoicePreferences,
  parseVoiceSessionDirective,
  resolveVoiceSessionReference,
  sessionPreferenceKey,
} from "./voiceSession.js";

test("voice management phrases are deterministic and do not become agent turns", () => {
  assert.deepEqual(parseVoiceSessionDirective("Jarvis, vamos falar sobre o deploy"), { kind: "topic", topic: "o deploy" });
  assert.deepEqual(parseVoiceSessionDirective("seja mais detalhado"), { kind: "verbosity", verbosity: "detalhado" });
  assert.deepEqual(parseVoiceSessionDirective("fale somente quando eu pedir"), { kind: "verbosity", verbosity: "silencioso" });
  assert.deepEqual(parseVoiceSessionDirective("me avise a cada 10 minutos sobre a sessão do relatório"), {
    kind: "follow_up", mode: "periodico", enabled: true, intervalMinutes: 10, sessionQuery: "relatorio",
  });
  assert.deepEqual(parseVoiceSessionDirective("me avise quando a sessão do login terminar"), {
    kind: "follow_up", mode: "ao_terminar", enabled: true, sessionQuery: "login",
  });
  assert.deepEqual(parseVoiceSessionDirective("como está a demanda do login"), { kind: "about", query: "login" });
  assert.deepEqual(parseVoiceSessionDirective("manda para a sessão do relatório: atualize o status"), {
    kind: "send", query: "relatorio", text: "atualize o status",
  });
  assert.deepEqual(parseVoiceSessionDirective("qual é a capital do Brasil?"), { kind: "none" });
});

test("follow-up defaults and persisted preference values are bounded", () => {
  assert.equal(defaultVoicePreferences().intervalMinutes, DEFAULT_VOICE_INTERVAL_MINUTES);
  assert.equal(sessionPreferenceKey("remote", "abc"), "remote\u0000abc");
  assert.deepEqual(normalizeVoicePreferences({ verbosity: "invalid", intervalMinutes: 999, sessions: {
    "remote\u0000abc": { onComplete: true, important: "yes", intervalMinutes: 0 },
  } }), {
    verbosity: "essencial", intervalMinutes: 180,
    sessions: { "remote\u0000abc": { onComplete: true, important: false, intervalMinutes: 1 } },
  });
});

test("session reference resolution refuses ambiguous matches", () => {
  const candidates = [
    { runnerId: "local", sessionId: "one", title: "Login", topic: "cliente" },
    { runnerId: "remote", sessionId: "two", title: "Login", topic: "billing" },
    { runnerId: "local", sessionId: "three", title: "Relatório semanal" },
  ];
  assert.equal(resolveVoiceSessionReference("relatório semanal", candidates).candidate?.sessionId, "three");
  const result = resolveVoiceSessionReference("login", candidates);
  assert.equal(result.ambiguous, true);
  assert.equal(result.candidate, undefined);
});
