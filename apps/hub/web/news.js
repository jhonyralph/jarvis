/* Radar de notícias (NEWS-00 N1): aba para ler o relatório do dia por tema, com as fontes de cada
 * frase, e gerenciar os temas. Só o dono vê (o Hub recusa news_* de quem não é dono). Todo texto vindo
 * de fora (manchete, resumo, veículo) entra por textContent — nunca innerHTML — e só links http(s)
 * viram <a>. */
(function (root) {
  'use strict';
  root.createJarvisNews = function (api) {
    const el = (tag, text, parent, cls) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; if (parent) parent.append(n); return n; };
    const button = (text, parent, fn, cls) => { const n = el('button', text, parent, cls || 'ghost'); n.type = 'button'; n.onclick = fn; return n; };
    const safeUrl = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
    const when = (ts) => { if (!ts) return ''; const d = new Date(ts); return isNaN(d) ? '' : d.toLocaleString(undefined, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
    const STATUS = { new: 'novo', updated: 'atualizado', seen: '' };

    const style = el('style'); style.textContent = [
      '.news-card{width:min(860px,100%)!important;gap:10px!important}',
      '.news-head{display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap}.news-head>div:first-child{flex:1;min-width:180px}',
      '.news-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.news-actions select{max-width:150px}',
      '.news-tabs{display:flex;gap:6px;flex-wrap:wrap}.news-tabs button[aria-pressed=true]{border-color:#6cb7ff;color:#cfe6ff}',
      '.news-tabs .cnt{opacity:.7;margin-left:4px;font-size:11px}',
      '.news-story{border:1px solid var(--line,#2a3442);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}',
      '.news-story h4{margin:0;font-size:14.5px;line-height:1.35}.news-badge{font-size:10.5px;border-radius:8px;padding:1px 6px;margin-right:6px;background:#2563eb33;color:#9ecbff;vertical-align:middle}',
      '.news-badge.updated{background:#d9770633;color:#fcd29b}.news-story p{margin:0;font-size:13px;line-height:1.5}',
      '.news-story sup a{color:#7fb5ff;text-decoration:none;margin-left:1px}',
      '.news-sources{margin:0;padding-left:18px;font-size:12px;color:var(--mut,#9aa7b8)}.news-sources a{color:#9ecbff;overflow-wrap:anywhere}',
      '.news-ai{font-size:11px;color:var(--mut,#9aa7b8);font-style:italic}.news-warn{font-size:11.5px;color:#fcd29b}',
      '.news-topic{border:1px solid var(--line,#2a3442);border-radius:10px;padding:8px 10px;display:flex;gap:8px;align-items:flex-start}',
      '.news-topic>div{flex:1;min-width:0}.news-topic small{display:block;color:var(--mut,#9aa7b8);overflow-wrap:anywhere}',
      '.news-form textarea{min-height:64px!important}.news-errors summary{cursor:pointer;font-size:11.5px;color:var(--mut,#9aa7b8)}',
    ].join(''); document.head.append(style);

    // ---------- estrutura ----------
    const modal = el('div', '', document.body, 'modal hidden'); modal.id = 'newsModal';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Notícias');
    const card = el('div', '', modal, 'card news-card');
    const head = el('div', '', card, 'news-head');
    const titleBox = el('div', '', head); el('b', '📰 Notícias', titleBox);
    const sub = el('div', 'Resumo por IA: cada frase aponta para a fonte de onde saiu.', titleBox, 'mut'); sub.style.fontSize = '12px';
    const actions = el('div', '', head, 'news-actions');
    const dateSel = el('select', '', actions); dateSel.setAttribute('aria-label', 'Dia do relatório');
    const runBtn = button('↻ Atualizar agora', actions, () => { api.tx({ t: 'news_run' }); status.textContent = 'Coletando…'; });
    const topicsBtn = button('Temas', actions, () => showTopics(!topicsView));
    button('✕', actions, close).setAttribute('aria-label', 'Fechar');
    const status = el('div', '', card, 'mut'); status.style.fontSize = '12px'; status.setAttribute('role', 'status');
    const tabs = el('div', '', card, 'news-tabs');
    const body = el('div', '', card); body.style.cssText = 'display:flex;flex-direction:column;gap:10px';
    const topicsBox = el('div', '', card); topicsBox.style.cssText = 'display:none;flex-direction:column;gap:8px';

    let state = null, reports = [], date = '', topicFilter = '', topicsView = false, returnFocus = null;

    function open() {
      returnFocus = document.activeElement;
      modal.classList.remove('hidden');
      api.tx({ t: 'news_state' });
      api.tx({ t: 'news_reports', date: date || undefined });
      setTimeout(() => runBtn.focus(), 30);
    }
    function close() { modal.classList.add('hidden'); if (returnFocus && returnFocus.focus) returnFocus.focus(); }
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    // No documento, não no modal: depois de "Atualizar agora" o botão fica desativado e o foco sai do
    // modal — o Esc escutado só no modal deixava de fechar (visto na validação no Chromium).
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.classList.contains('hidden')) close(); });
    dateSel.onchange = () => { date = dateSel.value; api.tx({ t: 'news_reports', date }); };

    // ---------- relatórios ----------
    function renderDates() {
      const dates = (state && state.dates) || [];
      dateSel.replaceChildren();
      if (!dates.length) { el('option', 'sem relatórios', dateSel).value = ''; return; }
      dates.forEach((d) => { const o = el('option', d.split('-').reverse().join('/'), dateSel); o.value = d; });
      dateSel.value = date && dates.includes(date) ? date : dates[0];
    }
    function renderTabs() {
      tabs.replaceChildren();
      const mk = (id, label, count) => { const b = button(label, tabs, () => { topicFilter = id; renderTabs(); renderReports(); }); b.setAttribute('aria-pressed', String(topicFilter === id)); if (count !== undefined) el('span', String(count), b, 'cnt'); };
      mk('', 'Todos', reports.reduce((n, r) => n + (r.items || []).length, 0));
      reports.forEach((r) => mk(r.topicId, r.topicName, (r.items || []).length));
    }
    function renderReports() {
      body.replaceChildren();
      if (topicsView) return;
      const list = reports.filter((r) => !topicFilter || r.topicId === topicFilter);
      if (!list.length) { el('div', state && state.running ? 'Coletando as notícias…' : 'Nenhum relatório neste dia ainda. Toque em "Atualizar agora" para coletar.', body, 'mut'); return; }
      list.forEach((r) => {
        if (!topicFilter) { const h = el('div', r.topicName, body, 'sec'); h.style.cssText = 'margin-top:4px;font-size:11px;text-transform:uppercase;letter-spacing:.5px;color:var(--mut,#9aa7b8)'; }
        if (r.note) el('div', r.note, body, 'mut');
        (r.items || []).forEach((it) => renderStory(it));
        if (r.errors && r.errors.length) {
          const d = el('details', '', body, 'news-errors'); el('summary', `${r.errors.length} fonte(s)/etapa(s) com problema`, d);
          const ul = el('ul', '', d); ul.style.fontSize = '11.5px'; r.errors.forEach((e) => el('li', e, ul));
        }
      });
    }
    function renderStory(it) {
      const box = el('article', '', body, 'news-story');
      const h = el('h4', '', box);
      if (STATUS[it.status]) el('span', STATUS[it.status], h, 'news-badge ' + it.status);
      h.append(document.createTextNode(it.headline || ''));
      const byN = new Map((it.sources || []).map((s) => [s.n, s]));
      (it.sentences || []).forEach((s) => {
        const p = el('p', s.text, box);
        const sup = el('sup', '', p);
        (s.cites || []).forEach((n) => { const src = byN.get(n), url = src && safeUrl(src.url); if (!url) return; const a = el('a', `[${n}]`, sup); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = `${src.source} — ${src.title}`; });
      });
      if (!(it.sentences || []).length) el('div', 'Sem resumo conferido — veja as fontes.', box, 'news-warn');
      else if (!it.grounded) el('div', 'Parte do resumo não pôde ser conferida contra as fontes.', box, 'news-warn');
      const ol = el('ol', '', box, 'news-sources');
      (it.sources || []).forEach((s) => {
        const li = el('li', '', ol); li.value = s.n;
        const url = safeUrl(s.url);
        el('b', s.source || '', li); li.append(document.createTextNode(' · '));
        if (url) { const a = el('a', s.title || url, li); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; } else li.append(document.createTextNode(s.title || ''));
        const w = when(s.publishedAt); if (w) li.append(document.createTextNode(' · ' + w));
      });
      el('div', 'Resumo gerado por IA a partir das fontes acima — confira antes de decidir algo.', box, 'news-ai');
    }

    // ---------- temas ----------
    function showTopics(on) {
      topicsView = on; topicsBtn.textContent = on ? '← Relatórios' : 'Temas';
      topicsBox.style.display = on ? 'flex' : 'none'; tabs.style.display = on ? 'none' : 'flex';
      renderReports(); if (on) renderTopics();
    }
    function renderTopics(editing) {
      topicsBox.replaceChildren();
      const cfg = (state && state.config) || {};
      const row = el('div', '', topicsBox); row.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-size:13px';
      const en = el('label', '', row); en.style.cssText = 'display:flex;gap:6px;align-items:center'; const enI = el('input', '', en); enI.type = 'checkbox'; enI.checked = cfg.enabled !== false; el('span', 'Coleta diária ligada', en);
      const ca = el('label', 'Coleta às ', row); const caI = el('input', '', ca); caI.type = 'time'; caI.value = cfg.collectAt || '08:00';
      const na = el('label', 'Aviso às ', row); const naI = el('input', '', na); naI.type = 'time'; naI.value = cfg.notifyAt || '08:30'; na.title = 'O aviso no celular chega na próxima etapa (N2).';
      button('Salvar horário', row, () => api.tx({ t: 'news_config', config: { enabled: enI.checked, collectAt: caI.value, notifyAt: naI.value } }));
      ((state && state.topics) || []).forEach((tp) => {
        const b = el('div', '', topicsBox, 'news-topic');
        const info = el('div', '', b); el('b', (tp.enabled ? '' : '⏸ ') + tp.name, info);
        if (tp.focus) el('small', 'Foco: ' + tp.focus, info);
        el('small', 'Buscas: ' + ((tp.queries || []).join(' · ') || '—'), info);
        el('small', 'Feeds: ' + ((tp.feeds || []).length ? tp.feeds.length + ' fonte(s)' : '—') + (tp.mute && tp.mute.length ? ' · silenciados: ' + tp.mute.join(', ') : ''), info);
        button('↻', b, () => { api.tx({ t: 'news_run', topicId: tp.id }); status.textContent = 'Coletando ' + tp.name + '…'; }).title = 'Coletar só este tema agora';
        button('✎', b, () => renderForm(tp)).title = 'Editar';
        button(tp.enabled ? '⏸' : '▶️', b, () => api.tx({ t: 'news_topic_save', topic: { ...tp, enabled: !tp.enabled } })).title = tp.enabled ? 'Pausar' : 'Ativar';
        button('🗑', b, () => { if (confirm('Remover o tema "' + tp.name + '"?')) api.tx({ t: 'news_topic_del', id: tp.id }); }).title = 'Remover';
      });
      button('+ Novo tema', topicsBox, () => renderForm(null), '');
      if (editing !== undefined) renderForm(editing);
    }
    function renderForm(tp) {
      const old = topicsBox.querySelector('.news-form'); if (old) old.remove();
      const f = el('div', '', topicsBox, 'news-form'); f.style.cssText = 'display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--line,#2a3442);padding-top:8px';
      const field = (label, value, multi) => { const l = el('label', label, f); const i = el(multi ? 'textarea' : 'input', '', l); i.value = value || ''; return i; };
      const name = field('Nome', tp && tp.name);
      const focus = field('Foco (o que interessa neste tema — a IA descarta o resto e junta o mesmo fato)', tp && tp.focus, true);
      const queries = field('Buscas (uma por linha — viram busca no Google Notícias das últimas 24 h)', tp && (tp.queries || []).join('\n'), true);
      const feeds = field('Feeds RSS/Atom (um por linha, opcional)', tp && (tp.feeds || []).join('\n'), true);
      const mute = field('Silenciar termos (um por linha)', tp && (tp.mute || []).join('\n'), true);
      const langL = el('label', 'Idioma das buscas', f); const lang = el('select', '', langL); [['pt-BR', 'Português (Brasil)'], ['en-US', 'Inglês (EUA)']].forEach(([v, t]) => { const o = el('option', t, lang); o.value = v; }); lang.value = (tp && tp.lang) || 'pt-BR';
      const r = el('div', '', f); r.style.cssText = 'display:flex;gap:6px';
      button('Salvar tema', r, () => api.tx({ t: 'news_topic_save', topic: { id: tp && tp.id, name: name.value, focus: focus.value, queries: queries.value, feeds: feeds.value, mute: mute.value, lang: lang.value, enabled: tp ? tp.enabled : true, maxStories: tp && tp.maxStories } }), '');
      button('Cancelar', r, () => f.remove());
      setTimeout(() => name.focus(), 20);
    }

    // ---------- mensagens do Hub ----------
    function onMessage(m) {
      if (m.t === 'news_state') {
        state = m; renderDates();
        status.textContent = m.running ? (m.progress && m.progress.topicName ? `Coletando ${m.progress.topicName} (${m.progress.done + 1}/${m.progress.total})…` : 'Coletando…') : `Coleta diária ${m.config && m.config.enabled !== false ? 'às ' + (m.config.collectAt || '08:00') : 'desligada'}.`;
        runBtn.disabled = !!m.running;
        if (topicsView) renderTopics(); else if (!reports.length) renderReports();
      } else if (m.t === 'news_reports') {
        reports = m.reports || []; date = m.date || date;
        if (state) renderDates();
        if (topicFilter && !reports.some((r) => r.topicId === topicFilter)) topicFilter = '';
        renderTabs(); renderReports();
      } else if (m.t === 'news_progress') {
        runBtn.disabled = !!m.running;
        status.textContent = m.running ? `Coletando ${m.topicName || ''} (${(m.done || 0) + 1}/${m.total || 1})…` : 'Coleta concluída.';
      } else if (m.t === 'news_updated') {
        if (modal.classList.contains('hidden')) return;
        api.tx({ t: 'news_state' });
        if (!date || date === m.date) { date = m.date; api.tx({ t: 'news_reports', date: m.date }); }
      }
    }
    return { open, close, onMessage };
  };
})(window);
