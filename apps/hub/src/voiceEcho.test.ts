import { test } from "node:test";
import assert from "node:assert/strict";
import { VoiceEcho, echoCoverage, echoWords, parseVoiceEchoMode } from "./voiceEcho.js";

const REPLY = "Pronto, abri o relatório final de dezembro e deixei um resumo na sessão de vendas.";

test("echoWords: minúsculas, sem acento e sem pontuação", () => {
  assert.deepEqual(echoWords("Relatório, FINAL!  de São Paulo"), ["relatorio", "final", "de", "sao", "paulo"]);
  assert.deepEqual(echoWords(""), []);
});

test("echoCoverage: conta só trechos longos o bastante, na mesma ordem", () => {
  const spoken = echoWords("um dois tres quatro cinco seis");
  assert.equal(echoCoverage(echoWords("um dois tres quatro"), spoken, 4), 1);
  assert.equal(echoCoverage(echoWords("um dois tres"), spoken, 4), 0, "trecho curto não conta");
  assert.equal(echoCoverage(echoWords("quatro tres dois um"), spoken, 2), 0, "fora de ordem não conta");
  assert.equal(echoCoverage(echoWords("x um dois tres quatro y"), spoken, 4), 4 / 6);
});

test("VoiceEcho: a própria fala captada pelo microfone é eco", () => {
  const e = new VoiceEcho();
  e.spoke(REPLY, 1_000, 5_000);
  const v = e.check("pronto abri o relatorio final de dezembro e deixei um resumo", 4_000);
  assert.equal(v.echo, true);
  assert.equal(v.coverage, 1);
});

test("VoiceEcho: fala do dono que só aproveita parte da resposta passa", () => {
  const e = new VoiceEcho();
  e.spoke(REPLY, 1_000, 5_000);
  assert.equal(e.check("abre o relatório final de dezembro e manda para o financeiro", 7_000).echo, false);
  assert.equal(e.check("sim", 2_000).echo, false, "resposta curta nunca é filtrada");
  assert.equal(e.check("pronto abri o relatório", 2_000).echo, false, "menos palavras que o mínimo");
});

test("VoiceEcho: só vale enquanto tocou e um pouco depois", () => {
  const e = new VoiceEcho({ tailMs: 2_000 });
  e.spoke(REPLY, 10_000, 3_000);
  const heard = "abri o relatório final de dezembro e deixei um resumo na sessão";
  assert.equal(e.check(heard, 9_000).echo, false, "antes de tocar");
  assert.equal(e.check(heard, 14_500).echo, true, "dentro da folga");
  assert.equal(e.check(heard, 15_001).echo, false, "depois da folga");
  assert.equal(e.check(heard, 14_000).echo, false, "a entrada vencida já saiu da memória");
});

test("parseVoiceEchoMode: padrão é filtrar; shadow só registra; off desliga", () => {
  assert.equal(parseVoiceEchoMode(undefined), "enforce");
  assert.equal(parseVoiceEchoMode("shadow"), "shadow");
  assert.equal(parseVoiceEchoMode("LOG"), "shadow");
  assert.equal(parseVoiceEchoMode("off"), "off");
  assert.equal(parseVoiceEchoMode("0"), "off");
});
