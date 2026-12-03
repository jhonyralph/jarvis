/**
 * Radar de notícias (NEWS-00, N1): coleta por tema, agrupa a mesma história, resume com cada frase
 * apontando para o artigo de onde saiu, confere o resumo contra as fontes e guarda um relatório por
 * tema por dia em ~/.jarvis/news. A lógica pura (parse, agrupamento, ranking, prompts, checagem) mora
 * em @jarvis/core (news.ts); aqui ficam só rede, disco, agenda e mensagens.
 *
 * Regras que este arquivo garante (spec seção 4):
 *  - RN-N6: cada fonte falha sozinha (prazo curto, limite de bytes) e nunca derruba as outras;
 *  - RN-N8: nada de leitura grande síncrona — arquivos pequenos por dia/tema, com retenção;
 *  - rodar de novo no mesmo dia SOMA ao relatório do dia (as histórias já entregues não somem nem são
 *    resumidas outra vez), em vez de sobrescrevê-lo com "nada novo".
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  readJson, writeJsonAtomic,
  DEFAULT_NEWS_TOPICS, NEWS_TRIAGE_MAX_CANDIDATES, applyGrounding, applyTriage, buildTriagePrompt, articleId, buildGroundingPrompt, buildNewsSummaryPrompt, canonicalUrl, classifyStories,
  cleanTitle, clusterArticles, extractArticleText, googleNewsSearchUrl, isMuted, newsDateKey, parseFeed, parseNewsSummary, rankStories,
  type NewsArticle, type NewsReport, type NewsReportItem, type NewsStory, type NewsSummaryInput, type NewsTopic,
} from "@jarvis/core";

export interface NewsConfig { enabled: boolean; collectAt: string; notifyAt: string; lastRunDate?: string; lastNotifyDate?: string }
export type NewsEvent =
  | { t: "news_progress"; running: boolean; topicId?: string; topicName?: string; done: number; total: number }
  | { t: "news_updated"; date: string; topicIds: string[] };

export interface NewsDeps {
  /** Uma chamada de IA texto→texto (o Hub usa a one-shot dos resumos). Pode demorar; pode falhar. */
  llm: (prompt: string) => Promise<string>;
  dir?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  onEvent?: (event: NewsEvent) => void;
  log?: (ev: string, fields: Record<string, unknown>) => void;
}

