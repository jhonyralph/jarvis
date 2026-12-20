#!/usr/bin/env node
/**
 * Extrator do catálogo de tradução da aplicação (pt → en/es).
 *
 * POR QUE EXISTE
 * A tela do Jarvis tem milhares de textos em português escritos direto no código — fora da tabela
 * `I18N` — e o Hub gera mensagens que chegam à tela sempre em português. Em vez de trocar texto por
 * texto no código, o catálogo guarda cada frase de origem com a tradução; o tradutor da tela
 * (`apps/hub/web/i18n.js`) troca o texto na hora em que aparece. Este script acha as frases.
 *
 * Usa o parser do TypeScript (não regex): só pega literais de verdade, ignora comentários e
 * expressões regulares, e transforma `Erro: ${x}` e `'Sessão '+nome+' encerrada'` em modelos com
 * lacunas (`Erro: {0}`, `Sessão {0} encerrada`).
 *
 *   node scripts/i18n/extract.mjs              → grava scripts/i18n/source.json (frases + onde aparecem)
 *   node scripts/i18n/extract.mjs --missing    → lista só as frases sem tradução no catálogo
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(join(ROOT, "package.json"));
const ts = require("typescript");

// Português: acento típico ou palavra funcional comum. Frase só com nome próprio/código não entra.
// Fronteira de palavra que entende acento: o \b do JavaScript acha que "õ" não é letra, então
// "padrões" virava "padr|ões" e o "es" do fim contava como espanhol.
const W = (words, flags = "iu") => new RegExp(`(?<![\\p{L}\\p{N}_])(${words})(?![\\p{L}\\p{N}_])`, flags);
const PT_WORDS = "não|nao|sessão|sessões|máquina|máquinas|você|para|com|sem|uma|um|dos|das|da|em|de|está|ainda|agora|abrir|fechar|salvar|enviar|carregando|erro|falha|nenhum|nenhuma|aqui|isso|esta|este|pelo|pela|quando|como|mais|menos|ou|e|ao|aos|na|nos|nas|que|já|só|seu|sua|tudo|todos|todas|arquivo|arquivos|pasta|usuário|configurar|ajustes|tarefa|tarefas|nova|novo|novas|novos|sim|nome|hoje|ontem|dia|dias|hora|horas|ativo|ativa|modo|tema|idioma|ajuda|conta|senha|sair|ver|voltar|novamente|conversa|conversas|projeto|projetos|fila|voz|sobre|pronto|feito|lista|trabalho|trabalhos|rotina|rotinas|eventos|clima|padrão|padrões|atual|nunca|sempre|cada|outro|outra|outros|outras|depois|antes|entre|até|após|desligado|desligada|ligado|ligada|fixo|fixa|pendente|pendentes|aguardando|resumo|escuta|fala|ouvindo|rodada|recado|cofre|fonte|fontes|acompanhar|atalhos|mensagem|mensagens|imagem|imagens|origem|destino|tamanho|enviando|buscando|salvando";
const PT_MARK = new RegExp(`[ãõçáéíóúâêôàÃÕÇÁÉÍÓÚÂÊÔ]|${W(PT_WORDS).source}`, "iu");
// Rótulo de uma palavra sem acento ("Arquivar", "Tentar", "Gerando…"): pelo jeito da palavra. Os
// finais -ar/-ir/-ndo/-ado… quase não existem em inglês; os que existem ficam na lista de exceção.
const PT_SUFFIX = /(?<![\p{L}])[\p{L}]{2,}(ar|ir|ndo|ado|ada|ados|adas|ido|ida|idos|idas|mente|agem|eiro|eira|dade|dades|ões|ção)(?![\p{L}])/iu;
const EN_SUFFIX_WORDS = new Set("bar car clear star near year similar regular sidebar toolbar topbar navbar calendar dollar scalar radar solar polar linear grammar avatar sugar collar pillar cellar familiar nuclear particular popular singular circular modular tabular cellular vinegar dir air pair hair stair fair chair their affair repair despair undo commando crescendo tornado avocado lambda canada armada colorado nevada florida apparently basically currently recently finally really usually actually only family".split(" "));
// Sem "do"/"no"/"se": existem em inglês e espanhol e puxavam textos que já estão traduzidos.
const MAX_LEN = 600; // prompts para as IAs são longos e não vão para a tela

const PT_STRONG = new RegExp(`[ãõç]|${W("não|você|vocês|sessão|sessões|máquina|máquinas|também|então|está|são|uma|umas|dos|das|pelo|pela|nenhum|nenhuma|isso|isto|aqui|agora|ainda|já|até|após|só|em|ao|aos").source}|ção(?![\\p{L}])|ções(?![\\p{L}])|ões(?![\\p{L}])`, "giu");
const ES_STRONG = new RegExp(`[ñ¿¡]|${W("el|los|las|del|en|la|lo|es|una|sin|con|solo|sólo|puedes|usa|úsalo|también|aquí|ahora|ninguna|ninguno|todavía|después|qué|cómo|cuando|pero|muy|nuevo|nueva|tras|abajo|arriba|siempre|puede|pueden|hay|ya|y").source}|ción(?![\\p{L}])|ciones(?![\\p{L}])`, "giu");
/** Texto já em espanhol (tabelas de ajuda com as 3 línguas lado a lado) não é frase de origem. */
export function looksSpanish(s) {
  const pt = (String(s).match(PT_STRONG) || []).length;
  const es = (String(s).match(ES_STRONG) || []).length;
  return es > 0 && es >= pt;
}

