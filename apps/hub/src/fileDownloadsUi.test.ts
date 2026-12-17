import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../web/file-downloads.js", import.meta.url), "utf8");
function api() { const context = { module: { exports: {} as any }, setTimeout, clearTimeout }; runInNewContext(source, context); return context.module.exports; }
test("binary links bypass the internal browser; editable references stay in the file viewer", () => {
  const downloads = api();
  for (const path of ["C:/build/My App.APK", "/tmp/build.zip", "https://example.com/a.pdf?token=abc", "weights.onnx"]) assert.equal(downloads.isDownloadPath(path), true);
  for (const path of ["main.ts", "README.md", "config.json", "vector.svg"]) assert.equal(downloads.isDownloadPath(path), false);
  const anchor = (href: string, download = false) => ({ getAttribute: () => href, hasAttribute: () => download });
  assert.equal(downloads.shouldBypassBrowser(anchor("/C:/source/app.ts"), true), true);
  assert.equal(downloads.shouldBypassBrowser(anchor("https://example.com/page"), true), false);
  assert.equal(downloads.shouldBypassBrowser(anchor("/downloads/token/file"), false), true);
  assert.equal(downloads.shouldBypassBrowser(anchor("https://example.com/app.apk"), true), true);
});
test("download reply creates a normal download link, rejects foreign URLs and surfaces offline/errors", () => {
  const downloads = api(); const sent: any[] = [], notices: string[] = []; let clicks = 0, removed = 0, online = true;
  const anchor: any = { click() { clicks++; }, remove() { removed++; } };
  const controller = downloads.create({ send: (m: any) => { sent.push(m); return online; }, notify: (m: string) => notices.push(m),
    document: { createElement: () => anchor, body: { appendChild() {} } } });
  controller.request("/tmp/app.apk", { runnerId: "remote", cwd: "/tmp" });
  assert.equal(sent[0].runnerId, "remote"); assert.equal(sent[0].path, "/tmp/app.apk");
  const url = "/downloads/" + "a".repeat(48) + "/app.apk";
  controller.receive({ t: "file_download_ready", reqId: sent[0].reqId, url, name: "app.apk" });
  assert.equal(clicks, 1); assert.equal(removed, 1); assert.equal(anchor.href, url); assert.equal(anchor.download, "app.apk");
  controller.receive({ t: "file_download_ready", reqId: sent[0].reqId, url }); assert.equal(clicks, 1);
  controller.request("a.apk", {});
  controller.receive({ t: "file_download_ready", reqId: sent[1].reqId, url: "https://evil.test/a" });
  assert.match(notices.at(-1)!, /inválido/); assert.equal(clicks, 1);
  controller.request("a.apk", {});
  controller.receive({ t: "file_download_ready", reqId: sent[2].reqId, error: "offline" });
  assert.match(notices.at(-1)!, /offline/);
  online = false; controller.request("a.apk", {}); assert.match(notices.at(-1)!, /Conecte/);
});
test("service worker leaves downloads untouched even when requested as navigation", () => {
  const events: Record<string, Function> = {};
  runInNewContext(readFileSync(new URL("../web/sw.js", import.meta.url), "utf8"), {
    self: { addEventListener: (name: string, fn: Function) => { events[name] = fn; }, location: { origin: "https://jarvis.test" } }, URL,
  });
  let intercepted = false;
  events.fetch({ request: { method: "GET", url: "https://jarvis.test/downloads/token/app.apk", mode: "navigate" }, respondWith: () => { intercepted = true; } });
  assert.equal(intercepted, false);
});

test("chat markdown keeps complete binary destinations with spaces and parentheses", () => {
  const app = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  const inline = app.slice(app.indexOf("function inl(s)"), app.indexOf("function tableHtml(rows)"));
  const render = runInNewContext(inline + "; inl");
  assert.match(render("[APK](&lt;/C:/build/My App (debug).apk&gt;)"), /href="\/C:\/build\/My%20App%20\(debug\)\.apk"/);
  assert.match(render("[Código](/tmp/app.ts:12)"), /href="\/tmp\/app.ts:12"/);
  const parser = app.slice(app.indexOf("function parseFileHref(raw)"), app.indexOf("E.log.addEventListener('click'", app.indexOf("function parseFileHref(raw)")));
  const parse = runInNewContext(parser + "; parseFileHref");
  assert.equal(parse("file:///tmp/app.apk").path, "/tmp/app.apk");
  assert.equal(parse("/C:/My%20App/build.apk").path, "C:/My App/build.apk");
  assert.equal(parse("file:///C:/build/app.ts:12:4").path, "C:/build/app.ts");
  assert.equal(parse("file:///C:/build/app.ts:12:4").line, 12);
});