const FEED_TIMEOUT_MS = 15_000;
const FEED_MAX_BYTES = 2 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 10_000;
const PAGE_MAX_BYTES = 1_500_000;
const MAX_ARTICLES_PER_TOPIC = 80;
/** Por fonte: o "What's New" da AWS publica ~100 itens e sozinho enchia o teto do tema Cloud. */
const MAX_ARTICLES_PER_SOURCE = 15;
const MAX_AGE_MS = 36 * 3600_000;
const STORY_RETENTION_MS = 30 * 86_400_000;
const ARTICLE_RETENTION_DAYS = 30;
const REPORT_RETENTION_DAYS = 180;
const MAX_ITEMS_PER_DAY = 8;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class NewsService {
  readonly dir: string;
  private readonly llm: NewsDeps["llm"];
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly onEvent: (event: NewsEvent) => void;
  private readonly log: (ev: string, fields: Record<string, unknown>) => void;
  private running: Promise<void> | null = null;
  private progress: { topicId?: string; topicName?: string; done: number; total: number } | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(deps: NewsDeps) {
    this.dir = deps.dir || join(process.env.JARVIS_HOME || homedir(), ".jarvis", "news");
    this.llm = deps.llm;
    this.fetchImpl = deps.fetchImpl || fetch;
    this.now = deps.now || Date.now;
    this.onEvent = deps.onEvent || (() => {});
    this.log = deps.log || (() => {});
    mkdirSync(join(this.dir, "reports"), { recursive: true });
    mkdirSync(join(this.dir, "articles"), { recursive: true });
  }

  // ---------------- armazenamento ----------------
  private file(name: string): string { return join(this.dir, name); }
  topics(): NewsTopic[] {
    const path = this.file("topics.json");
    if (!existsSync(path)) { writeJsonAtomic(path, DEFAULT_NEWS_TOPICS, { pretty: true }); return DEFAULT_NEWS_TOPICS.map((t) => ({ ...t })); }
    return readJson<NewsTopic[]>(path, []).filter((t) => t && typeof t.id === "string");
  }
  config(): NewsConfig {
    const c = readJson<Partial<NewsConfig>>(this.file("config.json"), {});
    return { enabled: c.enabled !== false, collectAt: HHMM.test(String(c.collectAt)) ? String(c.collectAt) : "08:00", notifyAt: HHMM.test(String(c.notifyAt)) ? String(c.notifyAt) : "08:30", lastRunDate: c.lastRunDate, lastNotifyDate: c.lastNotifyDate };
  }
  private saveConfig(c: NewsConfig): void { writeJsonAtomic(this.file("config.json"), c, { pretty: true }); }
  private stories(): NewsStory[] { return readJson<NewsStory[]>(this.file("stories.json"), []); }
  private saveStories(list: NewsStory[]): void {
    const cutoff = this.now() - STORY_RETENTION_MS;
    writeJsonAtomic(this.file("stories.json"), list.filter((s) => s.lastSeen >= cutoff));
  }
  report(date: string, topicId: string): NewsReport | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[\w-]{1,40}$/.test(topicId)) return null;
    return readJson<NewsReport | null>(join(this.dir, "reports", date, topicId + ".json"), null);
  }
  reports(date: string): NewsReport[] {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const folder = join(this.dir, "reports", date);
    if (!existsSync(folder)) return [];
    const order = new Map(this.topics().map((t, i) => [t.id, i]));
    return readdirSync(folder).filter((f) => f.endsWith(".json"))
      .map((f) => readJson<NewsReport | null>(join(folder, f), null)).filter((r): r is NewsReport => !!r)
      .sort((a, b) => (order.get(a.topicId) ?? 99) - (order.get(b.topicId) ?? 99));
  }
  dates(limit = 30): string[] {
    const folder = join(this.dir, "reports");
    return existsSync(folder) ? readdirSync(folder).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(0, limit) : [];
  }
  /** Artigos guardados do dia — base das perguntas de acompanhamento (N3) e da checagem. */
  articles(date: string): NewsArticle[] { return readJson<NewsArticle[]>(join(this.dir, "articles", date + ".json"), []); }

  saveTopic(input: unknown): NewsTopic {
    const topic = validateTopic(input);
    const list = this.topics();
    const i = list.findIndex((t) => t.id === topic.id);
    if (i >= 0) list[i] = topic; else list.push(topic);
    writeJsonAtomic(this.file("topics.json"), list, { pretty: true });
    return topic;
  }
  removeTopic(id: string): void {
    writeJsonAtomic(this.file("topics.json"), this.topics().filter((t) => t.id !== id), { pretty: true });
  }
  setConfig(patch: Partial<NewsConfig>): NewsConfig {
    const c = this.config();
    if (typeof patch.enabled === "boolean") c.enabled = patch.enabled;
    for (const k of ["collectAt", "notifyAt"] as const) {
      if (patch[k] !== undefined) { if (!HHMM.test(String(patch[k]))) throw new Error(`horário inválido: ${String(patch[k])} (use HH:MM)`); c[k] = String(patch[k]); }
    }
    this.saveConfig(c);
    return c;
  }

  state() {
    return { t: "news_state" as const, config: this.config(), topics: this.topics(), dates: this.dates(), running: !!this.running, progress: this.progress };
  }

  // ---------------- agenda ----------------
  start(): void {
    if (this.timer) return;
    this.prune();
    // Mesmo esquema das rotinas: tique a cada 30 s. ">=" e não "==" para recuperar o dia se o Hub
    // estava desligado às 08:00 (sobe às 09:10 e coleta na hora).
    this.timer = setInterval(() => { void this.tick(); }, 30_000);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  private async tick(): Promise<void> {
    const c = this.config();
    if (!c.enabled || this.running) return;
    const now = new Date(this.now()), today = newsDateKey(now.getTime());
    if (c.lastRunDate === today) return;
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    if (hhmm < c.collectAt) return;
    this.saveConfig({ ...c, lastRunDate: today }); // carimba ANTES: falha não vira laço de 30 em 30 s
    await this.runAll();
  }

  /** Roda a coleta (todos os temas ativos ou um só). Devolve quando terminar; chamadas paralelas esperam a mesma. */
  runAll(topicId?: string): Promise<void> {
    if (this.running) return this.running;
    this.running = this.doRun(topicId).finally(() => { this.running = null; this.progress = null; this.onEvent({ t: "news_progress", running: false, done: 0, total: 0 }); });
    return this.running;
  }

  private async doRun(topicId?: string): Promise<void> {
    const topics = this.topics().filter((t) => t.enabled && (!topicId || t.id === topicId));
    const date = newsDateKey(this.now());
    const done: string[] = [];
    for (let i = 0; i < topics.length; i++) {
      const topic = topics[i];
      this.progress = { topicId: topic.id, topicName: topic.name, done: i, total: topics.length };
      this.onEvent({ t: "news_progress", running: true, ...this.progress });
      const t0 = this.now();
      try {
        const report = await this.runTopic(topic, date);
        done.push(topic.id);
        this.log("news_topic", { topic: topic.id, items: report.items.length, grounded: report.items.filter((x) => x.grounded).length, errors: report.errors?.length || 0, ms: this.now() - t0 });
      } catch (e) {
        this.log("news_topic_failed", { topic: topic.id, error: String((e as Error)?.message || e).slice(0, 300) });
      }
    }
    this.prune();
    this.onEvent({ t: "news_updated", date, topicIds: done });
  }

  /** Um tema: coleta → agrupa → classifica → ordena → resume → confere → guarda. */
  async runTopic(topic: NewsTopic, date: string): Promise<NewsReport> {
    const now = this.now();
    const errors: string[] = [];
    const urls = [...topic.queries.map((q) => googleNewsSearchUrl(q, topic.lang, "1d")), ...topic.feeds];
    const fetched = await mapLimit(urls, 4, async (url) => {
      try { return parseFeed(await this.fetchText(url, FEED_TIMEOUT_MS, FEED_MAX_BYTES), url); }
      catch (e) { errors.push(`${shortUrl(url)}: ${String((e as Error)?.message || e).slice(0, 120)}`); return []; }
    });
    const seen = new Set<string>();
    const articles: NewsArticle[] = [];
    const perSource = fetched.map((items, i) => items
      .filter((item) => !(item.publishedAt && now - item.publishedAt > MAX_AGE_MS))
      .filter((item) => !(isReleaseFeed(urls[i]) && isPrerelease(item.title)))
      .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))
      .slice(0, MAX_ARTICLES_PER_SOURCE));
    for (const item of perSource.flat().sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))) {
      if (isMuted(item, topic.mute)) continue;
      const id = articleId(item.url);
      if (seen.has(id)) continue;
      seen.add(id);
      articles.push({ ...item, title: cleanTitle(item.title, item.source), url: canonicalUrl(item.url), id, topicId: topic.id, fetchedAt: now });
      if (articles.length >= MAX_ARTICLES_PER_TOPIC) break;
    }
    const byId = new Map(articles.map((a) => [a.id, a]));
    const history = this.stories();
    const classified = classifyStories(topic.id, clusterArticles(articles), history.filter((s) => s.topicId === topic.id), now);
    const existing = this.report(date, topic.id);
    const already = new Set((existing?.items || []).map((x) => x.storyId));
    const room = Math.max(0, Math.min(topic.maxStories || 5, MAX_ITEMS_PER_DAY - already.size));
    const ranked = rankStories(classified, byId, now).filter((x) => !already.has(x.story.id));
    // O ranking premia nº de veículos: um anúncio OFICIAL (What's New da AWS, release do GitHub) tem uma
    // fonte só e nunca chegava à triagem — na 1ª coleta real o tema Cloud só trouxe imprensa. Reserva
    // vagas para histórias com fonte direta (link que não é do Google Notícias); a triagem decide.
    const direct = (x: { story: NewsStory }) => x.story.articleIds.some((id) => { const a = byId.get(id); return !!a && !/news\.google\.com/i.test(a.url); });
    const head = ranked.slice(0, Math.ceil(NEWS_TRIAGE_MAX_CANDIDATES * 0.6));
    const pool = [...head, ...ranked.filter((x) => !head.includes(x) && direct(x)), ...ranked.filter((x) => !head.includes(x) && !direct(x))];
    const candidates: NewsSummaryInput[] = pool
      .slice(0, NEWS_TRIAGE_MAX_CANDIDATES)
      .map((x) => ({ ...x, articles: x.story.articleIds.map((id) => byId.get(id)).filter((a): a is NewsArticle => !!a) }));

    let note: string | undefined;
    // Triagem: descarta o que foge do foco do tema e junta o mesmo fato contado com outras palavras.
    // Sem resposta útil da IA, segue o ranking por nº de veículos (melhor que nada).
    let triaged: NewsSummaryInput[] | null = null;
    if (candidates.length && room > 0) {
      try { triaged = applyTriage(await this.llm(buildTriagePrompt(topic, candidates)), candidates); if (!triaged) errors.push("triagem: resposta sem formato útil; usei o ranking"); }
      catch (e) { errors.push("triagem: " + String((e as Error)?.message || e).slice(0, 160)); }
    }
    const picked = (triaged ?? candidates).slice(0, room);
    if (triaged && !triaged.length && !existing?.items.length) note = "Nada relevante para o foco deste tema hoje.";

    // Texto dos artigos das histórias escolhidas (só links diretos: o do Google News é um redirecionamento).
    await mapLimit(picked.flatMap((x) => x.articles.filter((a) => !/news\.google\.com/i.test(a.url)).slice(0, 2)), 4, async (a) => {
      try { a.text = extractArticleText(await this.fetchText(a.url, PAGE_TIMEOUT_MS, PAGE_MAX_BYTES), 4000) || undefined; } catch { /* fica com título + resumo do feed */ }
    });

    let items: NewsReportItem[] = [];
    if (picked.length) {
      const inputs: NewsSummaryInput[] = picked;
      const { prompt, sources } = buildNewsSummaryPrompt(topic, inputs);
      let summaryText = "";
      try { summaryText = await this.llm(prompt); }
      catch (e) { note = "Resumo indisponível agora (a IA falhou); mostrando as manchetes e as fontes."; errors.push("resumo: " + String((e as Error)?.message || e).slice(0, 160)); }
      items = parseNewsSummary(summaryText, inputs, sources);
      if (summaryText && items.some((x) => x.sentences.length)) {
        try { items = applyGrounding(items, await this.llm(buildGroundingPrompt(items, byId))); }
        catch (e) { errors.push("checagem: " + String((e as Error)?.message || e).slice(0, 160)); items = items.map((x) => ({ ...x, grounded: false })); }
      }
    } else if (!existing?.items.length && !note) {
      note = articles.length ? "Sem novidades desde o último relatório." : "Nenhuma fonte respondeu agora.";
    }

    // Histórico: só as histórias ENTREGUES passam a "já vistas". Uma história nova que ficou fora do
    // corte (6ª em diante) não entra — senão nunca apareceria, nem se crescer amanhã.
    const keep = new Map(history.map((s) => [s.id, s]));
    for (const x of picked) keep.set(x.story.id, x.story);
    // O que a triagem DESCARTOU como fora do foco também vira "já visto" (senão volta amanhã e paga
    // triagem de novo). O que ela manteve mas não coube no corte continua livre para aparecer.
    if (triaged) {
      const keptArticles = new Set(triaged.flatMap((x) => x.story.articleIds));
      for (const c of candidates) if (!keep.has(c.story.id) && !c.story.articleIds.some((id) => keptArticles.has(id))) keep.set(c.story.id, c.story);
    }
    for (const x of classified) if (x.status === "seen" && keep.has(x.story.id)) keep.set(x.story.id, x.story);
    this.saveStories([...keep.values()]);
    const dayArticles = new Map(this.articles(date).map((a) => [a.id, a]));
    for (const a of articles) dayArticles.set(a.id, a);
    writeJsonAtomic(join(this.dir, "articles", date + ".json"), [...dayArticles.values()]);

    const report: NewsReport = {
      id: `${date}:${topic.id}`, topicId: topic.id, topicName: topic.name, date, generatedAt: now,
      items: [...(existing?.items || []), ...items],
      note: items.length || existing?.items.length ? (note || existing?.note) : note,
      errors: errors.length ? errors.slice(0, 20) : undefined,
    };
    mkdirSync(join(this.dir, "reports", date), { recursive: true });
    writeJsonAtomic(join(this.dir, "reports", date, topic.id + ".json"), report, { pretty: true });
    return report;
  }

  // ---------------- rede ----------------
  private async fetchText(url: string, timeoutMs: number, maxBytes: number): Promise<string> {
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (compatible; JarvisNews/1.0)", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.body) return "";
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new Error(`resposta maior que ${Math.round(maxBytes / 1024)} KB`); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  // ---------------- retenção ----------------
  prune(): void {
    const cut = (days: number) => newsDateKey(this.now() - days * 86_400_000);
    try {
      for (const d of readdirSync(join(this.dir, "reports"))) if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cut(REPORT_RETENTION_DAYS)) rmSync(join(this.dir, "reports", d), { recursive: true, force: true });
      for (const f of readdirSync(join(this.dir, "articles"))) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < cut(ARTICLE_RETENTION_DAYS)) rmSync(join(this.dir, "articles", f), { force: true });
    } catch { /* retenção é limpeza; nunca derruba a coleta */ }
  }
}

