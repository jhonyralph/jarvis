import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewsTopic } from "@jarvis/core";
import { NewsService, isPrerelease, isReleaseFeed, validateTopic } from "./news.js";

// Quarta, 02/12/2026 09:00 local.
const NOW = new Date(2026, 11, 2, 9, 0, 0).getTime();
const H = 3600_000;
const rfc = (ts: number) => new Date(ts).toUTCString();

function rss(title: string, items: { title: string; link: string; source?: string; at: number; desc?: string }[]): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>${title}</title>${items.map((i) =>
    `<item><title>${i.title}</title><link>${i.link}</link><pubDate>${rfc(i.at)}</pubDate>${i.source ? `<source url="https://x">${i.source}</source>` : ""}<description>${i.desc || i.title}</description></item>`).join("")}</channel></rss>`;
}
const GOOGLE = rss("Google News", [
  { title: "AWS lança nova versão do Lambda com suporte a Node 24 - Tecnoblog", link: "https://tecnoblog.net/aws-lambda-node-24/", source: "Tecnoblog", at: NOW - 2 * H },
  { title: "AWS Lambda ganha suporte ao Node.js 24 - Canaltech", link: "https://canaltech.com.br/aws-lambda-node-24/", source: "Canaltech", at: NOW - 3 * H },
  { title: "Cloudflare sofre instabilidade global nesta terça - g1", link: "https://g1.globo.com/cloudflare-instabilidade/", source: "g1", at: NOW - 5 * H },
  { title: "Notícia velha de ontem cedo - Folha", link: "https://folha.com/velha/", source: "Folha", at: NOW - 60 * H },
]);
const FEED = rss("AWS What's New", [
  { title: "AWS Lambda adds support for Node.js 24", link: "https://aws.amazon.com/about-aws/whats-new/lambda-node24/?utm_source=x", at: NOW - 4 * H, desc: "<p>AWS Lambda now supports <b>Node.js 24</b> as a managed runtime.</p>" },
]);

function topic(over: Partial<NewsTopic> = {}): NewsTopic {
  return { id: "cloud", name: "Cloud", queries: ["AWS Lambda"], feeds: ["https://feeds.example/aws.xml"], mute: [], lang: "pt-BR", enabled: true, maxStories: 5, ...over };
}

function fakeFetch(routes: Record<string, () => Response | Promise<Response>>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("<html><body><p>" + "Texto do artigo com conteúdo suficiente para virar parágrafo. ".repeat(3) + "</p></body></html>", { status: 200 });
    return routes[key]();
  }) as typeof fetch;
}

function summaryFor(prompt: string): string {
  // Responde no formato pedido pelo prompt: um item por história, cada frase citando a fonte 1.
  const n = (prompt.match(/"i"\s*:/g) || []).length || 5;
  return JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ i, headline: `Manchete ${i}`, sentences: [{ text: `Fato ${i}.`, cites: [1] }] })) });
}

/** Triagem que mantém tudo, cada manchete no seu grupo, na ordem recebida. */
function keepAll(prompt: string): string {
  const ids = [...prompt.matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
  return JSON.stringify({ keep: ids.map((i) => ({ ids: [i] })) });
}
const isTriage = (p: string) => p.includes('"keep"');
const isGrounding = (p: string) => p.includes('"verdicts"');

function setup(opts: { llm?: (p: string) => Promise<string>; triage?: (p: string) => string; routes?: Record<string, () => Response | Promise<Response>>; topics?: NewsTopic[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-news-"));
  const calls: string[] = [];
  let clock = NOW;
  const svc = new NewsService({
    dir,
    now: () => clock,
    fetchImpl: fakeFetch(opts.routes || { "news.google.com": () => new Response(GOOGLE), "feeds.example/aws.xml": () => new Response(FEED) }),
    llm: opts.llm || (async (p) => {
      calls.push(p);
      if (isTriage(p)) return (opts.triage || keepAll)(p);
      if (isGrounding(p)) return JSON.stringify({ verdicts: [] });
      return summaryFor(p);
    }),
  });
  if (opts.topics) for (const t of opts.topics) svc.saveTopic(t);
  return { dir, svc, calls, setNow: (t: number) => { clock = t; }, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("relatório: agrupa a mesma história de fontes diferentes, descarta notícia velha e guarda tudo", async () => {
  const s = setup({ topics: [topic()] });
  try {
    const r = await s.svc.runTopic(topic(), "2026-12-02");
    assert.ok(r.items.length >= 1 && r.items.length <= 5);
    const urls = r.items.flatMap((x) => x.sources.map((src) => src.url));
    assert.ok(!urls.some((u) => u.includes("folha.com/velha")), "artigo com mais de 36 h fica de fora");
    assert.ok(!urls.some((u) => u.includes("utm_source")), "link canônico, sem rastreador");
    const lambda = r.items.find((x) => x.sources.some((src) => src.url.includes("tecnoblog")));
    assert.ok(lambda && lambda.sources.length >= 2, "Tecnoblog e Canaltech falando do mesmo Lambda viram UMA história");
    assert.ok(existsSync(join(s.dir, "reports", "2026-12-02", "cloud.json")));
    assert.ok(existsSync(join(s.dir, "articles", "2026-12-02.json")));
    assert.ok(JSON.parse(readFileSync(join(s.dir, "stories.json"), "utf8")).length >= 1);
    assert.deepEqual(s.calls.map((p) => (isTriage(p) ? "triagem" : isGrounding(p) ? "checagem" : "resumo")), ["triagem", "resumo", "checagem"]);
  } finally { s.done(); }
});

test("rodar de novo no mesmo dia soma ao relatório em vez de apagá-lo com 'nada novo'", async () => {
  const s = setup({ topics: [topic()] });
  try {
    const first = await s.svc.runTopic(topic(), "2026-12-02");
    const before = s.calls.length;
    const second = await s.svc.runTopic(topic(), "2026-12-02");
    assert.equal(second.items.length, first.items.length, "as histórias já entregues continuam no relatório");
    assert.deepEqual(second.items.map((x) => x.storyId), first.items.map((x) => x.storyId));
    assert.equal(s.calls.length, before, "nada novo → não paga IA de novo");
  } finally { s.done(); }
});

test("no dia seguinte, a mesma história sem novidade não reaparece", async () => {
  const s = setup({ topics: [topic()] });
  try {
    await s.svc.runTopic(topic(), "2026-12-02");
    s.setNow(NOW + 2 * H);
    const next = await s.svc.runTopic(topic(), "2026-12-03");
    assert.equal(next.items.length, 0);
    assert.match(next.note || "", /Sem novidades/);
  } finally { s.done(); }
});

test("IA fora do ar: mostra manchetes e fontes, sem resumo inventado, e avisa", async () => {
  const s = setup({ topics: [topic()], llm: async () => { throw new Error("Not logged in"); } });
  try {
    const r = await s.svc.runTopic(topic(), "2026-12-02");
    assert.ok(r.items.length >= 1);
    for (const it of r.items) { assert.equal(it.sentences.length, 0); assert.equal(it.grounded, false); assert.ok(it.headline && it.sources.length); }
    assert.match(r.note || "", /Resumo indisponível/);
    assert.ok(r.errors?.some((e) => e.startsWith("resumo:")));
  } finally { s.done(); }
});

test("uma fonte quebrada ou gigante não derruba as outras", async () => {
  const big = "<rss>" + "x".repeat(2 * 1024 * 1024 + 10) + "</rss>";
  const s = setup({
    topics: [topic({ feeds: ["https://feeds.example/aws.xml", "https://quebrado.example/feed", "https://gigante.example/feed"] })],
    routes: {
      "news.google.com": () => new Response(GOOGLE),
      "feeds.example/aws.xml": () => new Response(FEED),
      "quebrado.example": () => new Response("erro", { status: 503 }),
      "gigante.example": () => new Response(big),
    },
  });
  try {
    const r = await s.svc.runTopic(topic({ feeds: ["https://feeds.example/aws.xml", "https://quebrado.example/feed", "https://gigante.example/feed"] }), "2026-12-02");
    assert.ok(r.items.length >= 1, "as fontes boas continuam valendo");
    assert.ok(r.errors?.some((e) => e.includes("quebrado.example") && e.includes("503")));
    assert.ok(r.errors?.some((e) => e.includes("gigante.example") && /maior que/.test(e)));
  } finally { s.done(); }
});

test("nenhuma fonte respondeu: relatório diz isso em vez de ficar vazio calado", async () => {
  const s = setup({ topics: [topic()], routes: { "news.google.com": () => new Response("x", { status: 500 }), "feeds.example": () => new Response("x", { status: 500 }) } });
  try {
    const r = await s.svc.runTopic(topic(), "2026-12-02");
    assert.equal(r.items.length, 0);
    assert.match(r.note || "", /Nenhuma fonte respondeu/);
    assert.equal(s.calls.length, 0);
  } finally { s.done(); }
});

test("validação do tema vindo da tela", () => {
  assert.throws(() => validateTopic({ name: "" }), /nome/);
  assert.throws(() => validateTopic({ name: "X", queries: "", feeds: "" }), /busca ou um feed/);
  const t = validateTopic({ name: "Segurança AWS", queries: "aws vulnerability\n\n  iam  ", feeds: "javascript:alert(1)\nftp://x\nhttps://ok.example/feed", mute: "cripto", lang: "en-US", maxStories: 99 });
  assert.deepEqual(t.queries, ["aws vulnerability", "iam"]);
  assert.deepEqual(t.feeds, ["https://ok.example/feed"], "só http(s)");
  assert.equal(t.lang, "en-US");
  assert.equal(t.maxStories, 8);
  assert.match(t.id, /^seguranca-aws-[a-z0-9]{4}$/);
  assert.equal(validateTopic({ id: "cloud", name: "Cloud", queries: ["x"] }).id, "cloud", "editar mantém o id");
});

test("temas: primeira vez semeia os padrões; salvar, pausar e remover persistem", () => {
  const s = setup();
  try {
    const defaults = s.svc.topics();
    assert.ok(defaults.length >= 6, "os seis temas combinados");
    assert.ok(defaults.some((t) => t.id === "cambio"));
    s.svc.saveTopic({ ...defaults[0], enabled: false });
    assert.equal(s.svc.topics()[0].enabled, false);
    s.svc.removeTopic(defaults[0].id);
    assert.ok(!s.svc.topics().some((t) => t.id === defaults[0].id));
  } finally { s.done(); }
});

test("agenda: coleta uma vez por dia a partir do horário, inclusive se o Hub subiu depois", async () => {
  const s = setup({ topics: [topic()] });
  try {
    for (const t of s.svc.topics()) if (t.id !== "cloud") s.svc.saveTopic({ ...t, enabled: false });
    s.svc.setConfig({ collectAt: "08:00" });
    s.setNow(new Date(2026, 11, 2, 7, 59).getTime());
    await (s.svc as any).tick();
    assert.equal(s.svc.config().lastRunDate, undefined, "antes do horário não coleta");
    s.setNow(new Date(2026, 11, 2, 9, 10).getTime());
    await (s.svc as any).tick();
    assert.equal(s.svc.config().lastRunDate, "2026-12-02", "subiu às 09:10: coleta na hora");
    assert.ok(s.svc.reports("2026-12-02").length === 1);
    const calls = s.calls.length;
    await (s.svc as any).tick();
    assert.equal(s.calls.length, calls, "não coleta duas vezes no mesmo dia");
    assert.throws(() => s.svc.setConfig({ collectAt: "25:00" }), /horário inválido/);
  } finally { s.done(); }
});

test("versões de teste fora, versões estáveis dentro (só em feed de releases)", () => {
  for (const t of ["v16.1.0-canary.12", "next.js v16.1.0-canary.3", "TypeScript 6.0 Beta", "Announcing TypeScript 6.0 RC", "fastapi 0.120.0rc1", "v2.0.0-alpha.1", "Nightly build", "playwright v1.58.0-next", "pydantic 2.13.0b2", "fastapi 1.0a1"]) assert.equal(isPrerelease(t), true, t);
  for (const t of ["next.js v16.1.0", "Next.js 16.1", "v24.11.1", "fastapi 0.120.0", "Release 5.4.0 (LTS)", "terraform v1.14.2"]) assert.equal(isPrerelease(t), false, t);
  assert.equal(isReleaseFeed("https://github.com/vercel/next.js/releases.atom"), true);
  assert.equal(isReleaseFeed("https://github.blog/changelog/feed/"), false);
});

test("uma fonte com muitos itens não ocupa o tema inteiro (teto por fonte)", async () => {
  const many = rss("AWS What's New", Array.from({ length: 40 }, (_, i) => ({ title: `AWS service number ${i} gets unrelated feature ${i * 7}`, link: `https://aws.amazon.com/new/${i}/`, at: NOW - (i + 1) * 60_000 })));
  const s = setup({ topics: [topic({ queries: [] })], routes: { "feeds.example/aws.xml": () => new Response(many) } });
  try {
    await s.svc.runTopic(topic({ queries: [] }), "2026-12-02");
    assert.equal(s.svc.articles("2026-12-02").length, 15);
  } finally { s.done(); }
});

