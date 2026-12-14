import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// html-view.js é script de navegador (sem bundler): carrega no vm como os outros módulos da web.
const source = readFileSync(new URL("../web/html-view.js", import.meta.url), "utf8");
function api() { const context = { module: { exports: {} as any }, URL, setTimeout, clearTimeout }; runInNewContext(source, context); return context.module.exports; }

test("html-view: reconhece .html/.htm/.xhtml, ignorando query e âncora", () => {
  const hv = api();
  for (const n of ["a.html", "A.HTM", "x/y/z.xhtml", "rel.html?v=2#topo"]) assert.equal(hv.isHtmlName(n), true, n);
  for (const n of ["a.md", "html", "a.html.txt", "a.pdf", ""]) assert.equal(hv.isHtmlName(n), false, n);
});

test("html-view: file:// vira caminho da máquina (Windows, POSIX, UNC, espaços codificados)", () => {
  const hv = api();
  assert.equal(hv.fileUrlToPath("file:///C:/Users/Jonathan/Workspace/vinna/calls/x/1-Relatorio-Geral.html"), "C:/Users/Jonathan/Workspace/vinna/calls/x/1-Relatorio-Geral.html");
  assert.equal(hv.fileUrlToPath("file:///C:/Meus%20Docs/rel%C3%B3rio.html?x=1#sec"), "C:/Meus Docs/relório.html");
  assert.equal(hv.fileUrlToPath("  FILE:///home/u/r.html  "), "/home/u/r.html");
  assert.equal(hv.fileUrlToPath("file://servidor/pasta/r.html"), "//servidor/pasta/r.html");
  assert.equal(hv.fileUrlToPath("file://localhost/tmp/r.html"), "/tmp/r.html");
  for (const u of ["https://example.com/a.html", "C:/a.html", "javascript:alert(1)", "", "file:///"]) assert.equal(hv.fileUrlToPath(u), null, u);
  assert.equal(hv.isLocalHtmlUrl("file:///C:/a/b.html"), true);
  assert.equal(hv.isLocalHtmlUrl("file:///C:/a/b.pdf"), false);
  assert.equal(hv.isLocalHtmlUrl("https://site/b.html"), false);
});

test("html-view: links da página são classificados sem deixar esquema perigoso passar", () => {
  const hv = api();
  assert.equal(hv.classifyLink("#sec"), "hash");
  for (const h of ["https://x.com", "http://x", "mailto:a@b.c", "tel:123", "//cdn.x/y"]) assert.equal(hv.classifyLink(h), "external", h);
  assert.equal(hv.classifyLink("file:///C:/a.html"), "file");
  for (const h of ["2-Relatorio.html", "../x.pdf", "evidencias/a.png", "/abs/x.html", "C:/x/y.html", "C:\\x\\y.html"]) assert.equal(hv.classifyLink(h), "relative", h);
  for (const h of ["javascript:alert(1)", "data:text/html,x", "about:blank", "chrome://settings", "vbscript:x"]) assert.equal(hv.classifyLink(h), "blocked", h);
  assert.equal(hv.classifyLink(""), "none");
});

test("html-view: link relativo resolve a partir da pasta do arquivo aberto", () => {
  const hv = api();
  const base = "C:/Users/J/vinna/calls/inv/1-Relatorio.html";
  assert.equal(hv.resolvePath(base, "2-Relatorio-IA.html"), "C:/Users/J/vinna/calls/inv/2-Relatorio-IA.html");
  assert.equal(hv.resolvePath(base, "./evidencias/a%20b.png?x#y"), "C:/Users/J/vinna/calls/inv/evidencias/a b.png");
  assert.equal(hv.resolvePath(base, "../../outra/x.pdf"), "C:/Users/J/vinna/outra/x.pdf");
  assert.equal(hv.resolvePath(base, "../../../../../../x.html"), "C:/x.html", "não sobe acima da raiz do drive");
  assert.equal(hv.resolvePath("C:\\a\\b\\r.html", "c.html"), "C:/a/b/c.html");
  assert.equal(hv.resolvePath("/home/u/r.html", "../s/t.html"), "/home/s/t.html");
  assert.equal(hv.resolvePath(base, "D:/x/y.html"), "D:/x/y.html");
  assert.equal(hv.resolvePath(base, "#so-ancora"), null);
  assert.equal(hv.resolvePath("sem-pasta.html", "x.html"), null);
});

