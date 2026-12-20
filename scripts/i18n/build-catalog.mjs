#!/usr/bin/env node
/**
 * Monta apps/hub/web/i18n-catalog.js a partir de:
 *   1) o catálogo atual (preserva traduções já revisadas);
 *   2) os pares já traduzidos da tabela I18N do app;
 *   3) os blocos traduzidos em scripts/i18n/work/out-*.json.
 * A ordem acima é a de precedência inversa: um bloco novo NÃO sobrescreve o que já está no catálogo,
 * a menos que se passe --overwrite.
 *
 *   node scripts/i18n/build-catalog.mjs [--overwrite]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existingPairs } from "./existing-pairs.mjs";
import { loadCatalog, decodeEntities } from "./extract.mjs";
import { checkPair } from "./check-chunk.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const overwrite = process.argv.includes("--overwrite");
const cat = loadCatalog();
const before = Object.keys(cat).length;
let added = 0, rejected = 0;

// Entidade HTML (&ldquo;) nunca chega à tela como texto: a chave tem de ser o caractere já decodificado.
for (const k of Object.keys(cat)) {
  const d = decodeEntities(k);
  if (d !== k) { if (!cat[d]) cat[d] = cat[k].map(decodeEntities); delete cat[k]; }
}

const put = (rawSrc, rawPair, from) => {
  const src = decodeEntities(rawSrc), pair = rawPair.map(decodeEntities);
  if (cat[src] && !overwrite) return;
  const problems = checkPair(src, pair);
  if (problems.length) { rejected++; console.error(`[${from}] recusada ${JSON.stringify(src)}: ${problems.join("; ")}`); return; }
  if (!cat[src]) added++;
  cat[src] = pair;
};

for (const [src, pair] of Object.entries(existingPairs().pairs)) put(src, pair, "tabela I18N");
const work = join(ROOT, "scripts/i18n/work");
if (existsSync(work)) {
  for (const f of readdirSync(work).filter((n) => /^out-\d+\.json$/.test(n)).sort()) {
    const out = JSON.parse(readFileSync(join(work, f), "utf8"));
    for (const [src, pair] of Object.entries(out)) put(src, pair, f);
  }
}

const sorted = Object.fromEntries(Object.entries(cat).sort(([a], [b]) => a.localeCompare(b, "pt")));
const body = JSON.stringify(sorted, null, 0).replace(/\],"/g, '],\n"');
writeFileSync(join(ROOT, "apps/hub/web/i18n-catalog.js"),
  "/* Catálogo de tradução da aplicação: frase em português → [inglês, espanhol].\n" +
  " * GERADO por scripts/i18n/build-catalog.mjs — para traduzir frases novas, veja scripts/i18n/README.md. */\n" +
  "window.JARVIS_I18N_CATALOG = " + body + ";\n");
console.log(`catálogo: ${before} → ${Object.keys(sorted).length} frases (+${added}, ${rejected} recusada(s))`);