function ptBySuffix(t) {
  const m = t.match(PT_SUFFIX);
  return !!m && !EN_SUFFIX_WORDS.has(m[0].toLowerCase());
}

export function isPortugueseUi(s) {
  const t = String(s || "").replace(/\{\d+\}/g, " ").trim();
  if (t.length < 2 || t.length > MAX_LEN) return false;
  if (!/[A-Za-zÀ-ÿ]{2}/.test(t)) return false;
  // Chave, caminho, id, classe CSS — mas um rótulo de uma palavra ("Arquivar") também tem essa cara:
  // passa só se começar maiúsculo, sem maiúscula no meio (camelCase) e com jeito de português.
  if (/^[\w$.:/\\#@-]+$/.test(t) && !/[À-ÿ]/.test(t)) return /^[A-Z][a-z]+$/.test(t) && ptBySuffix(t);
  if (/^(https?:|\.?\/|[a-z]+\/[a-z]+)/i.test(t) && !/\s/.test(t)) return false;
  if (/^\[[\w-]+(=|\])/.test(t)) return false; // seletor CSS ([data-panel="voz"])
  if (looksSpanish(t)) return false;
  return PT_MARK.test(t) || ptBySuffix(t);
}

// O navegador mostra "“" para &ldquo; — a frase do catálogo precisa ser a que aparece na tela.
const ENTITIES = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", hellip: "…", mdash: "—", ndash: "–", middot: "·", laquo: "«", raquo: "»", copy: "©", reg: "®", times: "×", rarr: "→", larr: "←", bull: "•" };
export function decodeEntities(str) {
  return String(str).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Arquivos que podem levar texto à tela. Testes, vendor e o próprio catálogo ficam de fora. */
export function sourceFiles() {
  const out = [];
  const walk = (dir, exts, recurse) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) { if (recurse && !["node_modules", "vendor", "dist", "fixtures"].includes(name)) walk(p, exts, recurse); continue; }
      if (!exts.includes(extname(name))) continue;
      if (/\.(test|spec|e2e\.test|integration\.test)\.(ts|js|mjs)$/.test(name)) continue;
      if (/^(i18n-catalog|sw)\.js$/.test(name)) continue;
      out.push(p);
    }
  };
  walk(join(ROOT, "apps/hub/web"), [".js", ".html"], false);
  walk(join(ROOT, "apps/hub/src"), [".ts"], false);
  walk(join(ROOT, "apps/runner/src"), [".ts"], false);
  walk(join(ROOT, "packages/core/src"), [".ts"], true);
  // desktop/ NÃO entra: o shell Electron tem tabelas próprias (desktop/src/shared/i18n.js), porque o
  // pacote do desktop não carrega o catálogo da web.
  return out;
}

/** Chamadas cujo texto nunca vai para a tela (log, depuração, telemetria). */
const LOG_CALLEE = /^(console\.\w+|log\.(trace|debug|info|warn|error)|logger\.\w+|debug|dlog)$/;

function calleeName(node) {
  const e = node.expression;
  if (!e) return "";
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return `${ts.isIdentifier(e.expression) ? e.expression.text : "?"}.${e.name.text}`;
  return "";
}

function insideLogCall(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && LOG_CALLEE.test(calleeName(p))) return true;
    if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

/** Texto de um literal ou modelo, com `{n}` no lugar de cada expressão. */
function templateText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let s = node.head.text, i = 0;
    for (const span of node.templateSpans) s += `{${i++}}` + span.literal.text;
    return s;
  }
  return null;
}

