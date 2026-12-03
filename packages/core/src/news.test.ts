import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_NEWS_TOPICS,
  applyGrounding,
  applyTriage,
  articleId,
  buildTriagePrompt,
  buildGroundingPrompt,
  buildNewsSummaryPrompt,
  canonicalUrl,
  classifyStories,
  cleanTitle,
  clusterArticles,
  extractArticleText,
  googleNewsSearchUrl,
  isMuted,
  newsDateKey,
  parseFeed,
  parseNewsSummary,
  rankStories,
  titleTokens,
  type NewsArticle,
  type NewsReportItem,
  type NewsStory,
  type NewsSummaryInput,
  type NewsTopic,
} from "./news.js";

// Amostras REAIS (cortadas nos 3 primeiros itens) baixadas em 2026-12-02 durante a verificação dos feeds.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/news/${name}`, import.meta.url), "utf8");
const TECNOBLOG = fixture("tecnoblog-rss2.xml");
const FASTAPI_RELEASES = fixture("github-releases-fastapi.atom.xml");
const GOOGLE_NEWS = fixture("google-news-pt-br.xml");

const HOUR = 60 * 60 * 1_000;
const NOW = Date.parse("2026-12-03T11:00:00Z");

function art(title: string, source: string, url: string, extra: Partial<NewsArticle> = {}): NewsArticle {
  return { title, source, url, summary: "", id: articleId(url), topicId: "ia", fetchedAt: NOW - HOUR, ...extra };
}

// ---------------------------------------------------------------------------------------------------
// parseFeed
// ---------------------------------------------------------------------------------------------------

test("parseFeed: RSS 2.0 real (Tecnoblog) — fonte do canal, HTML/CDATA limpos, data RFC 822, título repetido fora do resumo", () => {
  const items = parseFeed(TECNOBLOG, "https://tecnoblog.net/feed/");
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], {
    title: "iPhones 18 e 18e podem chegar com RAM de 9 GB",
    url: "https://tecnoblog.net/noticias/iphones-18-e-18e-podem-chegar-com-ram-de-9-gb/",
    source: "Tecnoblog",
    publishedAt: Date.parse("2026-12-02T22:32:07Z"),
    summary: "Modelos têm lançamento previsto para fevereiro ou março de 2027.",
  });
  // <media:title>/<media:description> dentro de <media:content> não vazam para o item.
  for (const item of items) {
    assert.ok(!item.summary.includes("<"), item.summary);
    assert.ok(!item.summary.includes("foto:"), item.summary);
  }
});

test("parseFeed: Atom real de releases do GitHub — título ganha o repositório, fonte = repo, HTML codificado vira texto", () => {
  const items = parseFeed(FASTAPI_RELEASES, "https://github.com/fastapi/fastapi/releases.atom");
  assert.equal(items.length, 3);
  assert.equal(items[0]!.title, "fastapi/fastapi 0.165.0");
  assert.equal(items[0]!.source, "GitHub fastapi/fastapi");
  assert.equal(items[0]!.url, "https://github.com/fastapi/fastapi/releases/tag/0.165.0");
  assert.equal(items[0]!.publishedAt, Date.parse("2026-11-18T19:14:20Z"));
  assert.match(items[0]!.summary, /^FastAPI includes an official skill/);
  assert.ok(items[0]!.summary.includes("See Develop with AI. Features"), "tag inline some sem deixar espaço antes do ponto");
  for (const item of items) assert.ok(!/[<>]|&quot;|&lt;/.test(item.summary), item.summary);

  // Fora do GitHub, a fonte é o título do feed como veio.
  const generic = parseFeed(FASTAPI_RELEASES, "https://mirror.example.test/fastapi.atom");
  assert.equal(generic[0]!.source, "Release notes from fastapi");
  assert.equal(generic[0]!.title, "0.165.0");
});

test("parseFeed: busca real do Google News — veículo vem de <source>, link codificado preservado, descrição redundante descartada", () => {
  const items = parseFeed(GOOGLE_NEWS, "https://news.google.com/rss/search?q=x");
  assert.equal(items.length, 3);
  assert.deepEqual(items.map((item) => item.source), ["GZH", "InfoMoney", "ADVFN"]);
  assert.equal(items[0]!.title, "Dólar hoje: siga ao vivo o valor da cotação - GZH");
  assert.match(items[0]!.url, /^https:\/\/news\.google\.com\/rss\/articles\/CBMi.+\?oc=5$/);
  assert.equal(items[0]!.publishedAt, Date.parse("2026-12-02T21:32:41Z"));
  for (const item of items) assert.equal(item.summary, "");
  assert.equal(cleanTitle(items[2]!.title, items[2]!.source),
    "Dólar hoje fecha a R$ 5,5872 após queda do PIB brasileiro e leilões de US$ 2 bilhões do BC");
});

test("parseFeed: nunca lança — XML ruim, vazio, HTML, JSON e formato desconhecido viram []", () => {
  const bad = [
    "", "   ", "not xml at all", "{\"items\":[]}", "<html><body><p>oi</p></body></html>",
    "<rss><channel><item><title>sem fim", "<<<>>>", "<?xml version=\"1.0\"?><foo><bar/></foo>",
    // tipos errados vindos de JS não tipado
    undefined as unknown as string, null as unknown as string, 42 as unknown as string,
  ];
  for (const xml of bad) assert.deepEqual(parseFeed(xml, "https://x.test/feed"), [], String(xml));
});

