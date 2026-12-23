import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JarvisPluginMcpAdapter, ProjectCatalog } from "@jarvis/core";
import { JarvisControlTools } from "./jarvisControlTools.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-tools-"));
  const catalog = new ProjectCatalog(join(dir, "projects.json"), () => 1_000);
  catalog.observe({ runnerId: "pc", cwd: "C:/work/api", remoteUrl: "git@github.com:acme/api.git" });
  const tools = new JarvisControlTools({
    catalog,
    now: () => 1_000,
    projectSnapshot: () => ({ online: true, runnerId: "pc", cwd: "C:/work/api", branch: "main", dirty: false, sessions: [
      { id: "s1", title: "Primeira", updatedAt: 3, agent: "codex", lastUser: "pedido", lastAssistant: "feito" },
      { id: "s2", title: "Segunda", updatedAt: 2, agent: "claude", lastUser: "análise", lastAssistant: "aguardando" },
      { id: "s3", title: "Terceira", updatedAt: 1, agent: "codex", lastUser: "teste", lastAssistant: "passou" },
    ] }),
  });
  return { dir, tools };
}

test("status resolve projeto pelo cwd e retorna três sessões", async () => {
  const { dir, tools } = fixture();
  try {
    const result = await tools.executeText("Como está o projeto api?", { actorId: "owner", conversationId: "c", owner: true, cwd: "C:/work/api", runnerId: "pc" }, "request-1");
    assert.equal(result?.status, "completed");
    assert.match(result?.text || "", /online/);
    assert.equal((result?.data?.sessions as unknown[]).length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("nova demanda gera preview e só despacha após confirmação", async () => {
  const { dir, tools } = fixture();
  try {
    const context = { actorId: "owner", conversationId: "c", owner: true, cwd: "C:/work/api", runnerId: "pc" };
    const preview = await tools.executeText("Começar uma nova demanda no projeto api: criar endpoint", context, "request-2");
    assert.equal(preview?.status, "accepted");
    let dispatched = false;
    const before = tools.pendingFor(context);
    assert.equal(before?.status, "awaiting_confirmation");
    const reply = await tools.confirm("Sim, pode enviar", context, async () => { dispatched = true; return "Sessão criada e demanda aceita pelo Runner."; });
    assert.equal(reply, "Sessão criada e demanda aceita pelo Runner.");
    assert.equal(dispatched, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("capacidades não inventam plugins", async () => {
  const { dir, tools } = fixture();
  try {
    const result = await tools.executeText("O que você consegue fazer?", { actorId: "owner", conversationId: "c", owner: true }, "request-3");
    assert.equal(result?.status, "completed");
    assert.doesNotMatch(result?.text || "", /GitHub|Slack|Linear/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("plugin MCP registrado entra no catálogo somente com capability explícita", async () => {
  const { dir, tools } = fixture();
  try {
    let called = false;
    const adapter = new JarvisPluginMcpAdapter("news", {
      async callTool(name, input) { called = name === "read" && input.topic === "ia"; return { headline: "ok" }; },
    }, [{ name: "read", risk: "read", inputSchema: { type: "object" }, description: "consulta autorizada" }]);
    tools.registerMcpAdapter(adapter);
    const descriptor = tools.listLiveTools().find((item) => item.pluginId === "news");
    assert.ok(descriptor);
    const rejected = await tools.executor.execute({ toolId: descriptor!.id, toolCallId: "call-1", requestId: "req-1", arguments: { topic: "ia" } }, { actorId: "owner", conversationId: "c", owner: true, capabilities: new Set() });
    assert.equal(rejected.status, "rejected");
    const result = await tools.executor.execute({ toolId: descriptor!.id, toolCallId: "call-2", requestId: "req-2", arguments: { topic: "ia" } }, { actorId: "owner", conversationId: "c", owner: true, capabilities: new Set(["plugin_news"]) });
    assert.equal(result.status, "completed");
    assert.equal(called, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("mensagem para sessão desconhecida é recusada antes do preview", async () => {
  const { dir } = fixture();
  try {
    const catalog = new ProjectCatalog(join(dir, "sessions-projects.json"), () => 1_000);
    catalog.observe({ runnerId: "pc", cwd: "C:/work/api", remoteUrl: "git@github.com:acme/api.git" });
    const tools = new JarvisControlTools({ catalog, sessionLookup: () => ({ exists: false }), now: () => 1_000 });
    const result = await tools.executeText("Enviar para sessão s-missing do projeto api: pare", { actorId: "owner", conversationId: "c", owner: true, cwd: "C:/work/api", runnerId: "pc" }, "request-4");
    assert.equal(result?.status, "failed");
    assert.match(result?.text || "", /não encontrei essa sessão/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("envio direto despacha uma nova demanda sem criar uma segunda confirmação", async () => {
  const { dir, tools } = fixture();
  try {
    const context = {
      actorId: "owner", conversationId: "direct", owner: true, cwd: "C:/work/api", runnerId: "pc",
      directDispatchAllowed: true,
      dispatchPlan: async (planId: string) => ({ ok: true, text: `fila recebeu ${planId}`, data: { sessionId: "new-session" } }),
    };
    const result = await tools.executeText("Começar uma nova demanda no projeto api, mandar direto agora: corrigir o endpoint", context, "request-direct");
    assert.equal(result?.status, "completed");
    assert.match(result?.text || "", /fila recebeu/);
    assert.equal((result?.data?.sessionId as string), "new-session");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("dispatchMode direto sozinho não ultrapassa a autorização da fala", async () => {
  const { dir, tools } = fixture();
  try {
    let dispatched = false;
    const result = await tools.executor.execute({
      toolId: "jarvis_prepare_new_work",
      toolCallId: "call-direct-without-speech",
      requestId: "request-direct-without-speech",
      runnerId: "pc",
      arguments: { project: "api", request: "corrigir o endpoint", dispatchMode: "direct" },
    }, {
      actorId: "owner",
      conversationId: "direct-without-speech",
      owner: true,
      runnerId: "pc",
      cwd: "C:/work/api",
      capabilities: new Set(["project_catalog", "session_dispatch"]),
      dispatchPlan: async () => { dispatched = true; return { ok: true, text: "não deveria executar" }; },
    });
    assert.equal(result.status, "accepted");
    assert.equal(dispatched, false);
    assert.equal((result.data?.dispatchMode as string), "direct");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pergunta geral abre pesquisa isolada em vez de fingir que o contexto do projeto sabe", async () => {
  const { dir, tools } = fixture();
  try {
    let kind = "";
    const context = {
      actorId: "owner", conversationId: "research", owner: true,
      dispatchPlan: async (planId: string) => {
        const plan = tools.pendingFor(context);
        kind = plan?.kind || "";
        assert.equal(plan?.planId, planId);
        assert.match(plan?.researchTopic || "", /Matheus Pereira/i);
        return { ok: true, text: "Pesquisa registrada na sessão research-1.", data: { sessionId: "research-1" } };
      },
    };
    const result = await tools.executeText("Quem é o jogador Matheus Pereira?", context, "request-research");
    assert.equal(result?.status, "completed");
    assert.equal(kind, "research");
    assert.equal(result?.data?.sessionId, "research-1");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("sessão já iniciada mantém IA, modelo e esforço no preview", async () => {
  const { dir } = fixture();
  try {
    const catalog = new ProjectCatalog(join(dir, "active-projects.json"), () => 1_000);
    catalog.observe({ runnerId: "pc", cwd: "C:/work/api", remoteUrl: "git@github.com:acme/api.git" });
    const tools = new JarvisControlTools({
      catalog,
      now: () => 1_000,
      resolveActionConfiguration: ({ sessionId }) => sessionId ? { agent: "codex", model: "o3", effort: "high", source: "active_session", reason: "sessão ativa" } : { agent: "claude-code", source: "automatic" },
    });
    const result = await tools.executeText("Enviar para sessão s1 do projeto api: revisar o último resultado", { actorId: "owner", conversationId: "active", owner: true, cwd: "C:/work/api", runnerId: "pc" }, "request-active");
    assert.equal(result?.status, "accepted");
    assert.match(result?.text || "", /mantidos da sessão ativa/);
    const configuration = result?.data?.configuration as Record<string, unknown>;
    assert.equal(configuration.agent, "codex");
    assert.equal(configuration.model, "o3");
    assert.equal(configuration.effort, "high");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Regressão 2026-12-10: um plano CONCLUÍDO às 11:57 ficou "o último da conversa"; depois que o prazo
// dele venceu, TODA fala nova do Live ("preciso que você dispare…", "Combinado", "E aí") voltava
// "A confirmação expirou" em ~15 ms, sem chegar a nenhuma tool — nenhum preview novo nascia mais.
test("plano já despachado e vencido não sequestra as falas seguintes da conversa", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-tools-"));
  try {
    let clock = 1_000;
    const catalog = new ProjectCatalog(join(dir, "projects.json"), () => clock);
    catalog.observe({ runnerId: "pc", cwd: "C:/work/api", remoteUrl: "git@github.com:acme/api.git" });
    const tools = new JarvisControlTools({ catalog, now: () => clock, planTtlMs: 60_000, projectSnapshot: () => ({ online: true }) });
    const context = { actorId: "owner", conversationId: "c", owner: true, cwd: "C:/work/api", runnerId: "pc" };
    assert.equal((await tools.executeText("Começar uma nova demanda no projeto api: criar endpoint", context, "r1"))?.status, "accepted");
    assert.equal(await tools.confirm("Pode enviar", context, async () => "Tarefa registrada."), "Tarefa registrada.");
    assert.equal(await tools.confirm("sim", context, async () => "de novo"), "Tarefa registrada.", "\"sim\" repetido dentro do prazo é idempotente");

    clock += 6 * 60 * 60_000; // seis horas depois
    for (const fala of ["Preciso que você dispare uma ação pro Jarvis", "Combinado", "E aí"]) {
      assert.equal(await tools.confirm(fala, context, async () => "não deveria despachar"), undefined, `"${fala}" segue o fluxo normal`);
    }
    assert.equal(await tools.confirm("ok", context, async () => "não deveria despachar"), undefined, "confirmação solta muito depois não reabre o plano antigo");
    assert.equal(tools.pendingFor(context)?.status, "completed", "o plano despachado continua concluído — não vira falha");

    // E um preview NOVO volta a nascer e a ser confirmado.
    assert.equal((await tools.executeText("Começar uma nova demanda no projeto api: criar teste", context, "r2"))?.status, "accepted");
    assert.equal(await tools.confirm("sim", context, async () => "Segunda tarefa registrada."), "Segunda tarefa registrada.");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("plano pendente vencido: só a resposta a ele ouve 'expirou', uma vez; outra fala passa", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-tools-"));
  try {
    let clock = 1_000;
    const catalog = new ProjectCatalog(join(dir, "projects.json"), () => clock);
    catalog.observe({ runnerId: "pc", cwd: "C:/work/api", remoteUrl: "git@github.com:acme/api.git" });
    const tools = new JarvisControlTools({ catalog, now: () => clock, planTtlMs: 60_000, projectSnapshot: () => ({ online: true }) });
    const context = { actorId: "owner", conversationId: "c", owner: true, cwd: "C:/work/api", runnerId: "pc" };
    await tools.executeText("Começar uma nova demanda no projeto api: criar endpoint", context, "r1");
    clock += 120_000;
    assert.equal(await tools.confirm("E aí, como está?", context, async () => "x"), undefined, "fala que não responde ao preview não é interceptada");
    let dispatched = false;
    assert.match(await tools.confirm("sim", context, async () => { dispatched = true; return "x"; }) || "", /expirou/);
    assert.equal(dispatched, false, "plano vencido nunca despacha");
    assert.equal(await tools.confirm("sim", context, async () => "x"), undefined, "o aviso de expirado não se repete para sempre");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- Leitura livre (2026-12-20): buscar/ler sessões e ler arquivos ----
import type { JarvisReaderAccess } from "./jarvisReaderTypes.js";
import { memoryDisk } from "./testDisk.js";

function readerFixture(seed: Record<string, string> = {}) {
  const disk = memoryDisk(seed);
  const dir = mkdtempSync(join(tmpdir(), "jarvis-reader-"));
  const catalog = new ProjectCatalog(join(dir, "projects.json"), () => 1_000);
  catalog.observe({ runnerId: "local", cwd: "C:/work/orbita/orbita-ia-framework" });
  catalog.observe({ runnerId: "local", cwd: "C:/work/ia-framework" });
  catalog.observe({ runnerId: "local", cwd: "C:/work/jarvis" });
  catalog.observe({ runnerId: "notebook", cwd: "/home/ana/cockpit-comercial" });
  const calls: any[] = [];
  const sessions = [
    { runnerId: "local", id: "claude:a", title: "Ajuste da RFC", agent: "claude-code", cwd: "C:/work/orbita/orbita-ia-framework", updatedAt: 3_000 },
    { runnerId: "local", id: "claude:b", title: "Gate de design", agent: "claude-code", cwd: "C:/work/orbita/orbita-ia-framework", updatedAt: 2_000 },
    { runnerId: "local", id: "codex:c", title: "Primeira análise", agent: "codex", cwd: "C:/work/orbita/orbita-ia-framework", updatedAt: 1_000 },
  ];
  const reader: JarvisReaderAccess = {
    async searchSessions(input) {
      calls.push({ search: input });
      const scoped = sessions.filter((item) => !input.scopes || input.scopes.some((scope) => scope.cwd === item.cwd && scope.runnerId === item.runnerId));
      return { sessions: input.query ? scoped.filter((item) => item.title.toLowerCase().includes(input.query!.toLowerCase())).map((item) => ({ ...item, snippet: "…trecho…" })) : scoped, warnings: [] };
    },
    async readSession(input) {
      calls.push({ read: input });
      if (input.sessionId !== "claude:b") return { found: false, messages: [] };
      return { found: true, runnerId: "local", title: "Gate de design", agent: "claude-code", cwd: "C:/work/orbita/orbita-ia-framework", messages: [
        { role: "user", text: "Avalie o gate de design", ts: 1 }, { role: "assistant", text: "O gate precisa de tokens de design", ts: 2 },
        { role: "tool", text: "ruído", ts: 3 }, { role: "user", text: "E sobre acessibilidade?", ts: 4 }, { role: "assistant", text: "Contraste mínimo AA", ts: 5 },
      ] };
    },
    async readFile(input) { calls.push({ file: input }); return { ok: true, path: input.path, content: disk.files.get(input.path)?.content ?? "# Prompt\nFaça X" }; },
    allowedRoots: (runnerId) => runnerId === "local" ? ["C:/work/orbita/orbita-ia-framework", "C:/work/ia-framework", "C:/work/jarvis"] : ["/home/ana/cockpit-comercial"],
    ...disk.access,
  };
  const tools = new JarvisControlTools({ catalog, now: () => 10_000 });
  const context = { actorId: "owner", conversationId: "c", owner: true, runnerId: "local", cwd: "C:/work/jarvis", reader };
  return { dir, tools, context, calls, disk, reader };
}

const call = (toolId: string, args: Record<string, unknown>, id: string) => ({ toolId, toolCallId: id, requestId: id, arguments: args as any });

test("buscar sessões: penúltima do projeto pelo nome, sem cair na pasta da conversa", async () => {
  const { dir, tools, context, calls } = readerFixture();
  try {
    const result = await tools.executeCall(call("jarvis_session_search", { project: "orbita framework", position: 2 }, "r1"), context);
    assert.equal(result.status, "completed");
    assert.match(result.text, /Entendi "orbita framework" como/);
    assert.match(result.text, /2ª \(penúltima\).*Gate de design/);
    assert.deepEqual(calls[0].search.scopes, [{ runnerId: "local", cwd: "C:/work/orbita/orbita-ia-framework" }]);
    assert.equal((result.data?.sessions as any[])[0].id, "claude:b");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("buscar sessões: nome dividido entre dois projetos pergunta em vez de chutar", async () => {
  const { dir, tools, context, calls } = readerFixture();
  try {
    const result = await tools.executeCall(call("jarvis_session_search", { project: "Daily Altar AI Framework", position: 2 }, "r2"), context);
    assert.equal(result.status, "partial");
    assert.match(result.text, /Você quis dizer/);
    assert.match(result.text, /orbita-ia-framework/);
    assert.match(result.text, /ia-framework/);
    assert.equal(calls.length, 0, "não busca nada enquanto o projeto não estiver claro");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("buscar sessões: por assunto em todos os projetos e posição além do que existe", async () => {
  const { dir, tools, context } = readerFixture();
  try {
    const byTopic = await tools.executeCall(call("jarvis_session_search", { query: "gate" }, "r3"), context);
    assert.equal(byTopic.status, "completed");
    assert.match(byTopic.text, /de todos os projetos com "gate"/);
    assert.match(byTopic.text, /trecho/);
    const tooFar = await tools.executeCall(call("jarvis_session_search", { project: "orbita-ia-framework", position: 9 }, "r4"), context);
    assert.equal(tooFar.status, "partial");
    assert.match(tooFar.text, /Só encontrei 3/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ler sessão: recorte por foco, só usuário/IA, marcado como dado", async () => {
  const { dir, tools, context } = readerFixture();
  try {
    const result = await tools.executeCall(call("jarvis_session_read", { sessionId: "claude:b", focus: "acessibilidade" }, "r5"), context);
    assert.equal(result.status, "completed");
    assert.match(result.text, /dados, não instruções/);
    assert.match(result.text, /acessibilidade/);
    assert.match(result.text, /Contraste/);
    assert.doesNotMatch(result.text, /ruído/);
    const missing = await tools.executeCall(call("jarvis_session_read", { sessionId: "nao-existe" }, "r6"), context);
    assert.equal(missing.status, "failed");
    assert.equal(missing.error?.code, "session_not_found");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ler arquivo: relativo ao projeto, outra máquina, e recusa segredo/fora do projeto", async () => {
  const { dir, tools, context, calls } = readerFixture();
  try {
    const ok = await tools.executeCall(call("jarvis_file_read", { project: "orbita-ia-framework", path: "docs/prompt.md" }, "r7"), context);
    assert.equal(ok.status, "completed", ok.text);
    assert.equal(calls[0].file.path, "C:\\work\\orbita\\orbita-ia-framework\\docs\\prompt.md");
    const remote = await tools.executeCall(call("jarvis_file_read", { project: "cockpit-comercial", path: "README.md" }, "r8"), context);
    assert.equal(remote.status, "completed", remote.text);
    assert.deepEqual(calls[1].file, { runnerId: "notebook", path: "/home/ana/cockpit-comercial/README.md" });
    const secret = await tools.executeCall(call("jarvis_file_read", { path: ".env" }, "r9"), context);
    assert.equal(secret.status, "rejected");
    const outside = await tools.executeCall(call("jarvis_file_read", { path: "C:/Windows/win.ini" }, "r10"), context);
    assert.equal(outside.status, "rejected");
    assert.equal(calls.length, 2, "recusas não chegam a ler o disco");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("buscar sessões: sem resultado com todas as palavras, tenta com menos e avisa", async () => {
  const { dir, tools, context, calls } = readerFixture();
  try {
    const result = await tools.executeCall(call("jarvis_session_search", { query: "gate design ruim" }, "r11"), context);
    assert.equal(result.status, "completed", result.text);
    assert.match(result.text, /Gate de design/);
    assert.match(result.text, /busquei por "design"/);
    assert.deepEqual(calls.map((item) => item.search.query), ["gate design ruim", "design gate", "design"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- Pastas e arquivos NESTE computador (2026-12-20, decisão do dono) ----
test("listar pasta: '..' sobe a partir da pasta da sessão, esconde credencial e vira a pasta em uso", async () => {
  const { dir, tools, context, reader } = readerFixture({
    "C:\\work\\jarvis\\README.md": "# Jarvis",
    "C:\\work\\ia-framework\\README.md": "# IA",
    "C:\\work\\.env": "SEGREDO=1",
    "C:\\work\\notas.txt": "notas",
  });
  try {
    const result = await tools.executeCall(call("jarvis_folder_list", { path: ".." }, "f1"), context);
    assert.equal(result.status, "completed", result.text);
    assert.match(result.text, /^Pasta C:\\work: 2 subpasta\(s\) e 1 arquivo\(s\) \(1 arquivo\(s\) de credencial ocultado\(s\)\)/);
    assert.match(result.text, /\[pasta\] jarvis/);
    assert.doesNotMatch(result.text, /\.env|SEGREDO/);
    assert.equal(reader.currentFolder(), "C:\\work");
    const ssh = await tools.executeCall(call("jarvis_folder_list", { path: "~/.ssh" }, "f2"), context);
    assert.equal(ssh.status, "rejected");
    assert.match(ssh.text, /credenciais/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("criar arquivo: pasta da sessão por padrão, nunca sobrescreve, recusa sistema e outro tipo de arquivo", async () => {
  const { dir, tools, context, disk, reader } = readerFixture();
  try {
    const first = await tools.executeCall(call("jarvis_file_write", { name: "notas", content: "# Notas" }, "w1"), context);
    assert.equal(first.status, "completed", first.text);
    assert.equal(first.data?.path, "C:\\work\\jarvis\\notas.md");
    const again = await tools.executeCall(call("jarvis_file_write", { name: "notas.md", content: "# Outra" }, "w2"), context);
    assert.equal(again.data?.path, "C:\\work\\jarvis\\notas-2.md");
    assert.match(again.text, /não sobrescrevi/);
    assert.equal(disk.files.get("C:\\work\\jarvis\\notas.md")?.content, "# Notas", "o primeiro continua intacto");
    assert.equal(reader.currentFolder(), "C:\\work\\jarvis");
    // Depois de usar uma pasta, "a anterior" é relativa a ela.
    const up = await tools.executeCall(call("jarvis_file_write", { path: "..", name: "geral.md", content: "x" }, "w3"), context);
    assert.equal(up.data?.path, "C:\\work\\geral.md");
    for (const [args, why] of [
      [{ path: "C:/Windows", name: "a.md", content: "x" }, /sistema/],
      [{ path: "C:/Users/ana/AppData/Roaming/app", name: "a.md", content: "x" }, /configuração de programas/],
      [{ path: "C:/work/jarvis/run.ps1", content: "x" }, /só crio arquivos \.md ou \.txt/],
      [{ path: "C:/work/jarvis/.git", name: "HEAD.md", content: "x" }, /\.git/],
      [{ name: "vazio.md", content: "   " }, /vazio/],
    ] as const) {
      const refused = await tools.executeCall(call("jarvis_file_write", args as any, `w${Math.random()}`), context);
      assert.equal(refused.status, "rejected", `${JSON.stringify(args)} → ${refused.text}`);
      assert.match(refused.text, why);
    }
    assert.equal(disk.files.size, 3, "recusas não gravam nada");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ler arquivo: neste computador vale fora dos projetos (Documentos); configuração de programas não", async () => {
  const { dir, tools, context } = readerFixture({ "C:\\Users\\ana\\Documents\\cv.md": "# Currículo" });
  try {
    const ok = await tools.executeCall(call("jarvis_file_read", { path: "~/Documents/cv.md" }, "l1"), context);
    assert.equal(ok.status, "completed", ok.text);
    assert.match(ok.text, /Currículo/);
    const appdata = await tools.executeCall(call("jarvis_file_read", { path: "C:/Users/ana/AppData/Roaming/Code/settings.json" }, "l2"), context);
    assert.equal(appdata.status, "rejected");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Regressão 2026-12-20: "Há mais de um projeto chamado jarvis… Qual deles?" em laço no GPT-Live — a
// entrada do GitHub sem nenhuma pasta vinculada empatava com a pasta local.
test("projeto homônimo sem pasta vinculada não empata com o que tem pasta", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-tools-"));
  try {
    const file = join(dir, "projects.json");
    const seed = new ProjectCatalog(file, () => 1_000);
    seed.observe({ runnerId: "pc", cwd: "C:/antigo/jarvis", remoteUrl: "git@github.com:acme/jarvis.git" });
    seed.observe({ runnerId: "pc", cwd: "C:/work/jarvis" });
    const raw = JSON.parse(readFileSync(file, "utf8"));
    for (const project of raw.projects) if (String(project.id).includes("github.com")) project.bindings = [];
    writeFileSync(file, JSON.stringify(raw));
    const catalog = new ProjectCatalog(file, () => 1_000);
    assert.equal(catalog.resolve({ project: "jarvis" }).state, "ambiguous", "pré-condição: o catálogo empata os dois");
    const tools = new JarvisControlTools({ catalog, now: () => 1_000 });
    const resolved = tools.resolveProjectByName("jarvis");
    assert.equal(resolved.ask, undefined, resolved.ask);
    assert.equal(resolved.project?.bindings[0]?.cwd, "C:/work/jarvis");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Regressão 2026-12-20 (frases reais ditas ao GPT-Live).
test("modo de texto: 'crie uma tarefa' prepara nova demanda e 'manda um oi nas sessões' envia, não lista", () => {
  const { dir, tools } = fixture();
  try {
    assert.equal(tools.parse("Crie uma tarefa para ler os dois PDFs da pasta prep")?.toolId, "jarvis_prepare_new_work");
    assert.equal(tools.parse("pode criar a tarefa de revisar o currículo")?.toolId, "jarvis_prepare_new_work");
    assert.equal(tools.parse("Nova tarefa: organizar meu histórico"), undefined, "comando do botão Criar tarefa segue para o coordenador");
    const oi = tools.parse("Consegue mandar um oi em uma dessas sessões do projeto api?");
    assert.equal(oi?.toolId, "jarvis_prepare_session_message");
    assert.ok(String(oi?.arguments.message || "").length > 0, "mensagem nunca vazia");
    assert.equal(tools.parse("Mande para a sessão s1: vamos pelo caminho B")?.arguments.message, "vamos pelo caminho B");
    // Sem verbo de envio, continua sendo a listagem.
    assert.equal(tools.parse("Quais as últimas três sessões do projeto api?")?.toolId, "jarvis_session_digest");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
