// Browser+Node ESM normalizer for the mobile launcher's "Hub URL" field. Mirrors the desktop's
// desktop/src/shared/hub-url.js contract so both shells accept the same inputs. Kept as its own module
// so the launcher imports it (no inline duplication) and it can be unit-tested headless.
//
//   ""                       -> { error }         (nada informado)
//   "jarvis.ts.net"          -> https://jarvis.ts.net   (sem esquema → https, o erro mais comum)
//   "ws://host" / "wss://host" -> http/https://host      (aquilo é o RUNNER; a janela precisa de http)
//   "https://host/x?y=1"     -> https://host             (barra/rota/query são descartadas: só o origin)
//   "lixo :: inválido"       -> { error }
//
// `code` (empty | invalid | no_host) acompanha cada erro para o launcher traduzir a mensagem sem
// depender do texto em português, que continua em `error` para quem já o lê.

export function normalizeHubUrlWeb(raw) {
  let v = (raw || "").trim();
  if (!v) return { error: "Informe a URL do servidor.", code: "empty" };
  if (/^wss:\/\//i.test(v)) v = v.replace(/^wss:\/\//i, "https://");
  else if (/^ws:\/\//i.test(v)) v = v.replace(/^ws:\/\//i, "http://");
  if (!/^https?:\/\//i.test(v)) v = "https://" + v;
  let u;
  try { u = new URL(v); } catch { return { error: "Endereço inválido.", code: "invalid" }; }
  if (!u.hostname) return { error: "Falta o host no endereço.", code: "no_host" };
  return { url: u.origin };
}