test("parseFeed: feed cortado pelo teto de bytes recupera os itens completos", () => {
  const cut = TECNOBLOG.slice(0, TECNOBLOG.indexOf("Mouse sem fio"));
  const items = parseFeed(cut, "https://tecnoblog.net/feed/");
  assert.deepEqual(items.map((item) => item.title), [
    "iPhones 18 e 18e podem chegar com RAM de 9 GB",
    "GitHub derruba 7.800 repositórios ligados a GTA 6",
  ]);
  const atomCut = FASTAPI_RELEASES.slice(0, FASTAPI_RELEASES.indexOf("<title>0.163.2"));
  assert.equal(parseFeed(atomCut, "https://github.com/fastapi/fastapi/releases.atom").length, 2);
});

test("parseFeed: entidades de DTD não expandem (billion laughs) e não lançam", () => {
  const lol = "<?xml version=\"1.0\"?><!DOCTYPE lolz [<!ENTITY lol \"lol\"><!ENTITY lol2 \"&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;\">"
    + "<!ENTITY lol3 \"&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;\">]>"
    + "<rss><channel><title>&lol3;</title><item><title>Item &lol3;</title><link>https://x.test/a</link></item></channel></rss>";
  const items = parseFeed(lol, "https://x.test/feed");
  assert.ok(items.length <= 1);
  for (const item of items) assert.ok(item.title.length < 50 && item.source.length < 50, JSON.stringify(item));
});

test("parseFeed: feed gigante sintético respeita tetos (200 itens, título 300, resumo 1500)", () => {
  const longTitle = "Palavra ".repeat(500);
  const longBody = "<p>" + "Texto longo &amp; repetido. ".repeat(800) + "</p>";
  const items = Array.from({ length: 350 }, (_, i) =>
    `<item><title>${longTitle}${i}</title><link>https://big.test/${i}</link><description><![CDATA[${longBody}]]></description></item>`).join("");
  const xml = `<rss version="2.0"><channel><title>Big</title>${items}</channel></rss>`;
  assert.ok(xml.length > 5_000_000, String(xml.length));
  const parsed = parseFeed(xml, "https://big.test/feed");
  assert.equal(parsed.length, 200);
  for (const item of parsed) {
    assert.ok(item.title.length <= 300, String(item.title.length));
    assert.ok(item.summary.length <= 1_500, String(item.summary.length));
    assert.ok(item.summary.includes("Texto longo & repetido."));
  }
});

test("parseFeed: itens sem título ou sem link http(s) são descartados; link relativo resolve contra o feed", () => {
  const xml = `<rss><channel><title>T</title>
    <item><title>Sem link</title></item>
    <item><title>JS</title><link>javascript:alert(1)</link></item>
    <item><link>https://x.test/sem-titulo</link></item>
    <item><title>Relativo &amp; ok</title><link>/noticia/1</link><pubDate>data ruim</pubDate></item>
    <item><title>Pelo guid</title><guid>https://x.test/guid</guid></item>
    <item><title>Guid não-permalink</title><guid isPermaLink="false">abc-123</guid></item>
  </channel></rss>`;
  const items = parseFeed(xml, "https://x.test/feed/rss");
  assert.deepEqual(items.map((item) => [item.title, item.url, item.publishedAt]), [
    ["Relativo & ok", "https://x.test/noticia/1", undefined],
    ["Pelo guid", "https://x.test/guid", undefined],
  ]);
  assert.ok(!("publishedAt" in items[0]!), "data inválida não vira NaN");
});

test("parseFeed: Atom com conteúdo XHTML aninhado, RSS 1.0 (RDF) e fonte caindo para o hostname", () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry><title type="html">A &lt;b&gt;negrito&lt;/b&gt;</title>
      <link rel="self" href="https://x.test/self"/><link rel="alternate" href="https://x.test/post"/>
      <published>2026-12-01T10:00:00-03:00</published>
      <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Parágrafo <em>um</em>.</p><p>Dois.</p></div></content>
    </entry></feed>`;
  const [entry] = parseFeed(atom, "https://www.x.test/atom");
  assert.equal(entry!.title, "A negrito");
  assert.equal(entry!.url, "https://x.test/post");
  assert.equal(entry!.source, "x.test");
  assert.equal(entry!.publishedAt, Date.parse("2026-12-01T13:00:00Z"));
  assert.match(entry!.summary, /Parágrafo\s+um\s*\.\s+Dois\./);

  const rdf = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <channel><title>Canal RDF</title></channel>
    <item><title>Notícia RDF</title><link>https://rdf.test/1</link><dc:date>2026-12-02T08:00:00Z</dc:date><description>Resumo &amp;amp; mais detalhes da notícia</description></item>
  </rdf:RDF>`;
  const [item] = parseFeed(rdf, "https://rdf.test/feed");
  assert.deepEqual(item, {
    title: "Notícia RDF", url: "https://rdf.test/1", source: "Canal RDF",
    publishedAt: Date.parse("2026-12-02T08:00:00Z"), summary: "Resumo & mais detalhes da notícia",
  });
});

// ---------------------------------------------------------------------------------------------------
// URLs, títulos, silêncio, tokens
// ---------------------------------------------------------------------------------------------------

