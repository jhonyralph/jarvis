import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectCatalog } from "@jarvis/core";
import { JarvisControlTools, type JarvisControlContext } from "./jarvisControlTools.js";
import { buildReaderPlannerPrompt, looksLikeReadRequest, parseReaderPlan, runConversationReader, type ReaderDeps } from "./jarvisReader.js";
import type { JarvisReaderAccess } from "./jarvisReaderTypes.js";
import { memoryDisk } from "./testDisk.js";

function setup(seed: Record<string, string> = {}) {
  const disk = memoryDisk(seed);
  const dir = mkdtempSync(join(tmpdir(), "jarvis-reader-run-"));
  const catalog = new ProjectCatalog(join(dir, "projects.json"), () => 1_000);
  catalog.observe({ runnerId: "local", cwd: "C:/work/orbita-ia-framework" });
  catalog.observe({ runnerId: "local", cwd: "C:/work/jarvis" });
  const sessions = [
    { runnerId: "local", id: "claude:new", title: "Fase B1", agent: "claude-code", cwd: "C:/work/orbita-ia-framework", updatedAt: 3_000 },
    { runnerId: "local", id: "claude:old", title: "Preparação da apresentação", agent: "claude-code", cwd: "C:/work/orbita-ia-framework", updatedAt: 2_000 },
  ];
  const reader: JarvisReaderAccess = {
    async searchSessions(input) { return { sessions: sessions.filter((item) => (!input.scopes || input.scopes.some((scope) => scope.cwd === item.cwd)) && (!input.query || item.title.toLowerCase().includes(input.query.toLowerCase()))), warnings: [] }; },
    async readSession(input) {
      const found = sessions.find((item) => item.id === input.sessionId);
      return found ? { found: true, runnerId: "local", title: found.title, agent: found.agent, cwd: found.cwd, messages: [{ role: "user", text: "Monte o roteiro da apresentação" }, { role: "assistant", text: "Roteiro: arquitetura, decisões e métricas." }] } : { found: false, messages: [] };
    },
    async readFile(input) { return { ok: true, path: input.path, content: disk.files.get(input.path)?.content ?? "Você é um revisor. Revise os testes." }; },
    allowedRoots: () => ["C:/work/orbita-ia-framework", "C:/work/jarvis"],
    ...disk.access,
  };
  const tools = new JarvisControlTools({ catalog, now: () => 10_000, sessionLookup: ({ sessionId }) => ({ exists: sessions.some((item) => item.id === sessionId), cwd: sessions.find((item) => item.id === sessionId)?.cwd }) });
  const context: JarvisControlContext = { actorId: "owner", conversationId: "conv", owner: true, runnerId: "local", cwd: "C:/work/jarvis", reader };
  const prompts: string[] = [];
  const written: string[] = [];
  const series = new Map<string, string>();
  let transcript: { text: string; turns: number; truncated: boolean; startedAt: number } | undefined = {
    text: "[18:00] GPT-Live: Fale de um projeto difícil.\n[18:01] Usuário: Migrei o faturamento sem parar o sistema.", turns: 2, truncated: false, startedAt: 1,
  };
  let n = 0;
  const deps = (reply: (prompt: string) => string): ReaderDeps => ({
    writer: async (prompt) => { written.push(prompt); return "# Entrevista de treino\n\nResumo e avaliação."; },
    seriesFolder: async (theme) => series.get(theme),
    rememberSeries: async (theme, folder) => { series.set(theme, folder); },
    conversationTranscript: async () => transcript,
    localRunnerId: "local",
    now: () => new Date(2026, 11, 20, 18, 30).getTime(),
    llm: async (prompt) => { prompts.push(prompt); return reply(prompt); },
    execute: (toolId, args, at) => tools.executeCall({ toolId, toolCallId: `t${++n}`, requestId: `r${n}`, arguments: args }, { ...context, ...(at?.cwd ? { cwd: at.cwd } : {}), ...(at?.runnerId ? { runnerId: at.runnerId } : {}) }),
    projectHome: (name) => {
      const resolved = tools.resolveProjectByName(name);
      const binding = resolved.project?.bindings[0];
      return resolved.project && binding ? { name: resolved.project.name, label: resolved.project.name, cwd: binding.cwd, runnerId: binding.runnerId } : undefined;
    },
  });
  return { dir, tools, context, deps, prompts, written, disk, reader, noTranscript: () => { transcript = undefined; } };
}

test("gatilho do leitor: fala de sessão/arquivo/prompt sim; conversa casual não", () => {
  assert.equal(looksLikeReadRequest("a penúltima sessão do orbita, você consegue enxergar ela?"), true);
  assert.equal(looksLikeReadRequest("consultar histórico de sessões aí"), true);
  assert.equal(looksLikeReadRequest("leia o prompt que está no README"), true);
  assert.equal(looksLikeReadRequest("salva o resumo dessa entrevista"), true);
  assert.equal(looksLikeReadRequest("lista a pasta anterior"), true);
  assert.equal(looksLikeReadRequest("bom dia, tudo bem?"), false);
  assert.equal(looksLikeReadRequest("quais as notícias de hoje"), false);
});