/** `'a' + x + 'b'` → "a{0}b" quando a cadeia mistura texto e expressão. */
function concatText(node) {
  const parts = [];
  const flat = (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) { flat(n.left); flat(n.right); return; }
    if (ts.isParenthesizedExpression(n)) { flat(n.expression); return; }
    parts.push(n);
  };
  flat(node);
  if (parts.length < 2) return null;
  let s = "", i = 0, literal = 0;
  for (const p of parts) {
    const t = templateText(p);
    if (t !== null && !ts.isTemplateExpression(p)) { s += t; literal++; }
    else s += `{${i++}}`;
  }
  return literal ? s : null;
}

/** Nas tabelas de tradução já existentes, o que está em inglês/espanhol não é frase de origem. */
function insideForeignTable(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && (p.name.text === "en" || p.name.text === "es") && ts.isObjectLiteralExpression(p.initializer)) return true;
    if (ts.isCallExpression(p)) {
      const txt = p.expression.getText();
      if (/^Object\.assign$/.test(txt) && p.arguments[0] && /^I18N\.(en|es)$/.test(p.arguments[0].getText())) return true;
    }
    // personalText(['pt','en','es']) e afins: só o 1º item é português.
    if (ts.isArrayLiteralExpression(p) && p.elements.length === 3 && p.parent && ts.isCallExpression(p.parent)) {
      const idx = p.elements.indexOf(node);
      if (idx > 0) return true;
    }
  }
  return false;
}

/** No servidor, só texto que chega à tela: erro, mensagem, aviso, título, rótulo, notificação. */
const SCREEN_KEYS = new Set(["message", "error", "reason", "notice", "label", "title", "detail", "hint", "summary", "body", "text", "status", "warning", "description", "log"]);
const SCREEN_CALLS = /^(notifyEvent|notice|toast|sendError|reject|fail|updateMachineNotice|broadcastNotice|say)$|\.(notice|reject)$/;
function reachesScreen(node) {
  for (let p = node.parent, depth = 0; p && depth < 6; p = p.parent, depth++) {
    if (ts.isNewExpression(p) && /Error$/.test(p.expression.getText())) return true;
    if (ts.isThrowStatement(p)) return true;
    if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && SCREEN_KEYS.has(p.name.text)) return true;
    if (ts.isCallExpression(p) && SCREEN_CALLS.test(calleeName(p))) return true;
    if (ts.isFunctionLike(p) || ts.isBlock(p)) return false;
  }
  return false;
}