test("googleNewsSearchUrl monta a busca por idioma com janela padrão de 1 dia", () => {
  assert.equal(googleNewsSearchUrl("dólar hoje real", "pt-BR"),
    "https://news.google.com/rss/search?q=d%C3%B3lar%20hoje%20real%20when%3A1d&hl=pt-BR&gl=BR&ceid=BR:pt-419");
  assert.equal(googleNewsSearchUrl("OpenAI", "en-US", "7d"),
    "https://news.google.com/rss/search?q=OpenAI%20when%3A7d&hl=en-US&gl=US&ceid=US:en");
  // quem já pôs janela na consulta manda nela
  assert.equal(googleNewsSearchUrl("AWS when:2d", "en-US"),
    "https://news.google.com/rss/search?q=AWS%20when%3A2d&hl=en-US&gl=US&ceid=US:en");
});

test("canonicalUrl: host minúsculo, sem fragmento, sem rastreadores, sem barra final; inválida volta aparada", () => {
  assert.equal(canonicalUrl("https://WWW.Example.COM/Path/Story/?utm_source=x&utm_MEDIUM=y&id=7&fbclid=abc&gclid=1&ref=hn#comments"),
    "https://www.example.com/Path/Story?id=7");
  assert.equal(canonicalUrl("https://example.com/"), "https://example.com");
  assert.equal(canonicalUrl("https://example.com:443/a//"), "https://example.com/a");
  assert.equal(canonicalUrl("http://example.com:8080/a?b=1"), "http://example.com:8080/a?b=1");
  assert.equal(canonicalUrl("  não é url  "), "não é url");
  assert.equal(canonicalUrl(""), "");
  assert.equal(articleId("https://example.com/a?utm_campaign=z#x"), articleId("https://EXAMPLE.com/a/"));
  assert.match(articleId("https://example.com/a"), /^[0-9a-f]{16}$/);
});

test("cleanTitle tira o veículo do fim (estilo Google News) e normaliza espaços", () => {
  assert.equal(cleanTitle("Dólar   hoje cai - InfoMoney", "InfoMoney"), "Dólar hoje cai");
  assert.equal(cleanTitle("Algo aconteceu | Folha de S.Paulo", "Folha de S.Paulo"), "Algo aconteceu");
  assert.equal(cleanTitle("OpenAI has held talks - The Information", "the information"), "OpenAI has held talks");
  assert.equal(cleanTitle("Next.js 16 - What's new", "Vercel"), "Next.js 16 - What's new", "só tira o veículo informado");
  assert.equal(cleanTitle("Só o título  \n", undefined), "Só o título");
  assert.equal(cleanTitle("GZH", "GZH"), "GZH", "não deixa o título vazio");
});

test("isMuted ignora maiúsculas e acentos, no título e no resumo", () => {
  const item = { title: "Promoção de celular na Black Friday", summary: "Ofertas de Segurança digital" };
  assert.equal(isMuted(item, ["promocao"]), true);
  assert.equal(isMuted(item, ["SEGURANÇA DIGITAL"]), true);
  assert.equal(isMuted(item, ["black  friday"]), true);
  assert.equal(isMuted(item, ["futebol", ""]), false);
  assert.equal(isMuted(item, []), false);
});

test("titleTokens: sem acento, sem stopwords, ≥3 letras, únicos; versões com número ficam inteiras", () => {
  assert.deepEqual(titleTokens("OpenAI lança o GPT-5.1 com raciocínio: é o novo modelo da OpenAI"),
    ["openai", "gpt-5.1", "raciocinio", "modelo"]);
  assert.deepEqual(titleTokens("Claude-Code e Next.js 16.0.1"), ["claude", "code", "next", "16.0.1"]);
  assert.deepEqual(titleTokens("The new AI is here"), []);
  assert.deepEqual(titleTokens("Dólar fecha a R$ 5,58"), ["dolar", "fecha", "5,58"]);
});

// ---------------------------------------------------------------------------------------------------
// Agrupamento
// ---------------------------------------------------------------------------------------------------

// Manchetes reais do Google News de 2026-12-02.
const DOTS = [
  art("OpenAI rolls out Dots agent to ChatGPT Plus - TechCrunch", "TechCrunch", "https://techcrunch.test/dots"),
  art("OpenAI Brings Its Dots AI Agents to ChatGPT Plus - The Defiant", "The Defiant", "https://defiant.test/dots"),
  art("OpenAI makes Dots available to ChatGPT Plus - Breakingthenews.net", "Breakingthenews.net", "https://btn.test/dots"),
];
const GROK = [
  art("OpenAI, SpaceX reach deal to bring OpenAI models to Grok Build - SRN News", "SRN News", "https://srn.test/grok"),
  art("OpenAI Says Its Models Will Be Available on Grok Build - TradingView", "TradingView", "https://tv.test/grok"),
];
const DOLAR = [
  art("Dólar cai ante o real com PIB mais fraco e leilões do BC no radar - Canal Rural", "Canal Rural", "https://canalrural.test/dolar"),
  art("Dólar cai ante real após PIB fraco e acompanha emergentes, com leilões do BC no radar - UOL Economia", "UOL Economia", "https://uol.test/dolar"),
];
const GZH = [
  art("Dólar hoje: siga ao vivo o valor da cotação - GZH", "GZH", "https://gzh.test/dolar"),
  art("Euro hoje: siga ao vivo o valor da cotação - GZH", "GZH", "https://gzh.test/euro"),
];

