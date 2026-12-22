// Câmera e microfone na janela do app: só para a página do Hub.
//
// Por que existe: sem um handler, o Electron APROVA todo pedido de permissão em silêncio. A janela do
// Hub divide a sessão com o <webview> do Design Mode, que abre o site que o usuário digitar — esse site
// ligaria a câmera sem ninguém ver uma pergunta. As outras permissões seguem como sempre foram.

function origin(value) {
  try { return new URL(String(value || "")).origin } catch { return "" }
}

/** `requester` é quem pediu; `mainContents` diz se veio da janela do app, não de um <webview>. */
function mediaAllowed({ permission, requester, hubUrl, fromMainWindow }) {
  if (permission !== "media") return true
  const hub = origin(hubUrl)
  return fromMainWindow === true && hub !== "" && hub !== "null" && origin(requester) === hub
}

function installMediaPermission({ session, hubUrl, isMainWindow, log }) {
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const requester = (details && (details.securityOrigin || details.requestingUrl)) || (contents && contents.getURL())
    const ok = mediaAllowed({ permission, requester, hubUrl: hubUrl(), fromMainWindow: isMainWindow(contents) })
    if (!ok && log) log.warn("midia_negada", { origem: origin(requester) })
    callback(ok)
  })
  // A checagem síncrona (enumerateDevices, permissions.query) segue a mesma regra. `contents` vem nulo
  // em algumas checagens do próprio Chromium: aí vale só o endereço.
  session.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    mediaAllowed({ permission, requester: requestingOrigin, hubUrl: hubUrl(), fromMainWindow: !contents || isMainWindow(contents) }))
}

module.exports = { mediaAllowed, installMediaPermission }
