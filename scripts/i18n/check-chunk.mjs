#!/usr/bin/env node
/**
 * Confere um bloco traduzido: `node scripts/i18n/check-chunk.mjs <n>` lê work/in-<n>.json e
 * work/out-<n>.json. Toda frase de entrada precisa de [en, es]; marcadores {n} iguais aos da origem;
 * espaço inicial/final preservado. Sai com código 1 e lista os problemas, se houver.
 */
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function checkPair(src, tr) {
  const problems = [];
  if (!Array.isArray(tr) || tr.length !== 2) return ["precisa ser [en, es]"];
  const ph = (s) => (String(s).match(/\{\d+\}/g) || []).sort().join(",");
  ["en", "es"].forEach((lang, i) => {
    const t = tr[i];
    if (typeof t !== "string" || !t.trim()) { problems.push(`${lang}: vazio`); return; }
    if (ph(t) !== ph(src)) problems.push(`${lang}: marcadores ${ph(t) || "-"} ≠ origem ${ph(src) || "-"}`);
    if (/^\s/.test(src) !== /^\s/.test(t)) problems.push(`${lang}: espaço inicial diferente da origem`);
    if (/\s$/.test(src) !== /\s$/.test(t)) problems.push(`${lang}: espaço final diferente da origem`);
  });
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const n = process.argv[2];
  const dir = join(dirname(fileURLToPath(import.meta.url)), "work");
  const inp = JSON.parse(readFileSync(join(dir, `in-${n}.json`), "utf8"));
  const outFile = join(dir, `out-${n}.json`);
  if (!existsSync(outFile)) { console.error(`falta ${outFile}`); process.exit(1); }
  let out;
  try { out = JSON.parse(readFileSync(outFile, "utf8")); } catch (e) { console.error(`JSON inválido: ${e.message}`); process.exit(1); }
  let bad = 0;
  for (const { src } of inp) {
    if (!(src in out)) { console.log(`FALTA: ${JSON.stringify(src)}`); bad++; continue; }
    for (const p of checkPair(src, out[src])) { console.log(`${p}: ${JSON.stringify(src)}`); bad++; }
  }
  const extra = Object.keys(out).filter((k) => !inp.some((i) => i.src === k));
  if (extra.length) { console.log(`${extra.length} chave(s) que não estão na entrada (a chave tem que ser a frase de origem EXATA):`); extra.slice(0, 10).forEach((k) => console.log("  " + JSON.stringify(k))); bad += extra.length; }
  console.log(bad ? `${bad} problema(s) em ${inp.length} frases` : `OK: ${inp.length} frases`);
  process.exit(bad ? 1 : 0);
}
