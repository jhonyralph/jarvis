import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInstantCommand, pcCommandSpeaks, sayNow, type PcCommand } from "./pcCommands.js";
import { spokenNumber } from "./speechCommands.js";

const pc = (text: string): PcCommand | null => { const r = parseInstantCommand(text); return r?.kind === "pc" ? r.command : null; };

test("comandos diretos em pt-BR", () => {
  const cases: Array<[string, PcCommand]> = [
    ["Jarvis, aumenta o volume", { action: "volume_up", value: 10 }],
    ["Baixa um pouco o som, por favor.", { action: "volume_down", value: 10 }],
    ["Volume em 40%", { action: "volume_set", value: 40 }],
    ["coloca o volume em quarenta e cinco por cento", { action: "volume_set", value: 45 }],
    ["volume no máximo", { action: "volume_set", value: 100 }],
    ["tira o som", { action: "mute" }],
    ["volta o som", { action: "unmute" }],
    ["Pausa a música", { action: "media_play_pause" }],
    ["próxima música", { action: "media_next" }],
    ["música anterior", { action: "media_previous" }],
    ["trava a tela", { action: "lock" }],
    ["Bloqueia o computador", { action: "lock" }],
    ["abre o Spotify", { action: "open_app", app: "spotify" }],
    ["Abra o Visual Studio Code pra mim", { action: "open_app", app: "visual studio code" }],
  ];
  for (const [text, command] of cases) assert.deepEqual(pc(text), command, text);
  assert.equal(parseInstantCommand("Que horas são?")?.kind, "time");
  assert.equal(parseInstantCommand("que dia é hoje")?.kind, "date");
});

test("pedido composto, ambíguo ou de trabalho vai inteiro para a IA", () => {
  for (const text of [
    "abre o Spotify e baixa o volume", "aumenta o volume do vídeo da apresentação", "abre a sessão do login", "abre o arquivo index.ts",
    "abre um PR com isso", "trava o deploy", "volume em 300", "volume em algum lugar", "que horas são em Tóquio", "próxima", "pausa", "para",
    "abre a tela de configurações", "abre o projeto da Ana", "inicia o servidor do projeto para eu testar", "",
  ]) assert.equal(parseInstantCommand(text), null, text);
});

test("'no computador' marca que a frase nomeou o PC (pedido vindo do celular)", () => {
  const named = parseInstantCommand("aumenta o volume no computador");
  assert.deepEqual(named, { kind: "pc", command: { action: "volume_up", value: 10 }, namesPc: true });
  assert.equal((parseInstantCommand("trava o computador") as any).namesPc, true);
  assert.equal((parseInstantCommand("trava a tela") as any).namesPc, false);
  assert.deepEqual(pc("abre o spotify no pc"), { action: "open_app", app: "spotify" });
});

test("hora, data e números falados", () => {
  assert.equal(sayNow("time", new Date(2026, 11, 21, 14, 5)), "São 14 horas e 5 minutos.");
  assert.equal(sayNow("time", new Date(2026, 11, 21, 1, 0)), "É 1 hora em ponto.");
  assert.match(sayNow("date", new Date(2026, 11, 21)), /segunda-feira, 21 de dezembro/);
  assert.deepEqual(["7", "vinte e cinco", "cem", "vinte e vinte", "constructor", "x"].map(spokenNumber), [7, 25, 100, undefined, undefined, undefined]);
  assert.deepEqual([pcCommandSpeaks({ action: "media_next" }, true), pcCommandSpeaks({ action: "media_next" }, false)], [false, true]);
});