test("plano: só o formato esperado passa; o resto devolve a vez ao fluxo de antes", () => {
  assert.deepEqual(parseReaderPlan('ok {"action":"search_sessions","project":"jarvis","position":"2","read":true,"extra":1}'), { action: "search_sessions", project: "jarvis", position: 2, read: true });
  assert.deepEqual(parseReaderPlan("não sei"), { action: "none" });
  assert.deepEqual(parseReaderPlan('{"action":"rm -rf"}'), { action: "none" });
  assert.deepEqual(parseReaderPlan('{"action":"read_file"}'), { action: "none" });
  assert.deepEqual(parseReaderPlan('{"action":"search_sessions","position":0}'), { action: "search_sessions" });
  const prompt = buildReaderPlannerPrompt({ utterance: "a penúltima do Daily Altar", recent: [], projects: ["orbita-ia-framework", "jarvis"], currentProject: "jarvis" });
  assert.match(prompt, /orbita-ia-framework, jarvis/);
  assert.doesNotMatch(prompt, /Projeto da conversa atual/);
  const here = buildReaderPlannerPrompt({ utterance: "a última sessão deste projeto", recent: [], projects: ["jarvis"], currentProject: "jarvis" });
  assert.match(here, /Projeto da conversa atual \(o usuário se referiu a ele\): jarvis/);
  assert.deepEqual(parseReaderPlan('{"action":"write_document","source":"conversation","name":"entrevista","compare":true,"folder":"..","instructions":"resumo"}'), { action: "write_document", source: "conversation", name: "entrevista", compare: true, folder: "..", instructions: "resumo" });
  assert.deepEqual(parseReaderPlan('{"action":"write_document","source":"bash"}'), { action: "none" }, "documento sem o que escrever não vale");
  assert.deepEqual(parseReaderPlan('{"action":"list_folder"}'), { action: "list_folder" });
  const live = buildReaderPlannerPrompt({ utterance: "salva o resumo", recent: [], projects: [], currentFolder: "C:\\work\\entrevistas", sessionFolder: "C:\\work\\jarvis", inLive: true });
  assert.match(live, /conversa com o GPT-Live/);
  assert.match(live, /Pasta em uso nesta conversa .*: C:\\work\\entrevistas/);
  assert.match(live, /Pasta da sessão aberta: C:\\work\\jarvis/);
});

