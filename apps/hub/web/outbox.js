/* Fila de envio do aparelho (teardown do OpenUltron, item 16): mensagem escrita sem conexão não se
 * perde nem sai duas vezes. Cada mensagem tem um id criado AQUI; ela só some desta lista quando o Hub
 * confirma aquele id, e o Hub ignora id repetido. Lógica pura (storage/envio/relógio injetados), para
 * o teste rodar no Node. */
(function (root) {
  'use strict';
  const KEY = 'jarvis_outbox_v1', MAX = 40, TTL = 12 * 3600 * 1000, MAX_BYTES = 1500000;
  root.createJarvisOutbox = function (api) {
    const now = api.now || Date.now;
    function read() {
      try { const raw = JSON.parse(api.storage.getItem(KEY) || '[]'); return Array.isArray(raw) ? raw.filter((i) => i && typeof i.msgId === 'string' && typeof i.sid === 'string' && typeof i.text === 'string') : []; } catch (e) { return []; }
    }
    let items = read();
    // Duas abas dividem o mesmo armazenamento: cada mudança parte do que está GUARDADO, não da cópia desta
    // aba. Senão a mensagem escrita na outra sumia, e a já confirmada voltava.
    if (root.addEventListener) root.addEventListener('storage', (e) => { if (e.key === KEY || e.key === null) { items = read(); if (api.onChange) api.onChange(); } });

    function save(change) {
      const next = change(read());
      const json = JSON.stringify(next);
      if (json.length > MAX_BYTES) return false;
      try { if (next.length) api.storage.setItem(KEY, json); else api.storage.removeItem(KEY); } catch (e) { return false; } // sem espaço: quem chama devolve o texto ao composer
      items = next; if (api.onChange) api.onChange(); return true;
    }
    const mine = (i) => i.user === api.user();
    const expired = (i) => now() - i.at > TTL;
    function put(state, m) {
      items = read();
      if (items.some((i) => i.msgId === m.msgId)) return true;
      if (items.length >= MAX) return false;
      return save((all) => all.concat({ msgId: m.msgId, runnerId: m.runnerId || 'local', sid: m.sid, text: m.text, atts: m.atts || [], opts: m.opts || {}, user: api.user(), at: now(), state }));
    }
    function patch(msgId, change) { save((all) => all.map((i) => (i.msgId === msgId ? Object.assign({}, i, change) : i))); }
    function deliver(i) {
      const ok = api.send(Object.assign({}, i.opts, { t: 'outbox_send', msgId: i.msgId, runnerId: i.runnerId, sessionId: i.sid, text: i.text, attachments: i.atts, queuedAt: i.at }));
      if (ok && i.state !== 'sent') patch(i.msgId, { state: 'sent', error: undefined });
      return ok;
    }
    return {
      /** Sem conexão: guarda para sair depois. `false` = não coube; o texto deve voltar ao composer. */
      park: (m) => put('waiting', m),
      /** Enviada com a conexão aberta: fica aqui só até a confirmação, para o caso de o socket já estar morto. */
      track: (m) => put('sent', m),
      /** Resposta do Hub. Recusa vira aviso na tela; aceita (ou repetida) sai da lista. */
      ack(m) { if (m.ok === false) patch(m.msgId, { state: 'failed', error: String(m.error || '') }); else this.remove(m.msgId); },
      remove(msgId) { if (read().some((i) => i.msgId === msgId)) save((all) => all.filter((i) => i.msgId !== msgId)); },
      /** Reconectou: reenvia, na ordem, tudo que não foi confirmado. O que envelheceu espera um toque do dono. */
      flush() { items = read(); for (const i of items.filter((x) => mine(x) && x.state !== 'failed' && !expired(x))) if (!deliver(i)) return; },
      retry(msgId) { patch(msgId, { at: now(), state: 'waiting', error: undefined }); const i = items.find((x) => x.msgId === msgId); if (i) deliver(i); },
      /** O que mostrar nesta conversa: só o que ainda não saiu (a enviada e sem confirmação já está no chat). */
      pending: (runnerId, sid) => items.filter((i) => mine(i) && i.sid === sid && i.runnerId === (runnerId || 'local') && (i.state !== 'sent' || expired(i))).map((i) => Object.assign({ expired: expired(i) }, i)),
      size: () => items.length,
    };
  };
})(typeof window === 'undefined' ? globalThis : window);