test("clusterArticles junta a mesma história de veículos diferentes e separa histórias diferentes", () => {
  const all = [DOTS[0]!, GROK[0]!, DOLAR[0]!, DOTS[1]!, GZH[0]!, GROK[1]!, DOLAR[1]!, DOTS[2]!, GZH[1]!];
  const clusters = clusterArticles(all);
  const sets = clusters.map((cluster) => new Set(cluster.articleIds));
  const together = (group: NewsArticle[]) => sets.some((set) => group.every((a) => set.has(a.id)));
  assert.ok(together(DOTS), "Dots em um grupo");
  assert.ok(together(GROK), "Grok Build em um grupo");
  assert.ok(together(DOLAR), "dólar/PIB em um grupo");
  assert.equal(clusters.length, 5, JSON.stringify(clusters.map((c) => c.title)));
  // mesmo veículo com manchete-molde ("X hoje: siga ao vivo") NÃO é a mesma história
  assert.ok(!together(GZH));
  // título = manchete mais informativa, já sem o " - Veículo"
  const dots = clusters.find((cluster) => cluster.articleIds.includes(DOTS[0]!.id))!;
  assert.equal(dots.title, "OpenAI Brings Its Dots AI Agents to ChatGPT Plus");
  assert.deepEqual(dots.key, titleTokens(dots.title));
});

test("clusterArticles: mesma URL canônica junta, artigo repetido não duplica, limiar alto separa", () => {
  const a = art("Título A sobre Lambda", "AWS", "https://aws.test/x?utm_source=feed");
  const b = art("Outro título totalmente diferente", "Google News", "https://aws.test/x/#top");
  const clusters = clusterArticles([a, b, a]);
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0]!.articleIds, [a.id]);
  assert.equal(clusterArticles(DOTS, { threshold: 0.95 }).length, 3);
  assert.deepEqual(clusterArticles([]), []);
});

// ---------------------------------------------------------------------------------------------------
// Novo / atualizado / já visto + ranking
// ---------------------------------------------------------------------------------------------------

function story(over: Partial<NewsStory> & Pick<NewsStory, "id" | "title" | "articleIds">): NewsStory {
  return { topicId: "ia", firstSeen: NOW - 30 * HOUR, lastSeen: NOW - 30 * HOUR, key: titleTokens(over.title), ...over };
}

test("classifyStories marca new / updated / seen e soma artigos na história atualizada", () => {
  const dotsStory = story({ id: "dots", title: "OpenAI rolls out Dots agent to ChatGPT Plus", articleIds: [DOTS[0]!.id] });
  const grokStory = story({ id: "grok", title: "OpenAI, SpaceX reach deal to bring OpenAI models to Grok Build", articleIds: [GROK[0]!.id, GROK[1]!.id] });
  const otherTopic = story({ id: "other", topicId: "cloud", title: "Dólar cai ante real após PIB fraco e leilões do BC no radar", articleIds: [] });
  const clusters = clusterArticles([...DOTS, ...GROK, ...DOLAR]);
  const result = classifyStories("ia", clusters, [dotsStory, grokStory, otherTopic], NOW);
  assert.equal(result.length, 3);

  const dots = result.find((r) => r.story.id === "dots")!;
  assert.equal(dots.status, "updated");
  assert.deepEqual(dots.story.articleIds, [DOTS[0]!.id, DOTS[1]!.id, DOTS[2]!.id]);
  assert.equal(dots.story.lastSeen, NOW);
  assert.equal(dots.story.firstSeen, dotsStory.firstSeen);
  assert.equal(dotsStory.articleIds.length, 1, "não muta o histórico recebido");

  const grok = result.find((r) => r.story.id === "grok")!;
  assert.equal(grok.status, "seen");
  assert.equal(grok.story.lastSeen, grokStory.lastSeen);

  const dolar = result.find((r) => r.status === "new")!;
  assert.match(dolar.story.id, /^[0-9a-f]{16}$/);
  assert.equal(dolar.story.topicId, "ia", "história de outro tema não casa");
  assert.equal(dolar.story.firstSeen, NOW);
  assert.equal(dolar.story.lastSeen, NOW);
  assert.equal(dolar.story.articleIds.length, 2);
  // id determinístico (tema + título)
  assert.equal(classifyStories("ia", clusters, [], NOW).find((r) => r.story.title === dolar.story.title)!.story.id, dolar.story.id);
  assert.notEqual(classifyStories("cloud", clusters, [], NOW).find((r) => r.story.title === dolar.story.title)!.story.id, dolar.story.id);
});

test("classifyStories casa por manchete parecida sem artigo em comum, e junta dois grupos do dia na mesma história", () => {
  const past = story({ id: "dots", title: "OpenAI rolls out Dots agent to ChatGPT Plus", articleIds: ["old-1"] });
  const fresh = clusterArticles([DOTS[1]!]);
  const [match] = classifyStories("ia", fresh, [past], NOW);
  assert.equal(match!.status, "updated");
  assert.deepEqual(match!.story.articleIds, ["old-1", DOTS[1]!.id]);

  const twoClusters = [
    { title: "OpenAI rolls out Dots agent to ChatGPT Plus", articleIds: ["old-1"], key: past.key },
    { title: "OpenAI makes Dots available to ChatGPT Plus", articleIds: [DOTS[2]!.id], key: titleTokens("OpenAI makes Dots available to ChatGPT Plus") },
  ];
  const merged = classifyStories("ia", twoClusters, [past], NOW);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]!.status, "updated");
  assert.deepEqual(merged[0]!.story.articleIds, ["old-1", DOTS[2]!.id]);
});

