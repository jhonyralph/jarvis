import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error — script .mjs sem tipos
import { extract, loadCatalog } from "../../../scripts/i18n/extract.mjs";
// @ts-expect-error — script .mjs sem tipos
import { checkPair } from "../../../scripts/i18n/check-chunk.mjs";

/*
 * Guarda da tradução: toda frase em português que pode chegar à tela precisa estar no catálogo com
 * inglês e espanhol. Sem isto, cada texto novo escrito direto no código voltava a aparecer em
 * português para quem usa o Jarvis em outro idioma — exatamente o defeito que o catálogo corrigiu.
 * Para resolver uma falha: node scripts/i18n/extract.mjs --missing  (e veja scripts/i18n/README.md).
 */
test("toda frase da interface tem tradução para inglês e espanhol", () => {
  const catalog = loadCatalog() as Record<string, [string, string]>;
  const missing = (extract() as Array<{ src: string; at: string[] }>).filter((i) => !catalog[i.src]);
  assert.deepEqual(missing.slice(0, 15).map((m) => `${m.src}  (${m.at[0]})`), [],
    `${missing.length} frase(s) sem tradução — rode: node scripts/i18n/extract.mjs --missing`);
});

test("traduções do catálogo preservam lacunas e espaços", () => {
  const catalog = loadCatalog() as Record<string, [string, string]>;
  const bad = Object.entries(catalog).flatMap(([src, pair]) => (checkPair(src, pair) as string[]).map((p) => `${p}: ${src}`));
  assert.deepEqual(bad.slice(0, 15), []);
});
