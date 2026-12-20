#!/usr/bin/env node
/**
 * Pares já traduzidos na tabela I18N do app (mesma chave em pt/en/es) — fonte de consistência para o
 * catálogo: um termo que a interface já traduz de um jeito não pode ganhar outra tradução no catálogo.
 * Também devolve os pares para pré-preencher o catálogo sem gastar tradução.
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const ts = createRequire(join(ROOT, "package.json"))("typescript");

export function existingPairs() {
  const file = join(ROOT, "apps/hub/web/app.js");
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const tables = { pt: {}, en: {}, es: {} };
  const take = (lang, obj) => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null;
      const v = p.initializer;
      if (key && (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v))) tables[lang][key] = v.text;
    }
  };
  const visit = (node) => {
    // const I18N = { pt:{...}, en:{...}, es:{...} }
    if (ts.isVariableDeclaration(node) && node.name.getText() === "I18N" && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      for (const p of node.initializer.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && tables[p.name.text] && ts.isObjectLiteralExpression(p.initializer)) take(p.name.text, p.initializer);
      }
    }
    // Object.assign(I18N.pt, {...})
    if (ts.isCallExpression(node) && node.expression.getText() === "Object.assign" && node.arguments.length === 2) {
      const m = /^I18N\.(pt|en|es)$/.exec(node.arguments[0].getText());
      if (m && ts.isObjectLiteralExpression(node.arguments[1])) take(m[1], node.arguments[1]);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  const pairs = {};
  for (const [k, pt] of Object.entries(tables.pt)) {
    const en = tables.en[k], es = tables.es[k];
    if (en && es && pt.trim()) pairs[pt.replace(/\s+/g, " ").trim()] = [en.replace(/\s+/g, " ").trim(), es.replace(/\s+/g, " ").trim()];
  }
  return { pairs, counts: Object.fromEntries(Object.entries(tables).map(([l, t]) => [l, Object.keys(t).length])) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { pairs, counts } = existingPairs();
  console.log("chaves por idioma:", counts, "pares completos:", Object.keys(pairs).length);
}