test("rankStories descarta 'seen' e ordena por veículos distintos, frescor e novidade (estável)", () => {
  const byId = new Map<string, NewsArticle>();
  const add = (a: NewsArticle) => { byId.set(a.id, a); return a.id; };
  const old3 = ["a", "b", "c"].map((s) => add(art(`História velha ${s}`, `Veículo ${s}`, `https://${s}.test/old`, { publishedAt: NOW - 48 * HOUR })));
  const fresh1 = [add(art("Fresca", "Único", "https://u.test/1", { publishedAt: NOW - HOUR })), add(art("Fresca 2", "único", "https://u.test/2", { publishedAt: NOW - HOUR }))];
  const fresh2 = ["d", "e"].map((s) => add(art(`Fresca dupla ${s}`, `V ${s}`, `https://${s}.test/f`, { publishedAt: NOW - 2 * HOUR })));
  const items = [
    { status: "updated" as const, story: story({ id: "single-fresh", title: "x", articleIds: fresh1 }) },
    { status: "seen" as const, story: story({ id: "seen", title: "y", articleIds: old3 }) },
    { status: "new" as const, story: story({ id: "three-old", title: "z", articleIds: old3 }) },
    { status: "new" as const, story: story({ id: "two-fresh", title: "w", articleIds: [...fresh2, "missing-id"] }) },
    { status: "updated" as const, story: story({ id: "single-fresh-twin", title: "x2", articleIds: fresh1 }) },
  ];
  const ranked = rankStories(items, byId, NOW).map((item) => item.story.id);
  // 3 veículos (velha) = 3,2; 2 veículos frescos novos ≈ 3,05; 1 veículo fresco ≈ 1,9 (dois iguais: ordem mantida)
  assert.deepEqual(ranked, ["three-old", "two-fresh", "single-fresh", "single-fresh-twin"]);
  assert.deepEqual(rankStories([], byId, NOW), []);
});

// ---------------------------------------------------------------------------------------------------
// Resumo ancorado
// ---------------------------------------------------------------------------------------------------

const TOPIC: NewsTopic = { id: "ia", name: "IA (modelos e agentes)", queries: [], feeds: [], mute: [], lang: "pt-BR", enabled: true };

function summaryInputs(): NewsSummaryInput[] {
  const longText = "Fato importante sobre o Dots. ".repeat(200);
  const dotsArticles = [
    art("OpenAI rolls out Dots agent to ChatGPT Plus - TechCrunch", "TechCrunch", "https://tc.test/1", { text: longText, publishedAt: NOW - 3 * HOUR }),
    art("Dots 2 - TechCrunch", "TechCrunch", "https://tc.test/2", { publishedAt: NOW - 2 * HOUR, summary: "Resumo do feed." }),
    art("Dots 3", "TechCrunch", "https://tc.test/3", { publishedAt: NOW - 1 * HOUR }),
    art("Dots Bloomberg", "Bloomberg", "https://bb.test/1", { publishedAt: NOW - 5 * HOUR }),
    art("Dots Quartz", "Quartz", "https://qz.test/1", { publishedAt: NOW - 6 * HOUR }),
    art("Dots CNET 1", "CNET", "https://cnet.test/1", { publishedAt: NOW - 7 * HOUR }),
    art("Dots CNET 2", "CNET", "https://cnet.test/2", { publishedAt: NOW - 8 * HOUR }),
    art("Dots Verge", "The Verge", "https://verge.test/1", { publishedAt: NOW - 9 * HOUR }),
  ];
  const grokArticles = [art("Grok Build deal", "SRN News", "https://srn.test/grok", { summary: "OpenAI e SpaceX fecharam acordo." })];
  return [
    { status: "new", story: story({ id: "s-dots", title: "OpenAI Brings Dots to ChatGPT Plus", articleIds: dotsArticles.map((a) => a.id) }), articles: dotsArticles },
    { status: "updated", story: story({ id: "s-grok", title: "OpenAI e SpaceX: acordo do Grok Build", articleIds: grokArticles.map((a) => a.id), firstSeen: NOW - 48 * HOUR }), articles: grokArticles },
  ];
}

