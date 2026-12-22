// Pure status + tray-menu model for the "Jarvis Control" tray (see register-control-ipc.js for the
// side-effectful probing/actions). Kept pure so it unit-tests headless — Electron never runs in CI.
//
// A machine can be a Hub, a Runner, or both. The tray auto-adapts from two probed capabilities:
//   hasHub        — the Hub health endpoint (:4577/health) answered
//   hasRunnerTask — a Runner SERVICE is installed on this machine: a `JarvisRunner` scheduled task
//                   (Windows), the com.jarvis.runner launchd agent (macOS) or the jarvis-runner.service
//                   systemd unit (Linux) — see runnerService() in actions.js.
// Runner-only (e.g. Notebook) = hasRunnerTask && !hasHub → Hub controls hidden, "update" becomes git-pull.

// Textos via src/shared/i18n.js: a bandeja segue o idioma escolhido na UI web. Os rótulos são
// montados a cada rebuild (e o tooltip por tooltipFor), então trocar o idioma só exige redesenhar.
const { t } = require("../shared/i18n.js");

const HUB_HEALTH_URL = "http://127.0.0.1:4577/health";
const HUB_ADMIN_URL = "http://127.0.0.1:4578";
const RUNNER_TASK = "JarvisRunner";

/** @typedef {"ok"|"warn"|"down"} Level */

/**
 * Fold a probe snapshot into the overall tray state.
 * @param {{hasHub:boolean, hubReachable:boolean, hubVersion?:string, hasRunnerTask:boolean, runnerRunning:boolean|null}} s
 * @returns {{level:Level, hub:{present:boolean,up:boolean,version:string}, runner:{present:boolean,up:boolean|null}, runnerOnly:boolean, tooltip:string}}
 */
function classify(s) {
  // `hubInstalled` (servico/tarefa JarvisHub existe): sem ele, um Hub TOTALMENTE fora do ar (nem
  // /health nem admin) sumia do menu — "Nada rodando", sem aviso de queda e sem como subir de novo.
  const hub = { present: !!s.hasHub || !!s.hubInstalled, up: !!s.hubReachable, version: s.hubVersion || "" };
  const runner = { present: !!s.hasRunnerTask, up: s.hasRunnerTask ? !!s.runnerRunning : null };
  const runnerOnly = runner.present && !hub.present;

  // Level: down if a present component that should be up is down; warn if partial; ok otherwise.
  let level = "ok";
  if (hub.present && !hub.up) level = "down";
  else if (runner.present && runner.up === false) level = runnerOnly ? "down" : "warn";
  if (!hub.present && !runner.present) level = "down"; // nothing detected — likely nothing running

  const st = { level, hub, runner, runnerOnly };
  return { ...st, tooltip: tooltipFor(st) };
}

/**
 * Tooltip da bandeja no idioma corrente. Separado de classify() porque o estado é sondado a cada 3 s
 * mas o idioma pode trocar entre duas sondagens: a bandeja recalcula o texto a partir do estado.
 * @param {{hub:{present:boolean,up:boolean,version:string}, runner:{present:boolean,up:boolean|null}}} st
 */
function tooltipFor(st) {
  const parts = [];
  if (st.hub.present) parts.push(st.hub.up ? `${t("status.hubUp")}${st.hub.version ? ` ${st.hub.version}` : ""}` : t("status.hubDown"));
  if (st.runner.present) parts.push(t(st.runner.up ? "status.runnerUp" : "status.runnerDown"));
  if (!parts.length) parts.push(t("status.nothing"));
  return `Jarvis — ${parts.join(" · ")}`;
}

/** Detect the up→down transition of a PRESENT hub (for a one-shot offline notification). */
function hubWentOffline(prev, next) {
  return !!prev && !!next && prev.hub.present && next.hub.present && prev.hub.up === true && next.hub.up === false;
}

/**
 * Build the tray menu as pure data (label/id/enabled/type). The Electron layer maps `id` → click.
 * Only shows controls for components that exist on THIS machine.
 * @param {ReturnType<typeof classify>} st
 * @param {{openAtLogin?:boolean, voice?:{widget:boolean, shortcut:boolean, shortcutLabel:string}}} [opts]
 */
function trayTemplate(st, opts = {}) {
  const items = [];
  // Sempre habilitado: a janela é um CLIENTE, e pode apontar para um Hub remoto. Enquanto isto
  // dependia de haver Hub/Runner local, uma máquina que só usa o Jarvis de outra máquina não
  // conseguia nem abrir a janela para dizer onde o Hub fica — e a janela hoje tem essa tela.
  items.push({ id: "open", label: t("tray.open"), enabled: true });
  items.push({ type: "separator" });

  if (st.hub.present) {
    items.push({ id: "hub-header", label: st.hub.up ? `● ${t("status.hubUp")}${st.hub.version ? ` (${st.hub.version})` : ""}` : `○ ${t("status.hubDown")}`, enabled: false });
    // "Reiniciar" usa a API admin do PROPRIO Hub — com ele fora, so "Iniciar" (pelo servico) funciona.
    if (st.hub.up) items.push({ id: "hub-restart", label: t("tray.hubRestart"), enabled: true });
    else items.push({ id: "hub-start", label: t("tray.hubStart"), enabled: true });
    items.push({ id: "update-runners", label: t("tray.updateRunners"), enabled: st.hub.up });
    items.push({ id: "logs-hub", label: t("tray.logsHub"), enabled: true });
    items.push({ type: "separator" });
  }

  if (st.runner.present) {
    items.push({ id: "runner-header", label: st.runner.up ? `● ${t("status.runnerUp")}` : `○ ${t("status.runnerDown")}`, enabled: false });
    items.push({ id: st.runner.up ? "runner-stop" : "runner-start", label: st.runner.up ? t("tray.runnerStop") : t("tray.runnerStart"), enabled: true });
    if (st.runnerOnly) items.push({ id: "runner-update", label: t("tray.runnerUpdate"), enabled: true });
    items.push({ id: "logs-runner", label: t("tray.logsRunner"), enabled: true });
    items.push({ type: "separator" });
  }

  if (!st.hub.present && !st.runner.present) {
    items.push({ id: "none", label: t("tray.none"), enabled: false });
    items.push({ type: "separator" });
  }

  // Sempre presente: é o conserto de "o app abre e não carrega nada", e quem precisa dele é
  // justamente quem não tem Hub local para o menu mostrar.
  items.push({ id: "hub-config", label: t("tray.hubConfig"), enabled: true });
  if (opts.voice) {
    items.push({ id: "voice-widget", label: t("tray.widget"), type: "checkbox", checked: opts.voice.widget, enabled: true });
    items.push({ id: "voice-shortcut", label: t("tray.voiceShortcut", { keys: opts.voice.shortcutLabel }), type: "checkbox", checked: opts.voice.shortcut, enabled: true });
  }
  items.push({ id: "login", label: t("tray.login"), type: "checkbox", checked: !!opts.openAtLogin, enabled: true });
  items.push({ id: "quit", label: t("tray.quit"), enabled: true });
  return items;
}

module.exports = { classify, tooltipFor, hubWentOffline, trayTemplate, HUB_HEALTH_URL, HUB_ADMIN_URL, RUNNER_TASK };
