/*
 * Tradução da aplicação inteira (pt → en/es) a partir do catálogo `i18n-catalog.js`.
 *
 * POR QUE EXISTE
 * Milhares de textos da tela e das mensagens do Hub foram escritos direto em português, fora da
 * tabela I18N. Em vez de trocar texto por texto no código, cada frase de origem fica no catálogo com
 * a tradução, e este tradutor troca o texto NA HORA em que ele aparece na tela — inclusive o que vem
 * do servidor. O conteúdo do chat (o que você e as IAs escrevem) nunca é tocado: segue o idioma da
 * conversa.
 *
 * O motor (`translate`) é puro e roda também no Hub (notificações push); a parte de tela (`dom`) só
 * existe no navegador. Gerar/atualizar o catálogo: scripts/i18n/README.md.
 */
(function (root) {
  "use strict";

  var LANG_INDEX = { en: 0, es: 1 };
  var ESCAPE = /[.*+?^$()|[\]\\]/g;
  // Ícones e símbolos que o código põe na frente do texto ("⚠ Falha…", "🗂 Abrir…").
  var TRAIL_SYMBOLS = /[\s\u00a0]*[→←↗↘›»▸▾▴▶◀…⟶⇢]+$/;
  var LEAD_SYMBOLS = /^([\s\u00a0]*(?:[\u2190-\u2bff\u2600-\u27bf\u2700-\u27bf\u2300-\u23ff\u25a0-\u25ff\u2b00-\u2bff\ufe0f\u200d•·▸▾▶◀✓✔✕✖✗✘⚠⏹⏺⏸⟳↻↺★☆♪]|[\ud83c-\ud83e][\udc00-\udfff])+[\s\u00a0]*)/;

  function compile(catalog) {
    var exact = Object.create(null);
    var patterns = [];
    var keys = Object.keys(catalog || {});
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], v = catalog[k];
      if (!v || v.length !== 2) continue;
      var norm = k.replace(/\s+/g, " ").trim();
      if (k.indexOf("{") >= 0 && /\{\d+\}/.test(k)) {
        // "Sessão {0} encerrada" → /^Sessão (.+?) encerrada$/  (lacunas viram capturas)
        var order = [];
        var rx = "^" + norm.replace(ESCAPE, "\\$&").replace(/\\?\{(\d+)\\?\}/g, function (_m, n) { order.push(Number(n)); return "([\\s\\S]+?)"; }) + "$";
        var literal = norm.replace(/\{\d+\}/g, "").replace(/\s+/g, "");
        if (literal.length < 3) continue; // "{0}{1}" sozinho casaria com qualquer coisa
        // Índice pelas 4 primeiras letras só quando o modelo COMEÇA com 4+ caracteres fixos: "há {0} min"
        // ("há 5 min") ou "+ {0} itens" têm o número dentro das 4 primeiras e iriam para a gaveta errada.
        var pre = norm.split("{")[0];
        var head = pre.length >= 4 ? pre.toLowerCase().slice(0, 4) : "";
        // Pedaço fixo mais longo: teste barato antes da regex (a gaveta sem índice é varrida por toda
        // frase que não casou com nada).
        var need = norm.split(/\{\d+\}/).sort(function (x, y) { return y.length - x.length; })[0];
        patterns.push({ rx: new RegExp(rx), order: order, out: v, head: head, len: literal.length, need: need });
      } else {
        exact[norm] = v;
      }
    }
    // Mais literal primeiro: o modelo mais específico vence ("Erro ao salvar {0}" antes de "Erro {0}").
    patterns.sort(function (a, b) { return b.len - a.len; });
    var byHead = Object.create(null), anyHead = [];
    for (var j = 0; j < patterns.length; j++) {
      var p = patterns[j];
      if (p.head) (byHead[p.head] = byHead[p.head] || []).push(p); else anyHead.push(p);
    }
    return { exact: exact, byHead: byHead, anyHead: anyHead, size: keys.length };
  }

  function fill(template, order, captures, lang, compiled, depth) {
    return template.replace(/\{(\d+)\}/g, function (_m, n) {
      var idx = order.indexOf(Number(n));
      var v = idx >= 0 ? captures[idx] : "";
      // A lacuna pode ser outra frase do catálogo (ex.: "Erro: {0}" com {0} vindo do servidor).
      // A lacuna pode trazer espaço nas pontas (" Encontrado: x."): traduz o miolo e devolve o espaço.
      var sp = /^(\s*)([\s\S]*?)(\s*)$/.exec(v);
      var t = depth < 2 && sp[2] ? translateCore(sp[2], lang, compiled, depth + 1) : null;
      return t === null ? v : sp[1] + t + sp[3];
    });
  }

  function tryPatterns(list, text, i, lang, compiled, depth) {
    if (!list) return null;
    for (var k = 0; k < list.length; k++) {
      if (list[k].need && text.indexOf(list[k].need) < 0) continue;
      var m = list[k].rx.exec(text);
      if (m) return fill(list[k].out[i], list[k].order, m.slice(1), lang, compiled, depth);
    }
    return null;
  }

  /** Tradução do texto já normalizado (sem espaços nas pontas), ou null quando não há. */
  function translateCore(text, lang, compiled, depth) {
    var i = LANG_INDEX[lang];
    if (i === undefined || !text) return null;
    var hit = compiled.exact[text];
    if (hit) return hit[i];
    var head = text.toLowerCase().slice(0, 4);
    var r = tryPatterns(compiled.byHead[head], text, i, lang, compiled, depth || 0);
    if (r === null) r = tryPatterns(compiled.anyHead, text, i, lang, compiled, depth || 0);
    if (r !== null) return r;
    // Pontuação final que o catálogo não tem ("Salvar." com "Salvar" no catálogo) — e vice-versa.
    var punct = /^([\s\S]*?[^.:!?…])([.:!?…]+)$/.exec(text);
    if (punct && compiled.exact[punct[1]]) { var bare = compiled.exact[punct[1]][i]; return /[.:!?…]$/.test(bare) ? bare : bare + punct[2]; }
    // Ícone na frente sem estar no catálogo: traduz o resto e devolve o ícone.
    var lead = LEAD_SYMBOLS.exec(text);
    if (lead && lead[0].length < text.length) {
      var rest = translateCore(text.slice(lead[0].length), lang, compiled, depth || 0);
      if (rest !== null) return lead[0] + rest;
    }
    // Seta/ícone no FIM ("Ver sessões →", "Mais ▾") sem a variante no catálogo.
    var trail = TRAIL_SYMBOLS.exec(text);
    if (trail && trail.index > 0) {
      var front = translateCore(text.slice(0, trail.index), lang, compiled, depth || 0);
      if (front !== null) return front + trail[0];
    }
    // "Rótulo: valor" — traduz o rótulo quando ele existe sozinho no catálogo.
    var colon = text.indexOf(": ");
    if (colon > 0 && colon < 60) {
      var label = compiled.exact[text.slice(0, colon + 1)] || compiled.exact[text.slice(0, colon)];
      if (label) {
        var tail = text.slice(colon + 2);
        var tt = (depth || 0) < 2 ? translateCore(tail, lang, compiled, (depth || 0) + 1) : null;
        var lab = label[i];
        return lab + (/:$/.test(lab) ? " " : ": ") + (tt === null ? tail : tt);
      }
    }
    // Frases coladas pelo código ("Status pendente" + ". " + "Aguardando conexão com o Hub.") ou
    // partes com " · ": traduz cada pedaço que existe sozinho no catálogo e mantém o resto.
    if ((depth || 0) < 2) {
      var segs = [], last = 0, mm, SEP = /([.!?…])(\s+)(?=\S)| · /g;
      while ((mm = SEP.exec(text))) {
        var cut = mm[1] ? mm.index + 1 : mm.index;
        segs.push(text.slice(last, cut), mm[1] ? mm[2] : " · ");
        last = mm.index + mm[0].length;
      }
      if (segs.length) {
        segs.push(text.slice(last));
        var any = false;
        for (var s = 0; s < segs.length; s += 2) {
          var tr = translateCore(segs[s], lang, compiled, (depth || 0) + 1);
          if (tr !== null) { segs[s] = tr; any = true; }
        }
        if (any) return segs.join("");
      }
    }
    return null;
  }

  /** Traduz um texto preservando os espaços das pontas. Sem tradução, devolve o próprio texto. */
  function translate(text, lang, compiled) {
    if (!text || lang === "pt" || !compiled) return text;
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(String(text));
    var core = m[2].replace(/\s+/g, " ");
    if (!core || !/[A-Za-zÀ-ÿ]/.test(core)) return text;
    var t = translateCore(core, lang, compiled, 0);
    return t === null ? text : m[1] + t + m[3];
  }

  var api = { compile: compile, translate: translate };

  // ---------------------------------------------------------------- tela (só no navegador)
  if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    var ATTRS = ["title", "placeholder", "aria-label", "alt"];
    var state = { lang: "pt", compiled: null, exclude: "", include: "", observer: null };
    var origText = new WeakMap();      // nó de texto → { orig, shown }
    var origAttr = new WeakMap();      // elemento → { attr: { orig, shown } }
    // Memória das traduções: a mesma frase aparece em centenas de nós (listas, re-render a cada
    // evento) e a busca por modelo é a parte cara. Limpa ao trocar de idioma; teto evita crescer sem fim.
    var memo = new Map();
    function tr(text) {
      var hit = memo.get(text);
      if (hit !== undefined) return hit;
      var out = translate(text, state.lang, state.compiled);
      if (memo.size > 8000) memo.clear();
      memo.set(text, out);
      return out;
    }
    var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, NOSCRIPT: 1, SVG: 1, MATH: 1 };

    // Controles da aplicação que vivem DENTRO de uma área de conteúdo (ex.: "copiar"/"expandir"
    // dentro do texto da IA): a exclusão vale para o conteúdo, não para eles.
    function excluded(el) {
      if (!el || el.nodeType !== 1) el = el && el.parentElement;
      if (!el) return true;
      if (SKIP_TAGS[el.tagName] || el.isContentEditable) return true;
      if (state.include && el.closest(state.include)) return false;
      return !!(el.closest && (el.closest("[data-no-i18n]") || (state.exclude && el.closest(state.exclude))));
    }

    function textNode(node) {
      var rec = origText.get(node);
      var cur = node.nodeValue;
      if (!rec || (cur !== rec.shown && cur !== rec.orig)) rec = { orig: cur, shown: cur };
      var next = state.lang === "pt" ? rec.orig : tr(rec.orig);
      rec.shown = next;
      origText.set(node, rec);
      if (next !== cur) node.nodeValue = next;
    }

    function attrs(el) {
      var map = origAttr.get(el) || {};
      for (var a = 0; a < ATTRS.length; a++) {
        var name = ATTRS[a];
        if (!el.hasAttribute(name)) continue;
        var cur = el.getAttribute(name);
        var rec = map[name];
        if (!rec || (cur !== rec.shown && cur !== rec.orig)) rec = { orig: cur, shown: cur };
        var next = state.lang === "pt" ? rec.orig : tr(rec.orig);
        rec.shown = next; map[name] = rec;
        if (next !== cur) el.setAttribute(name, next);
      }
      origAttr.set(el, map);
    }

    function walk(rootNode) {
      if (!rootNode || !state.compiled) return;
      if (rootNode.nodeType === 3) { if (!excluded(rootNode)) textNode(rootNode); return; }
      if (rootNode.nodeType !== 1 && rootNode.nodeType !== 9 && rootNode.nodeType !== 11) return;
      var start = rootNode.nodeType === 9 ? rootNode.documentElement : rootNode;
      if (start.nodeType === 1 && excluded(start)) {
        // Área de conteúdo inteira chegando de uma vez: ainda procura os controles dentro dela.
        if (state.include && start.querySelectorAll) { var inc = start.querySelectorAll(state.include); for (var q = 0; q < inc.length; q++) walk(inc[q]); }
        return;
      }
      var tw = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: function (n) {
          if (n.nodeType === 1) {
            if (SKIP_TAGS[n.tagName] || n.isContentEditable || n.hasAttribute("data-no-i18n")) return NodeFilter.FILTER_REJECT;
            if (state.exclude && n.matches(state.exclude) && !(state.include && n.matches(state.include))) { contentRoots.push(n); return NodeFilter.FILTER_REJECT; }
            return NodeFilter.FILTER_ACCEPT;
          }
          return /\S/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
      });
      var contentRoots = [];
      if (start.nodeType === 1) attrs(start);
      for (var n = tw.nextNode(); n; n = tw.nextNode()) {
        if (n.nodeType === 3) textNode(n); else attrs(n);
      }
      // Dentro do conteúdo, só os controles da aplicação.
      if (state.include) for (var c = 0; c < contentRoots.length; c++) {
        var inner = contentRoots[c].querySelectorAll(state.include);
        for (var k = 0; k < inner.length; k++) walk(inner[k]);
      }
    }

    function onMutations(list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === "characterData") { if (!excluded(m.target)) textNode(m.target); }
        else if (m.type === "attributes") { if (ATTRS.indexOf(m.attributeName) >= 0 && !excluded(m.target)) attrs(m.target); }
        else for (var j = 0; j < m.addedNodes.length; j++) {
          var added = m.addedNodes[j];
          if (added.nodeType === 3 ? !excluded(added) : true) walk(added);
        }
      }
    }

    function patchDialogs() {
      ["alert", "confirm", "prompt"].forEach(function (fn) {
        var orig = root[fn];
        if (typeof orig !== "function" || orig.__i18n) return;
        var wrapped = function (msg) {
          var args = Array.prototype.slice.call(arguments);
          if (typeof msg === "string") args[0] = translate(msg, state.lang, state.compiled);
          return orig.apply(root, args);
        };
        wrapped.__i18n = true;
        root[fn] = wrapped;
      });
      var titleEl = document.querySelector("title");
      if (titleEl) state.observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }

    api.dom = {
      /** Liga o tradutor. `exclude` = seletores das áreas de CONTEÚDO (chat, editor, terminal…). */
      start: function (catalog, opts) {
        state.compiled = compile(catalog); memo.clear();
        state.exclude = (opts && opts.exclude) || "";
        state.include = (opts && opts.include) || "";
        state.lang = (opts && opts.lang) || "pt";
        if (!state.observer) {
          state.observer = new MutationObserver(onMutations);
          state.observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ATTRS });
          patchDialogs();
        }
        if (state.lang !== "pt") walk(document);
      },
      /** Troca o idioma e retraduz tudo a partir dos textos originais guardados. */
      setLang: function (lang) {
        if (lang === state.lang) return;
        state.lang = lang; memo.clear();
        walk(document);
      },
      /** Para quem monta texto fora do DOM (ex.: notificação do navegador). */
      t: function (text) { return translate(text, state.lang, state.compiled); },
      get lang() { return state.lang; },
    };
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.JarvisI18n = api;
})(typeof window !== "undefined" ? window : globalThis);