function scanCode(file, rel, add) {
  // notifyFormat.ts monta título/corpo das notificações em variáveis locais (o filtro de "chega à
  // tela" não enxerga): todo texto dele vai para o aparelho, então entra inteiro.
  const serverSide = /^(apps\/hub\/src|apps\/runner\/src|packages\/core\/src)\//.test(rel) && rel !== "apps/hub/src/notifyFormat.ts";
  const kind = file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, kind);
  const line = (n) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
      && !(ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
      const c = concatText(node);
      if (c && !insideLogCall(node) && !insideForeignTable(node) && (!serverSide || reachesScreen(node))) add(c, `${rel}:${line(node)}`);
    }
    const t = templateText(node);
    if (t !== null) {
      const isKey = node.parent && (ts.isPropertyAssignment(node.parent) && node.parent.name === node);
      const isIndex = node.parent && ts.isElementAccessExpression(node.parent);
      if (!isKey && !isIndex && !insideLogCall(node) && !insideForeignTable(node) && (!serverSide || reachesScreen(node))) add(t, `${rel}:${line(node)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
}

function scanHtml(file, rel, add) {
  const html = readFileSync(file, "utf8");
  // Scripts e estilos embutidos: o JS embutido é varrido como código.
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const tmp = ts.createSourceFile(file + ".inline.js", m[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = (node) => { const t = templateText(node); if (t !== null && !insideLogCall(node)) add(t, rel); ts.forEachChild(node, visit); };
    visit(tmp);
  }
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, (s) => s.replace(/[^\n]/g, " ")).replace(/<style[\s\S]*?<\/style>/gi, (s) => s.replace(/[^\n]/g, " "));
  const lineOf = (i) => body.slice(0, i).split("\n").length;
  // Texto entre tags (o que já tem data-i18n é traduzido pela tabela I18N e fica de fora).
  for (const m of body.matchAll(/<([a-z][\w-]*)([^>]*)>([^<]+)/gi)) {
    if (/\bdata-i18n=/.test(m[2])) continue;
    const text = decodeEntities(m[3]).replace(/\s+/g, " ").trim();
    if (text) add(text, `${rel}:${lineOf(m.index)}`);
  }
  // Texto depois de uma tag de fechamento (ex.: "</b> texto")
  for (const m of body.matchAll(/<\/[a-z][\w-]*>([^<]+)/gi)) {
    const text = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
    if (text) add(text, `${rel}:${lineOf(m.index)}`);
  }
  for (const m of body.matchAll(/\s(title|placeholder|aria-label|alt)=(?:"([^"]+)"|'([^']+)')/gi)) {
    const tagStart = body.lastIndexOf("<", m.index);
    const tag = body.slice(tagStart, body.indexOf(">", m.index));
    const key = { title: "data-i18n-title", placeholder: "data-i18n-ph", "aria-label": "data-i18n-aria", alt: "data-i18n-alt" }[m[1].toLowerCase()];
    if (tag.includes(key + "=")) continue;
    add(decodeEntities(m[2] ?? m[3]), `${rel}:${lineOf(m.index)}`);
  }
}

export function extract(opts = {}) {
  const found = new Map();
  for (const file of sourceFiles()) {
    const rel = relative(ROOT, file).replace(/\\/g, "/");
    const add = (raw, where, plain = false) => {
      let str = String(raw);
      // Pedaço que começa NO MEIO de uma tag (`" title="…">texto`, de uma concatenação de HTML):
      // completa a abertura para o corte abaixo tratar atributo e texto como em qualquer tag.
      if (!plain && /^[^<>]*\s[\w-]+=["'][^"']*["'][^<>]*>/.test(str)) str = "<x " + str;
      else if (!plain && /^[^<>]*["']\s*\/?>/.test(str)) str = str.replace(/^[^<>]*>/, "");
      // HTML montado em texto: o tradutor vê o TEXTO de cada nó, não a marcação. Uma tag aberta sem
      // fechamento (fim da string) também é cortada, senão o pedaço voltaria aqui para sempre.
      if (!plain && /<\/?[a-z][\w-]*[\s>\/]/i.test(str)) {
        for (const a of str.matchAll(/\s(?:title|placeholder|aria-label|alt)=(?:"([^"]+)"|'([^']+)')/gi)) add(a[1] ?? a[2], where, true);
        for (const seg of str.replace(/<[^>]*(>|$)/g, "\u0000").split("\u0000")) add(seg, where, true);
        return;
      }
      const s = decodeEntities(str).replace(/\s+/g, " ").trim();
      if (!isPortugueseUi(s)) { if (opts.rejected) opts.rejected.push([s, where]); return; }
      const e = found.get(s) || { src: s, at: [] };
      if (e.at.length < 5) e.at.push(where);
      found.set(s, e);
    };
    try { file.endsWith(".html") ? scanHtml(file, rel, add) : scanCode(file, rel, add); }
    catch (err) { console.error(`[i18n] falha lendo ${rel}: ${err.message}`); }
  }
  return [...found.values()].sort((a, b) => a.src.localeCompare(b.src, "pt"));
}

/** Catálogo atual: { "frase pt": ["en", "es"] }. */
export function loadCatalog() {
  const p = join(ROOT, "apps/hub/web/i18n-catalog.js");
  if (!existsSync(p)) return {};
  const raw = readFileSync(p, "utf8");
  const json = raw.slice(raw.indexOf("{", raw.indexOf("JARVIS_I18N_CATALOG")), raw.lastIndexOf("}") + 1);
  return JSON.parse(json);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const items = extract();
  if (process.argv.includes("--missing")) {
    const cat = loadCatalog();
    const miss = items.filter((i) => !cat[i.src]);
    for (const m of miss) console.log(`${m.src}    (${m.at[0]})`);
    console.error(`${miss.length} frase(s) sem tradução de ${items.length}.`);
    process.exit(miss.length ? 1 : 0);
  }
  writeFileSync(join(ROOT, "scripts/i18n/source.json"), JSON.stringify(items, null, 1) + "\n");
  const by = {};
  for (const i of items) { const k = i.at[0].split("/").slice(0, 3).join("/").replace(/:\d+$/, ""); by[k] = (by[k] || 0) + 1; }
  console.log(`${items.length} frases únicas`);
  for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`  ${v}\t${k}`);
}