/** Validação do tema vindo da tela (só o dono chega aqui; ainda assim, nada sem limite). */
export function validateTopic(input: unknown): NewsTopic {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const name = String(o.name || "").trim().slice(0, 60);
  if (!name) throw new Error("o tema precisa de um nome");
  const list = (v: unknown, max: number, len: number) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\r?\n/) : [])
    .map((x) => String(x).trim()).filter(Boolean).slice(0, max).map((x) => x.slice(0, len));
  const feeds = list(o.feeds, 20, 500).filter((u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } });
  const queries = list(o.queries, 10, 200);
  if (!queries.length && !feeds.length) throw new Error("o tema precisa de pelo menos uma busca ou um feed");
  const id = /^[\w-]{1,40}$/.test(String(o.id || "")) ? String(o.id) : slug(name);
  return {
    id, name, queries, feeds, mute: list(o.mute, 30, 80),
    lang: o.lang === "en-US" ? "en-US" : "pt-BR",
    focus: String(o.focus || "").trim().slice(0, 600) || undefined,
    enabled: o.enabled !== false,
    maxStories: Math.min(8, Math.max(1, Math.floor(Number(o.maxStories) || 5))),
  };
}

/** Feed de versões do GitHub (`/releases.atom`). */
export function isReleaseFeed(url: string): boolean { return /github\.com\/[^/]+\/[^/]+\/releases(\.atom)?(\?|$)/i.test(url); }
/** Versão de teste (canary, alpha, beta, rc, nightly, dev, preview, snapshot ou "v1.2.3-algo"). Sem
 *  "next": barraria o Next.js estável ("next.js v16.1.0"); o canary dele já cai pelo sufixo. Só vale
 *  para feed de versões e olha só o TÍTULO: o `mute` olha o resumo também e calaria uma versão estável
 *  cujas notas só mencionam "canary". */
export function isPrerelease(title: string): boolean {
  return /\b(canary|alpha|beta|rc|nightly|dev|preview|snapshot)\b/i.test(title)
    || /\bv?\d+\.\d+(\.\d+)?-[0-9a-z]/i.test(title)
    || /\d(a|b|rc)\d+\b/i.test(title); // estilo Python (PEP 440): 0.120.0rc1, 2.13.0b2, 1.0a1
}

function slug(s: string): string {
  const base = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  return (base || "tema") + "-" + Math.random().toString(36).slice(2, 6);
}
function shortUrl(url: string): string { try { const u = new URL(url); return u.hostname + (u.hostname.includes("news.google") ? "?" + (u.searchParams.get("q") || "").slice(0, 40) : u.pathname.slice(0, 40)); } catch { return url.slice(0, 60); } }

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}
