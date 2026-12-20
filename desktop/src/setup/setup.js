// Renderer da tela de configuração do Hub. Só fala com o main pela ponte auditada (window.jarvis.hub);
// não tem Node, não tem rede própria — o `test` roda no main, onde não há CORS nem origem para
// atrapalhar. Se a ponte não existir (aberto fora do Electron), a tela se explica em vez de quebrar.
const $ = (id) => document.getElementById(id);
const bridge = window.jarvis && window.jarvis.hub;

// Idioma: o main passa ?lang= (o que o usuário escolheu na UI web, ou o do SO). Os textos vêm de
// src/shared/i18n.js, carregado antes deste arquivo. Se aquele script faltar, a tela segue com o
// HTML em pt em vez de ficar sem botões — por isso o substituto que devolve a própria chave só é
// usado para as mensagens dinâmicas.
const I18N = window.JarvisI18n || { t: (k) => k, setLang() {}, getLang: () => "pt", langFromLocale: () => "pt" };
I18N.setLang(new URLSearchParams(location.search).get("lang") || I18N.langFromLocale(navigator.language));
const t = (key, vars) => I18N.t(key, vars);

/** Troca os textos estáticos do HTML pelo idioma corrente. */
function applyStaticText() {
  if (!window.JarvisI18n) return;
  document.documentElement.lang = { pt: "pt-BR", en: "en", es: "es" }[I18N.getLang()] || "pt-BR";
  document.title = t("setup.docTitle");
  for (const el of document.querySelectorAll("[data-i18n]")) el.textContent = t(el.dataset.i18n);
  // O rótulo tem exemplos em <code>: monta por nós de texto em vez de innerHTML, para nenhuma frase
  // da tabela virar marcação.
  const label = $("urlLabel");
  const codes = { ex1: t("setup.example"), ex2: "192.168.0.10:4577" };
  label.textContent = "";
  for (const part of t("setup.urlLabel").split(/(\{ex1\}|\{ex2\})/)) {
    const name = part.slice(1, -1);
    if (part.startsWith("{") && codes[name]) {
      const code = document.createElement("code");
      code.textContent = codes[name];
      label.appendChild(code);
    } else if (part) {
      label.appendChild(document.createTextNode(part));
    }
  }
  $("url").placeholder = t("setup.example");
}

function say(text, cls) {
  const el = $("msg");
  el.textContent = text || "";
  el.className = "msg" + (cls ? " " + cls : "");
}

function renderCandidates(state) {
  const box = $("cands");
  const list = (state && state.candidates) || [];
  if (!list.length) {
    box.textContent = t("setup.noCandidates", { url: "http://127.0.0.1:4577" });
    return;
  }
  box.innerHTML = "";
  for (const c of list) {
    const row = document.createElement("div");
    row.className = "cand";
    const src = document.createElement("span");
    src.className = "src";
    src.textContent = c.label;
    const val = document.createElement("span");
    val.className = "val";
    val.textContent = c.invalid ? t("setup.invalidValue", { value: c.value }) : c.url;
    row.append(src, val);
    if (c.source === state.source) {
      const b = document.createElement("span");
      b.className = "badge";
      b.textContent = t("setup.inUse");
      row.appendChild(b);
    } else if (c.invalid) {
      const b = document.createElement("span");
      b.className = "badge warn";
      b.textContent = t("setup.ignored");
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

function applyState(state) {
  if (!state) return;
  $("url").value = state.saved || "";
  // Exemplo GENÉRICO, nunca o endereço real desta instalação: o placeholder é texto de exemplo, e o
  // endereço em uso já aparece — com a origem — na lista "Endereços que encontrei nesta máquina".
  // Ecoar o endereço verdadeiro aqui só o espalhava por prints e gravações de tela.
  $("url").placeholder = t("setup.example");
  renderCandidates(state);
  const err = $("err");
  if (state.lastError) {
    err.hidden = false;
    err.textContent = t("setup.loadError", { url: state.url, source: state.sourceLabel, error: state.lastError });
  } else {
    err.hidden = true;
  }
}

async function refresh() {
  if (!bridge) {
    say(t("setup.noBridge"), "bad");
    for (const id of ["save", "test", "clear", "retry"]) $(id).disabled = true;
    return;
  }
  applyState(await bridge.get());
}

async function withBusy(button, label, fn) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try { await fn(); } finally { button.disabled = false; button.textContent = original; }
}

$("test").onclick = () => withBusy($("test"), t("setup.testing"), async () => {
  const value = $("url").value.trim();
  if (!value) return say(t("setup.testEmpty"), "bad");
  const r = await bridge.test(value);
  if (r.ok) say(t("setup.testOk", { url: r.url, status: r.status }), "ok");
  else say(t("setup.testFail", { url: r.url, error: r.error }), "bad");
});

$("save").onclick = () => withBusy($("save"), t("setup.saving"), async () => {
  const value = $("url").value.trim();
  if (!value) return say(t("setup.saveEmpty", { clear: t("setup.clear") }), "bad");
  const r = await bridge.set(value);
  if (!r.ok) return say(r.error || t("setup.saveFailed"), "bad");
  say(t("setup.saved", { url: r.url }), "ok");
});

$("clear").onclick = () => withBusy($("clear"), t("setup.clearing"), async () => {
  const r = await bridge.clear();
  if (!r.ok) return say(r.error || t("setup.clearFailed"), "bad");
  applyState(r.state);
  say(t("setup.cleared", { url: r.state.url, source: r.state.sourceLabel }), "ok");
});

$("retry").onclick = () => withBusy($("retry"), t("setup.connecting"), async () => {
  say(t("setup.trying"), "mut");
  await bridge.retry();
});

$("url").addEventListener("keydown", (e) => { if (e.key === "Enter") $("save").click(); });

applyStaticText();
void refresh();
