import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { mediaAllowed, installMediaPermission } = req("./media-permission.js");
const HUB = "https://jarvis.exemplo.ts.net";

test("câmera e microfone: só a página do Hub, na janela do app", () => {
  const ask = (requester, fromMainWindow = true, permission = "media", hubUrl = HUB) => mediaAllowed({ permission, requester, hubUrl, fromMainWindow });
  assert.equal(ask(`${HUB}/`), true);
  assert.equal(ask("https://site-qualquer.com/"), false);
  assert.equal(ask(`${HUB}/`, false), false, "um <webview> apontado para o Hub não herda a permissão");
  assert.equal(ask("https://jarvis.exemplo.ts.net.site.com/"), false);
  assert.equal(ask("file:///c:/x.html", true, "media", "file:///c:/x.html"), false, "origem opaca não casa com origem opaca");
  assert.equal(ask("", true, "media", ""), false);
  assert.equal(ask("https://site-qualquer.com/", false, "clipboard-read"), true, "as outras permissões não mudam");
});

test("os dois handlers da sessão seguem a mesma regra", () => {
  const handlers = {}, main = { getURL: () => `${HUB}/` }, guest = { getURL: () => "https://site.com/" }, warned = [];
  installMediaPermission({
    session: { setPermissionRequestHandler: (h) => { handlers.request = h; }, setPermissionCheckHandler: (h) => { handlers.check = h; } },
    hubUrl: () => HUB, isMainWindow: (c) => c === main, log: { warn: (event) => warned.push(event) },
  });
  const request = (contents, details) => { let answer; handlers.request(contents, "media", (ok) => { answer = ok; }, details); return answer; };
  assert.equal(request(main, { securityOrigin: `${HUB}/` }), true);
  assert.equal(request(main, undefined), true, "sem detalhes, vale o endereço da página");
  assert.equal(request(guest, { requestingUrl: "https://site.com/x" }), false);
  assert.deepEqual(warned, ["midia_negada"]);
  assert.equal(handlers.check(null, "media", `${HUB}/`), true);
  assert.equal(handlers.check(guest, "media", "https://site.com"), false);
});
