/* Leitura da tela do computador do Hub: bloco nas Configurações → Fontes. Só o dono vê e só ele liga.
 * O botão de teste mostra NESTA tela o que seria lido, sem passar por IA nenhuma. */
(function (root) {
  'use strict';
  root.createJarvisScreenRead = function (api) {
    const el = (tag, text, parent, cls) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; if (parent) parent.append(n); return n; };
    const host = document.getElementById('screenSettings');
    if (!host) return { onMessage() {}, setOwner() {} };
    let state = null, owner = false, test = null, testing = false;

    function renderTest() {
      const box = el('div', '', host); box.setAttribute('role', 'status'); box.style.cssText = 'font-size:12.5px;margin-top:6px';
      if (testing) { el('div', 'Lendo a janela da frente…', box, 'mut'); return; }
      if (!test) return;
      if (!test.ok) { el('div', test.error, box).style.color = '#fcd29b'; return; }
      const head = el('div', '', box); el('span', 'Janela lida:', head); el('b', ' ' + test.window, head).setAttribute('data-no-i18n', '');
      const pre = el('pre', test.lines.join('\n') || '—', box); pre.setAttribute('data-no-i18n', '');
      pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;max-height:220px;overflow:auto;margin:6px 0 0;padding:8px;border:1px solid var(--line);border-radius:8px;font-size:12px';
    }

    function render() {
      host.classList.toggle('hidden', !owner);
      if (!owner) return;
      host.replaceChildren();
      el('div', '🖥 Tela do computador', host, 'sec');
      el('div', 'As IAs podem ver quais janelas estão abertas no computador do Hub, ler o texto de uma janela e tirar uma foto dela. Só leitura: elas não clicam nem digitam.', host, 'personal-note');
      if (!state) { el('div', 'Carregando…', host, 'mut'); return; }
      const label = el('label', '', host, 'row'), check = el('input', '', label); label.style.margin = '8px 0'; check.type = 'checkbox'; check.checked = !!state.aiAccess;
      check.onchange = () => api.tx({ t: 'screen_access', on: check.checked });
      el('span', ' Deixar as IAs desta máquina lerem a tela nas minhas sessões', label);
      el('div', 'O que aparece na janela vai para a IA da sessão (Claude, Codex). Cofre de senhas e janela anônima nunca são lidos, e o valor de campos de senha, cartão ou código não sai daqui.', host, 'personal-note');
      const status = el('div', '', host); status.style.cssText = 'font-size:12.5px;margin:6px 0';
      el('span', state.ready ? '✅ Pronto para ler.' : '⚠ ', status); if (!state.ready) el('span', state.reason, status);
      if (state.last) { const last = el('div', '', host, 'mut'); last.style.fontSize = '12px'; el('span', 'Última leitura:', last); el('span', ` ${new Date(state.last.at).toLocaleString()} · ${state.last.window}`, last).setAttribute('data-no-i18n', ''); }
      const row = el('div', '', host, 'personal-inline-actions'); row.style.margin = '8px 0';
      const button = el('button', 'Testar leitura', row, 'ghost'); button.type = 'button'; button.disabled = !state.ready || testing;
      button.onclick = () => { test = null; testing = api.tx({ t: 'screen_test' }) !== false; render(); };
      renderTest();
    }

    return {
      setOwner(on) { const changed = owner !== !!on; owner = !!on; if (owner && changed) api.tx({ t: 'screen_state' }); render(); },
      onMessage(m) {
        if (m.t === 'screen_state') { state = m; render(); }
        else if (m.t === 'screen_test') { testing = false; test = m; render(); }
      },
    };
  };
})(window);
