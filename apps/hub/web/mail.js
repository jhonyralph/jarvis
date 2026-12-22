/* E-mail do dono (Gmail com login Google): bloco nas Configurações → Fontes para conectar a conta e
 * decidir se as IAs podem usá-la. Só o dono vê (o Hub recusa mail_* de quem não é dono). A chave
 * secreta e os tokens nunca voltam do Hub: aqui só chega se existem. */
(function (root) {
  'use strict';
  root.createJarvisMail = function (api) {
    const el = (tag, text, parent, cls) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; if (parent) parent.append(n); return n; };
    const button = (text, parent, fn, cls) => { const n = el('button', text, parent, cls || 'ghost'); n.type = 'button'; n.onclick = fn; return n; };
    const link = (text, href, parent) => { const a = el('a', text, parent); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.style.color = '#7cc0ff'; return a; };
    const host = document.getElementById('mailSettings');
    if (!host) return { onMessage() {}, setOwner() {}, refresh() {} };
    let state = null, owner = false, guide = false, notice = '', noticeEl = null;

    function field(label, parent, attrs) {
      const l = el('label', '', parent); el('span', label, l);
      const i = el(attrs && attrs.rows ? 'textarea' : 'input', '', l); Object.assign(i, attrs || {}); i.autocomplete = 'off'; i.spellcheck = false;
      return i;
    }

    function renderGuide(parent) {
      const d = el('details', '', parent, 'personal-advanced'); d.open = guide; d.ontoggle = () => { guide = d.open; };
      el('summary', 'Como criar o acesso no Google (uma vez só)', d);
      const ol = el('ol', '', d); ol.style.cssText = 'margin:6px 0 0;padding-left:20px;font-size:12.5px;line-height:1.55';
      const step = (text, href, label) => { const li = el('li', text + (href ? ' ' : ''), ol); if (href) link(label, href, li); return li; };
      step('Crie um projeto só para o Jarvis no modo Personal (só a sua conta entra, sem tela de aviso):', 'https://console.cloud.google.com/auth/overview/personal', 'abrir o Google');
      step('Ligue a Gmail API nesse projeto:', 'https://console.cloud.google.com/apis/library/gmail.googleapis.com', 'abrir a Gmail API');
      step('Crie o cliente do tipo "App para computador" e baixe o JSON.');
      step('Cole o conteúdo do JSON abaixo, salve e toque em Conectar.');
      el('div', 'Se o Google não oferecer o modo Personal para a sua conta: crie um projeto Externo, publique o app sem verificação e aceite a tela de "app não verificado". Em modo de teste o login vence a cada 7 dias.', d, 'personal-note');
    }

    function renderClient(parent) {
      const box = el('div', '', parent, 'personal-stack');
      const json = field('JSON do cliente (ou preencha os dois campos)', box, { rows: 3, placeholder: '{"installed":{"client_id":"…","client_secret":"…"}}' });
      const grid = el('div', '', box, 'personal-grid');
      const id = field('ID do cliente', grid, { type: 'text', placeholder: '….apps.googleusercontent.com', value: (state && state.clientId) || '' });
      const secret = field('Chave secreta do cliente', grid, { type: 'password', placeholder: state && state.hasClientSecret ? 'guardada no Hub' : '' });
      const row = el('div', '', box, 'personal-inline-actions');
      button('Salvar acesso', row, () => { api.tx({ t: 'mail_configure', json: json.value.trim() || undefined, clientId: id.value.trim(), clientSecret: secret.value.trim() || undefined }); }, 'primary');
      return box;
    }

    function renderLogin(parent) {
      const box = el('div', '', parent, 'personal-stack');
      const line = el('div', 'Entre com a sua conta na página do Google: ', box); line.style.fontSize = '12.5px';
      link('abrir o login do Google', state.login.url, line);
      el('div', 'No computador do Hub o Jarvis percebe sozinho quando terminar. Em outro aparelho a página final não abre: copie o endereço inteiro dela (começa com http://127.0.0.1) e cole aqui.', box, 'personal-note');
      const back = field('Endereço da página final', box, { type: 'text', placeholder: 'http://127.0.0.1:…' });
      const row = el('div', '', box, 'personal-inline-actions');
      button('Concluir login', row, () => { api.tx({ t: 'mail_finish', url: back.value.trim() }); }, 'primary');
    }

    function render() {
      host.classList.toggle('hidden', !owner);
      if (!owner) return;
      // Redesenhar apagaria o que o dono está digitando (JSON do Google, endereço colado).
      if (host.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && document.activeElement.value && document.activeElement.type !== 'checkbox') { pending = true; return; }
      pending = false;
      host.replaceChildren();
      el('div', '✉ E-mail (Gmail)', host, 'sec');
      el('div', 'Lê e envia pela sua conta. Ler não marca como lido; enviar sempre mostra a mensagem inteira e espera você confirmar.', host, 'personal-note');
      if (!state) { el('div', 'Carregando…', host, 'mut'); return; }
      const status = el('div', '', host); status.setAttribute('role', 'status'); status.style.cssText = 'font-size:13px;margin:6px 0';
      if (state.connected) { status.textContent = '✅ '; el('span', 'Conectado como', status); el('b', ' ' + state.email, status); if (!state.canSend) el('div', 'Só leitura: a permissão de envio não foi marcada na tela do Google.', host, 'personal-note'); }
      else el('span', state.expired ? '⚠ O login venceu ou foi revogado. Conecte de novo.' : state.configured ? 'Acesso salvo. Falta entrar com a conta.' : 'Não configurado.', status);
      noticeEl = el('div', notice || state.error, host); noticeEl.setAttribute('role', 'alert'); noticeEl.style.cssText = 'color:#fcd29b;font-size:12.5px';
      if (!state.connected) renderGuide(host);
      if (!state.configured) renderClient(host);
      if (state.login) renderLogin(host);
      const row = el('div', '', host, 'personal-inline-actions'); row.style.margin = '8px 0';
      if (state.configured && !state.connected) button(state.login ? 'Gerar novo login' : 'Conectar', row, () => api.tx({ t: 'mail_connect' }), state.login ? 'ghost' : 'primary');
      if (state.connected) {
        const l = el('label', '', host, 'row'); const c = el('input', '', l); c.type = 'checkbox'; c.checked = !!state.aiAccess;
        c.onchange = () => api.tx({ t: 'mail_ai_access', on: c.checked });
        el('span', ' Deixar as IAs desta máquina ler e propor envios nas minhas sessões', l);
        el('div', 'O texto lido vai para a IA da sessão (Claude, Codex). Máquinas remotas não têm acesso.', host, 'personal-note');
        host.append(row);
        button('Desconectar', row, () => { if (confirm('Desconectar o Gmail e revogar o acesso no Google?')) api.tx({ t: 'mail_disconnect' }); });
      } else if (state.configured) {
        const d = el('details', '', host, 'personal-advanced'); el('summary', 'Trocar o cliente do Google', d); renderClient(d);
      }
    }
    let pending = false;
    host.addEventListener('focusout', () => setTimeout(() => { if (pending) render(); }, 0));

    return {
      setOwner(on) { const changed = owner !== !!on; owner = !!on; if (owner && changed) api.tx({ t: 'mail_state' }); render(); },
      refresh() { if (owner) api.tx({ t: 'mail_state' }); },
      onMessage(m) {
        if (m.t === 'mail_state') { state = m; notice = ''; render(); }
        // Recusa do Hub: só a linha do aviso muda, para não apagar o que o dono colou.
        else if (m.t === 'mail_error') { notice = m.message || ''; if (noticeEl && noticeEl.isConnected) noticeEl.textContent = notice; else render(); }
      },
    };
  };
})(window);