test("feed de releases: versão canary não vira notícia", async () => {
  const feed = rss("Releases", [
    { title: "v16.1.0-canary.12", link: "https://github.com/vercel/next.js/releases/tag/v16.1.0-canary.12", at: NOW - H },
    { title: "v16.1.0", link: "https://github.com/vercel/next.js/releases/tag/v16.1.0", at: NOW - 2 * H },
  ]);
  const url = "https://github.com/vercel/next.js/releases.atom";
  const s = setup({ topics: [topic({ queries: [], feeds: [url] })], routes: { "github.com/vercel": () => new Response(feed) } });
  try {
    await s.svc.runTopic(topic({ queries: [], feeds: [url] }), "2026-12-02");
    const titles = s.svc.articles("2026-12-02").map((a) => a.title);
    assert.ok(titles.some((t) => /16\.1\.0(?!-)/.test(t)), "estável entra: " + titles.join(" | "));
    assert.ok(!titles.some((t) => /canary/.test(t)), "canary fica de fora");
  } finally { s.done(); }
});

test("triagem: descarta o que foge do foco e junta o mesmo fato contado com outras palavras", async () => {
  // A triagem recebe as manchetes numeradas; aqui ela junta tudo que fala de Lambda e descarta o resto.
  const triage = (p: string) => {
    const lines = [...p.matchAll(/^\[(\d+)\] (.*)$/gm)].map((m) => ({ i: Number(m[1]), title: m[2] }));
    return JSON.stringify({ keep: [{ ids: lines.filter((l) => /lambda/i.test(l.title)).map((l) => l.i) }] });
  };
  const s = setup({ topics: [topic()], triage });
  try {
    const r = await s.svc.runTopic(topic(), "2026-12-02");
    assert.equal(r.items.length, 1, "só a história do Lambda");
    const hosts = new Set(r.items[0].sources.map((x) => new URL(x.url).hostname));
    assert.ok(hosts.has("aws.amazon.com") && hosts.has("tecnoblog.net"), "o anúncio oficial e as matérias viram UMA história: " + [...hosts].join(","));
    assert.ok(!r.items[0].sources.some((x) => x.url.includes("cloudflare")), "Cloudflare foi descartado pela triagem");
    // Amanhã, o que foi descartado não volta (nem paga triagem de novo).
    s.setNow(NOW + 2 * H);
    const next = await s.svc.runTopic(topic(), "2026-12-03");
    assert.equal(next.items.length, 0);
  } finally { s.done(); }
});

test("triagem sem resposta útil: segue o ranking e registra o porquê", async () => {
  const s = setup({ topics: [topic()], triage: () => "não consegui" });
  try {
    const r = await s.svc.runTopic(topic(), "2026-12-02");
    assert.ok(r.items.length >= 2, "sem triagem, entra o ranking");
    assert.ok(r.errors?.some((e) => e.startsWith("triagem:")));
  } finally { s.done(); }
});

test("triagem descartou tudo: diz que não há nada relevante em vez de 'sem novidades'", async () => {
  const s = setup({ topics: [topic()], triage: () => '{"keep":[]}' });
  try {
    const r = await s.svc.runTopic(topic(), "2026-12-02");
    assert.equal(r.items.length, 0);
    assert.match(r.note || "", /Nada relevante/);
  } finally { s.done(); }
});

test("tema com foco: o foco vai para a triagem e é validado/limitado", () => {
  const t = validateTopic({ name: "X", queries: ["x"], focus: "  só mudanças de preço  " + "a".repeat(700) });
  assert.ok(t.focus!.startsWith("só mudanças de preço"));
  assert.equal(t.focus!.length, 600);
  assert.equal(validateTopic({ name: "X", queries: ["x"], focus: "   " }).focus, undefined);
});