test("html-view: a página ganha CSP própria sem rede, logo após o doctype (sem cair em quirks)", () => {
  const hv = api();
  const meta = /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:">/;
  const a = hv.withLockdown("<!doctype html><html><head><title>x</title></head></html>");
  assert.match(a, /^<!doctype html><meta http-equiv="Content-Security-Policy"/); assert.match(a, meta);
  const b = hv.withLockdown("﻿  <!-- gerado -->\n<!DOCTYPE html PUBLIC \"x\"><p>y</p>");
  assert.match(b, /<!DOCTYPE html PUBLIC "x"><meta http-equiv="Content-Security-Policy"[^>]*><style>[^<]*<\/style><p>y<\/p>$/);
  assert.match(hv.withLockdown("<p>sem doctype</p>"), /^<meta http-equiv="Content-Security-Policy"[^>]*><style>[^<]*<\/style><p>sem doctype<\/p>$/);
  // o "caber na tela" de CSS vem ANTES do CSS da página (qualquer regra dela vence) e poupa tabela/pre
  assert.match(hv.withLockdown(null), /^<meta [^>]*><style>html\{overflow-wrap:anywhere\}table,pre\{overflow-wrap:normal\}<\/style>$/);
  assert.doesNotMatch(a, /'self'/, "nem o próprio Hub: caminho relativo não vira pedido");
});

test("html-view: zoom fica entre 50% e 400% e anda por degraus", () => {
  const hv = api();
  assert.equal(hv.clampZoom(0.1), 0.5); assert.equal(hv.clampZoom(9), 4); assert.equal(hv.clampZoom("x"), 1); assert.equal(hv.clampZoom(-2), 1); assert.equal(hv.clampZoom(1.234), 1.23);
  assert.equal(hv.stepZoom(1, 1), 1.1); assert.equal(hv.stepZoom(1, -1), 0.9); assert.equal(hv.stepZoom(1.3, 1), 1.5); assert.equal(hv.stepZoom(1.3, -1), 1.25);
  assert.equal(hv.stepZoom(4, 1), 4); assert.equal(hv.stepZoom(0.5, -1), 0.5);
});

test("html-view: UI liga o módulo sem travar o app e só desvia o 🌐 no celular", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  // defer: app.js roda antes do módulo, então o app só pode buscá-lo na hora do uso
  assert.match(html, /<script src="\/html-view\.js" defer><\/script>\s*(?:<!--[^>]*-->\s*)?[\s\S]*?<script src="\/app\.js"><\/script>/);
  assert.doesNotMatch(app, /^[^\n]*=\s*window\.JarvisHtmlView\s*;?\s*$/m, "nada de capturar a API no topo do app.js");
  for (const id of ["fileHtml", "fileZoom", "brwLocal", "brwLocalOpen", "brwZoomReset"]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(app, /'fileHtml','fileZoom'/); assert.match(app, /'brwLocal','brwLocalOpen','brwZoomReset'/);
  assert.match(app, /if\(brwNarrow\(\)&&brwOpenLocalHtml\(v\)\)/, "no computador o 🌐 continua navegando file:// normalmente");
  // a página nunca ganha allow-scripts
  const mod = readFileSync(new URL("../web/html-view.js", import.meta.url), "utf8");
  assert.match(mod, /setAttribute\('sandbox','allow-same-origin'\)/);
  assert.doesNotMatch(mod, /allow-scripts['"]/);
});
