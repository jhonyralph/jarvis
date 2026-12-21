import { test } from "node:test";
import assert from "node:assert/strict";
import { VOICE_QUESTION_TTL_MS, voiceAnswerRefused, voiceQuestionExpired } from "./voiceConfirm.js";

test("voiceQuestionExpired: vale por 2 minutos; sem horário conta como vencida", () => {
  const at = 1_000_000;
  assert.equal(voiceQuestionExpired(at, at), false);
  assert.equal(voiceQuestionExpired(at, at + VOICE_QUESTION_TTL_MS), false);
  assert.equal(voiceQuestionExpired(at, at + VOICE_QUESTION_TTL_MS + 1), true);
  assert.equal(voiceQuestionExpired(at, at + 5_000, 4_000), true);
  assert.equal(voiceQuestionExpired(undefined, at), true);
  assert.equal(voiceQuestionExpired(Number.NaN, at), true);
});

test("voiceAnswerRefused: só recusa voz desconhecida com pergunta aberta e voz cadastrada", () => {
  const base = { gate: false, enrolled: true, known: false, questionPending: true };
  assert.equal(voiceAnswerRefused(base), true);
  assert.equal(voiceAnswerRefused({ ...base, known: true }), false, "a voz do dono responde");
  assert.equal(voiceAnswerRefused({ ...base, enrolled: false }), false, "sem voz cadastrada ninguém é trancado");
  assert.equal(voiceAnswerRefused({ ...base, questionPending: false }), false, "sem pergunta aberta é uma fala comum");
  assert.equal(voiceAnswerRefused({ ...base, gate: true }), false, "com o portão ligado a recusa já aconteceu antes");
});