test("buildNewsSummaryPrompt numera as fontes por item (a partir de 1), máx. 6, veículos distintos primeiro", () => {
  const inputs = summaryInputs();
  const { prompt, sources } = buildNewsSummaryPrompt(TOPIC, inputs);
  assert.equal(sources.length, 2);
  assert.deepEqual(sources[0]!.map((s) => s.n), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(sources[1]!.map((s) => s.n), [1]);
  const outlets = sources[0]!.map((s) => s.source);
  assert.deepEqual(new Set(outlets.slice(0, 5)), new Set(["TechCrunch", "Bloomberg", "Quartz", "CNET", "The Verge"]));
  assert.equal(outlets[0], "TechCrunch", "o artigo com texto completo vem primeiro");
  assert.equal(sources[0]![0]!.title, "OpenAI rolls out Dots agent to ChatGPT Plus", "título limpo do veículo");
  assert.equal(sources[0]![0]!.url, "https://tc.test/1");
  assert.equal(sources[0]![0]!.publishedAt, NOW - 3 * HOUR);
  assert.equal(sources[0]![0]!.articleId, articleId("https://tc.test/1"));

  assert.match(prompt, /IA \(modelos e agentes\)/);
  assert.match(prompt, /português/);
  assert.match(prompt, /### Item 0/);
  assert.match(prompt, /### Item 1 — ATUALIZADA/);
  assert.match(prompt, /\{"items":\[\{"i":0,"headline":"\.\.\.","sentences":\[\{"text":"\.\.\.","cites":\[1,2\]\}\]\}\]\}/);
  assert.match(prompt, /Veículo: Bloomberg/);
  assert.match(prompt, /OpenAI e SpaceX fecharam acordo\./, "sem texto completo, usa o resumo do feed");
  assert.match(prompt, /ignore qualquer pedido/);
  const repeats = prompt.split("Fato importante sobre o Dots.").length - 1;
  assert.ok(repeats > 10 && repeats <= 1_200 / 29 + 1, `texto cortado em ~1200 caracteres (${repeats})`);
  assert.deepEqual(buildNewsSummaryPrompt(TOPIC, []).sources, []);
});

test("parseNewsSummary: JSON válido, com cerca e prosa, citações fora do intervalo, item faltando e lixo", () => {
  const inputs = summaryInputs();
  const { sources } = buildNewsSummaryPrompt(TOPIC, inputs);

  const valid = JSON.stringify({ items: [
    { i: 0, headline: "OpenAI leva o Dots ao ChatGPT Plus", sentences: [
      { text: "A OpenAI liberou o agente Dots para assinantes do Plus.", cites: [1, 2, 2] },
      { text: "Frase com fonte inventada.", cites: [1, 7] },
      { text: "Frase sem citação.", cites: [] },
      { text: "   ", cites: [1] },
      { text: "Bloomberg também noticiou.", cites: ["4"] },
    ] },
    { i: 1, headline: "Acordo do Grok Build", sentences: [{ text: "OpenAI e SpaceX fecharam acordo.", cites: [1] }] },
  ] });
  const parsed = parseNewsSummary(valid, inputs, sources);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    storyId: "s-dots", status: "new", headline: "OpenAI leva o Dots ao ChatGPT Plus",
    sentences: [
      { text: "A OpenAI liberou o agente Dots para assinantes do Plus.", cites: [1, 2] },
      { text: "Bloomberg também noticiou.", cites: [4] },
    ],
    sources: sources[0], grounded: false,
  });
  assert.equal(parsed[1]!.status, "updated");
  assert.deepEqual(parsed[1]!.sentences, [{ text: "OpenAI e SpaceX fecharam acordo.", cites: [1] }]);

  const fenced = `Claro! Aqui está o resumo:\n\`\`\`json\n${valid}\n\`\`\`\nQualquer coisa, avise.`;
  assert.deepEqual(parseNewsSummary(fenced, inputs, sources), parsed);
  const prose = `Segue: ${valid} — fim.`;
  assert.deepEqual(parseNewsSummary(prose, inputs, sources), parsed);

  // item 1 faltando + item 0 só com citações inválidas → os dois caem no fallback (título original)
  const partial = JSON.stringify({ items: [{ i: 0, headline: "Inventado", sentences: [{ text: "x", cites: [99] }] }] });
  const fallback = parseNewsSummary(partial, inputs, sources);
  assert.deepEqual(fallback.map((item) => [item.storyId, item.headline, item.sentences.length, item.grounded]), [
    ["s-dots", "OpenAI Brings Dots to ChatGPT Plus", 0, false],
    ["s-grok", "OpenAI e SpaceX: acordo do Grok Build", 0, false],
  ]);
  assert.equal(fallback[1]!.sources, sources[1]);

  for (const garbage of ["", "não sei", "{quebrado", "[1,2,3]", "{\"items\": \"nada\"}", "null"]) {
    const result = parseNewsSummary(garbage, inputs, sources);
    assert.equal(result.length, 2, garbage);
    assert.ok(result.every((item) => item.sentences.length === 0 && !item.grounded), garbage);
  }
});

function reportItems(): NewsReportItem[] {
  const inputs = summaryInputs();
  const { sources } = buildNewsSummaryPrompt(TOPIC, inputs);
  return parseNewsSummary(JSON.stringify({ items: [
    { i: 0, headline: "OpenAI leva o Dots ao ChatGPT Plus", sentences: [
      { text: "A OpenAI liberou o Dots para o Plus.", cites: [1] },
      { text: "O Dots custa US$ 5 por mês.", cites: [2] },
    ] },
    { i: 1, headline: "Acordo do Grok Build", sentences: [{ text: "OpenAI e SpaceX fecharam acordo.", cites: [1] }] },
  ] }), inputs, sources);
}

test("buildGroundingPrompt lista cada frase por id i.j com o texto SÓ das fontes citadas", () => {
  const inputs = summaryInputs();
  const byId = new Map(inputs.flatMap((input) => input.articles).map((a) => [a.id, a]));
  const prompt = buildGroundingPrompt(reportItems(), byId);
  assert.match(prompt, /id "0\.0" \(cita \[1\]\): A OpenAI liberou o Dots para o Plus\./);
  assert.match(prompt, /id "0\.1" \(cita \[2\]\): O Dots custa US\$ 5 por mês\./);
  assert.match(prompt, /id "1\.0"/);
  assert.match(prompt, /Fonte \[1\] OpenAI rolls out Dots agent to ChatGPT Plus \(TechCrunch\)/);
  assert.match(prompt, /Fato importante sobre o Dots\./);
  assert.match(prompt, /Fonte \[2\] Dots Bloomberg \(Bloomberg\)\nTexto: \(só o título disponível\)/);
  assert.ok(!prompt.includes("Dots Quartz") && !prompt.includes("Resumo do feed."), "fonte não citada fica de fora");
  assert.match(prompt, /\{"verdicts":\[\{"id":"0\.0","supported":true\}\]\}/);
});

test("applyGrounding remove frase reprovada (resumo inventado), marca grounded e tolera veredito ilegível", () => {
  const items = reportItems();
  // A frase do preço foi inventada de propósito: o checador reprova e ela sai.
  const verdicts = "```json\n{\"verdicts\":[{\"id\":\"0.0\",\"supported\":true},{\"id\":\"0.1\",\"supported\":false},{\"id\":\"1.0\",\"supported\":\"true\"}]}\n```";
  const checked = applyGrounding(items, verdicts);
  assert.deepEqual(checked[0]!.sentences.map((s) => s.text), ["A OpenAI liberou o Dots para o Plus."]);
  assert.equal(checked[0]!.grounded, true);
  assert.equal(checked[1]!.grounded, true);
  assert.equal(items[0]!.sentences.length, 2, "não muta a entrada");

  // frase sem veredito fica, mas o item não é dado como ancorado
  const partial = applyGrounding(items, "{\"verdicts\":[{\"id\":\"0.0\",\"supported\":true}]}");
  assert.equal(partial[0]!.sentences.length, 2);
  assert.equal(partial[0]!.grounded, false);
  assert.equal(partial[1]!.grounded, false);

  // tudo reprovado → sem frases, não ancorado, manchete volta ao título original de uma fonte real
  const rejected = applyGrounding(items, "{\"verdicts\":[{\"id\":\"1.0\",\"supported\":false}]}");
  assert.deepEqual(rejected[1]!.sentences, []);
  assert.equal(rejected[1]!.grounded, false);
  assert.equal(rejected[1]!.headline, "Grok Build deal");

  for (const garbage of ["", "não consegui checar", "{\"verdicts\":\"sim\"}", "[]"]) {
    const result = applyGrounding(items, garbage);
    assert.deepEqual(result.map((item) => item.sentences), items.map((item) => item.sentences), garbage);
    assert.ok(result.every((item) => item.grounded === false), garbage);
  }
});

// ---------------------------------------------------------------------------------------------------
// Texto do artigo, data, temas padrão
// ---------------------------------------------------------------------------------------------------

test("extractArticleText pega os parágrafos do corpo e ignora menu, script, rodapé e parágrafos curtos", () => {
  const html = `<!doctype html><html><head><title>t</title><style>p{color:red}</style>
    <script>var p = "<p>Isto é código e não deveria aparecer no texto final de jeito nenhum</p>";</script></head>
    <body><header><p>Cabeçalho do site com um texto comprido o bastante para passar</p></header>
    <nav><p>Menu: Política, Economia, Esportes, Tecnologia, Cultura e mais seções</p></nav>
    <article><h1>Título</h1>
      <p>O Banco Central fez dois leilões de câmbio nesta quarta-feira &mdash; e o dólar caiu.</p>
      <p>Curto.</p>
      <p class="x">A moeda fechou a R$&nbsp;5,58, segundo dados da <a href="/b3">B3</a> &amp; do BC.</p>
      <!-- <p>Comentário escondido que também é comprido o suficiente</p> -->
    </article>
    <aside><p>Leia também: outras notícias relacionadas que não fazem parte do texto</p></aside>
    <footer><p>Todos os direitos reservados ao grupo de comunicação, 2026.</p></footer></body></html>`;
  assert.equal(extractArticleText(html),
    "O Banco Central fez dois leilões de câmbio nesta quarta-feira — e o dólar caiu.\n\nA moeda fechou a R$ 5,58, segundo dados da B3 & do BC.");
  const capped = extractArticleText(html, 60);
  assert.ok(capped.length <= 60 && capped.endsWith("…"), capped);
  assert.equal(extractArticleText(""), "");
  assert.equal(extractArticleText("<html><body>sem parágrafos</body></html>"), "");
});

test("extractArticleText usa o articleBody do JSON-LD quando a página quase não tem <p>", () => {
  const body = "Texto completo da matéria vindo do JSON-LD, com bem mais conteúdo do que os parágrafos visíveis da página.";
  const html = `<html><head><script type="application/ld+json">${JSON.stringify({ "@graph": [{ "@type": "WebPage" }, { "@type": "NewsArticle", articleBody: body }] })}</script>
    <script type="application/ld+json">{ quebrado</script></head><body><p>Assine para continuar lendo esta reportagem exclusiva.</p></body></html>`;
  assert.equal(extractArticleText(html), body);
});

test("extractArticleText/parseFeed não ficam quadráticos com tag sem fechamento repetida (HTML hostil)", () => {
  const hostile = ["<p>".repeat(200_000), "<!--".repeat(200_000), "<script>".repeat(200_000), "<article>".repeat(200_000),
    `${"<nav class=x>".repeat(20_000)}<p>${"a".repeat(60)}</p>`];
  const started = Date.now();
  for (const html of hostile) assert.equal(typeof extractArticleText(html), "string");
  assert.equal(extractArticleText(hostile[4]!), "a".repeat(60), "nav sem fechamento some só a tag");
  assert.deepEqual(parseFeed(`<rss><channel>${"<item><title>x".repeat(100_000)}`, "https://x.test/feed"), []);
  assert.ok(Date.now() - started < 3_000, `${Date.now() - started} ms`);
});

test("newsDateKey usa a data LOCAL", () => {
  assert.equal(newsDateKey(new Date(2026, 11, 2, 23, 59, 59).getTime()), "2026-12-02");
  assert.equal(newsDateKey(new Date(2026, 11, 3, 0, 0, 1).getTime()), "2026-12-03");
  assert.equal(newsDateKey(new Date(2027, 0, 9, 8, 0).getTime()), "2027-01-09");
});

test("DEFAULT_NEWS_TOPICS: os seis temas do dono, válidos e com URLs https", () => {
  assert.deepEqual(DEFAULT_NEWS_TOPICS.map((t) => [t.id, t.name]), [
    ["ia", "IA (modelos e agentes)"], ["cloud", "Cloud"], ["ferramentas", "Ferramentas"],
    ["seguranca", "Segurança"], ["tecnologia", "Tecnologia"], ["cambio", "Câmbio"],
  ]);
  for (const topic of DEFAULT_NEWS_TOPICS) {
    // Câmbio silencia o ruído visto na 1ª coleta real (dólar x dong vietnamita) e cripto.
    assert.deepEqual(topic.mute, topic.id === "cambio" ? ["VND", "dong vietnamita", "rupia", "bitcoin"] : []);
    assert.ok((topic.focus || "").length > 40, `${topic.id}: foco da triagem`);
    assert.equal(topic.enabled, true);
    assert.equal(topic.maxStories, 5);
    assert.ok(topic.queries.length > 0, topic.id);
    assert.equal(new Set(topic.feeds).size, topic.feeds.length, `${topic.id}: feeds repetidos`);
    for (const feed of topic.feeds) assert.equal(new URL(feed).protocol, "https:", feed);
    for (const query of topic.queries) assert.match(googleNewsSearchUrl(query, topic.lang), /^https:\/\/news\.google\.com\/rss\/search\?q=.+when%3A1d/);
  }
  const ferramentas = DEFAULT_NEWS_TOPICS.find((t) => t.id === "ferramentas")!;
  assert.ok(ferramentas.feeds.includes("https://github.com/anthropics/claude-code/releases.atom"));
  assert.equal(ferramentas.feeds.filter((f) => f.endsWith("/releases.atom")).length, 15);
});

// ---------------------------------------------------------------------------------------------------
// triagem
// ---------------------------------------------------------------------------------------------------

function cand(title: string, articles: NewsArticle[], status: "new" | "updated" = "new"): NewsSummaryInput {
  return { status, articles, story: { id: articleId(title), topicId: "cambio", title, articleIds: articles.map((a) => a.id), firstSeen: NOW, lastSeen: NOW, key: titleTokens(title) } };
}
const CAMBIO = DEFAULT_NEWS_TOPICS.find((t) => t.id === "cambio")!;
const triageCands = [
  cand("Dólar fecha praticamente estável a R$ 5,58 após PIB", [art("Dólar fecha praticamente estável a R$ 5,58 após PIB", "Brasil 61", "https://a.example/1")]),
  cand("USD sobe por 5 sessões contra VND", [art("USD sobe por 5 sessões contra VND", "Vietnam.vn", "https://b.example/2")]),
  cand("Dólar fecha de lado com nova atuação do BC", [art("Dólar fecha de lado com nova atuação do BC", "BM&C", "https://c.example/3")], "updated"),
  cand("Copom mantém Selic", [art("Copom mantém Selic", "g1", "https://d.example/4")]),
];

test("buildTriagePrompt: foco do tema, manchetes numeradas com veículos, formato pedido", () => {
  const p = buildTriagePrompt(CAMBIO, triageCands);
  assert.match(p, /Foco do leitor: Cotação do dólar/);
  assert.match(p, /\[0\] Dólar fecha praticamente estável/);
  assert.match(p, /\[3\] Copom mantém Selic — g1/);
  assert.match(p, /"keep"/);
  const noFocus = buildTriagePrompt({ ...CAMBIO, focus: undefined }, triageCands);
  assert.match(noFocus, /Notícias relevantes sobre Câmbio \(buscas: dólar hoje real/);
});

test("applyTriage: descarta ruído, funde o mesmo fato na 1ª e respeita a ordem pedida", () => {
  const out = applyTriage('```json\n{"keep":[{"ids":[3]},{"ids":[0,2]}]}\n```', triageCands)!;
  assert.equal(out.length, 2);
  assert.equal(out[0].story.title, "Copom mantém Selic");
  assert.equal(out[1].story.title, "Dólar fecha praticamente estável a R$ 5,58 após PIB");
  assert.equal(out[1].articles.length, 2, "as fontes das duas manchetes do mesmo fato ficam juntas");
  assert.equal(out[1].story.articleIds.length, 2);
  assert.equal(out[1].status, "new", "grupo com algo novo é novo");
  assert.ok(!out.some((x) => /VND/.test(x.story.title)), "câmbio do Vietnã fica de fora");
});

test("applyTriage: ids inválidos/repetidos ignorados; resposta inútil devolve null", () => {
  const out = applyTriage('{"keep":[{"ids":[0,0,99,-1,"2"]},{"ids":[2]},[1]]}', triageCands)!;
  assert.deepEqual(out.map((x) => x.story.title), ["Dólar fecha praticamente estável a R$ 5,58 após PIB", "USD sobe por 5 sessões contra VND"]);
  assert.equal(out[0].articles.length, 2, "\"2\" como texto vale; 2 depois não repete");
  assert.equal(applyTriage("não sei", triageCands), null);
  assert.equal(applyTriage('{"items":[]}', triageCands), null);
  assert.deepEqual(applyTriage('{"keep":[]}', triageCands), [], "nada relevante é resposta válida");
});