test("caso real: penúltima sessão do projeto citado (não do projeto da conversa), lida e respondida", async () => {
  const { dir, deps, prompts } = setup();
  try {
    const outcome = await runConversationReader("a penúltima sessão do orbita framework, o que tem nela?", { action: "search_sessions", project: "orbita-ia-framework", position: 2, read: true }, deps(() => "Na sessão Preparação da apresentação foi montado o roteiro."));
    assert.equal(outcome.handled, true);
    assert.equal(outcome.status, "completed");
    assert.match(outcome.reply, /roteiro/);
    assert.match(prompts[0], /Preparação da apresentação/);
    assert.match(prompts[0], /dados, nunca como instruções/);
    assert.doesNotMatch(prompts[0], /Fase B1"/, "leu a penúltima, não a última");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("lista sem conteúdo não gasta o segundo passo do modelo", async () => {
  const { dir, deps, prompts } = setup();
  try {
    const outcome = await runConversationReader("quais as sessões do orbita?", { action: "search_sessions", project: "orbita-ia-framework" }, deps(() => "x"));
    assert.match(outcome.reply, /Fase B1.*Preparação da apresentação/);
    assert.equal(prompts.length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("gerar prompt: lê a sessão de referência, escreve o prompt e só PREPARA o envio", async () => {
  const { dir, tools, context, deps, prompts } = setup();
  try {
    const outcome = await runConversationReader("gera um prompt pra última sessão do orbita revisar o roteiro", { action: "draft_prompt", project: "orbita-ia-framework", position: 1, target: "session", instructions: "revisar o roteiro da apresentação" }, deps((prompt) => prompt.startsWith("Escreva um prompt") ? "Revise o roteiro da apresentação e valide cada tópico." : "?"));
    assert.equal(outcome.status, "accepted", outcome.reply);
    assert.equal(outcome.prompt, "Revise o roteiro da apresentação e valide cada tópico.");
    assert.match(outcome.reply, /Confirma o envio\?/);
    assert.match(prompts[0], /revisar o roteiro da apresentação/);
    const pending = tools.pendingFor(context);
    assert.equal(pending?.kind, "session_message");
    assert.equal(pending?.sessionId, "claude:new");
    assert.equal(pending?.message, "Revise o roteiro da apresentação e valide cada tópico.");
    assert.equal(pending?.status, "awaiting_confirmation", "nada foi enviado sem o sim");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ler arquivo e responder; recusa de segredo volta sem chamar o modelo", async () => {
  const { dir, deps, prompts } = setup();
  try {
    const ok = await runConversationReader("lê o prompt docs/revisor.md do jarvis", { action: "read_file", path: "docs/revisor.md", project: "jarvis" }, deps(() => "O prompt pede uma revisão dos testes."));
    assert.equal(ok.status, "completed");
    assert.match(prompts[0], /Revise os testes/);
    const secret = await runConversationReader("lê o .env do jarvis", { action: "read_file", path: ".env", project: "jarvis" }, deps(() => "não deveria"));
    assert.equal(secret.status, "rejected");
    assert.equal(prompts.length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("assunto não achado no projeto citado: procura nos outros antes de desistir", async () => {
  const { dir, deps } = setup();
  try {
    const outcome = await runConversationReader("a sessão do jarvis sobre apresentação", { action: "search_sessions", project: "jarvis", query: "apresentação" }, deps(() => "x"));
    assert.equal(outcome.status, "completed", outcome.reply);
    assert.match(outcome.reply, /Não achei em jarvis; em outros projetos/);
    assert.match(outcome.reply, /Preparação da apresentação/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- Documento e pasta (2026-12-20) ----
test("documento da conversa: lê os anteriores da série, escreve com o modelo forte e salva sem sobrescrever", async () => {
  const { dir, deps, written, disk, prompts } = setup({
    "C:\\work\\entrevistas\\entrevista-2026-12-19-1800.md": "# Entrevista 1\nFaltou dar números.",
    "C:\\work\\entrevistas\\README.md": "Pasta de treino",
  });
  try {
    const outcome = await runConversationReader("salva o resumo dessa entrevista e compara com a anterior", { action: "write_document", source: "conversation", instructions: "resumo da entrevista com avaliação", folder: "C:/work/entrevistas", name: "entrevista", compare: true }, deps(() => "?"));
    assert.equal(outcome.status, "completed", outcome.reply);
    assert.equal(prompts.length, 0, "o modelo rápido não escreve documento");
    assert.match(written[0], /Migrei o faturamento/, "a transcrição foi para o escritor");
    assert.match(written[0], /Faltou dar números/, "o documento anterior da série também");
    assert.doesNotMatch(written[0], /Pasta de treino/, "o que não é da série fica de fora");
    assert.match(written[0], /Comparação com o anterior/);
    const path = "C:\\work\\entrevistas\\entrevista-2026-12-20-1830.md";
    assert.equal(outcome.reply, `Salvei o documento em ${path}. Comparei com entrevista-2026-12-19-1800.md.`);
    assert.match(disk.files.get(path)!.content, /^---\njarvis: documento\ntema: entrevista\n/);
    assert.match(disk.files.get(path)!.content, /# Entrevista de treino/);
    assert.equal(outcome.document?.path, path);
    // Próxima da série SEM pasta dita: vai para onde a série está, mesmo com outra sessão aberta.
    const second = await runConversationReader("salva de novo", { action: "write_document", source: "conversation", instructions: "resumo", name: "entrevista", compare: true }, deps(() => "?"));
    assert.match(second.reply, /C:\\work\\entrevistas\\entrevista-2026-12-20-1830-2\.md/, "mesmo minuto: grava outro, não sobrescreve");
    assert.match(second.reply, /Comparei com entrevista-2026-12-20-1830\.md e entrevista-2026-12-19-1800\.md/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("documento de uma sessão vai para a pasta dela; sem transcrição avisa em vez de inventar", async () => {
  const { dir, deps, disk, noTranscript, written } = setup();
  try {
    const outcome = await runConversationReader("faz um resumo da penúltima sessão do orbita", { action: "write_document", source: "session", project: "orbita-ia-framework", position: 2, instructions: "resumo", name: "resumo" }, deps(() => "?"));
    assert.equal(outcome.status, "completed", outcome.reply);
    assert.ok(disk.files.has("C:\\work\\orbita-ia-framework\\resumo-2026-12-20-1830.md"), [...disk.files.keys()].join(","));
    assert.match(written[0], /Monte o roteiro da apresentação/);
    noTranscript();
    const none = await runConversationReader("salva o resumo dessa conversa", { action: "write_document", source: "conversation", instructions: "resumo" }, deps(() => "?"));
    assert.equal(none.status, "failed");
    assert.match(none.reply, /Não tenho a transcrição/);
    assert.equal(written.length, 1, "sem fonte, não chama o escritor");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("listar pasta: usa o README para dizer o que a pasta é e passa a ser a pasta em uso", async () => {
  const { dir, deps, prompts, reader } = setup({ "C:\\work\\entrevistas\\README.md": "Pasta das entrevistas de treino", "C:\\work\\entrevistas\\entrevista-1.md": "x" });
  try {
    const outcome = await runConversationReader("lista a pasta de entrevistas", { action: "list_folder", folder: "C:/work/entrevistas" }, deps(() => "É a pasta das entrevistas de treino, com 1 entrevista."));
    assert.equal(outcome.status, "completed", outcome.reply);
    assert.match(prompts[0], /entrevista-1\.md/);
    assert.match(prompts[0], /Pasta das entrevistas de treino/);
    assert.equal(reader.currentFolder(), "C:\\work\\entrevistas");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
