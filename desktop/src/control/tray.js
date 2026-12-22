// The Electron tray: renders the pure menu model (status.js) and wires clicks to the probed actions
// (register-control-ipc.js). Icon color + tooltip reflect live Hub/Runner status; a one-shot native
// notification fires when the Hub goes offline. Left-click opens the app; right-click shows the menu.

const { Tray, Menu, nativeImage, shell, Notification, app } = require("electron");
const { trayTemplate, tooltipFor } = require("./status.js");
const { t } = require("../shared/i18n.js");
const { dataUrl } = require("./tray-icons.js");
const { startControl } = require("./register-control-ipc.js");

function createTray({ showWindow, quit, openHubSetup, voice }) {
  const iconFor = (level) => nativeImage.createFromDataURL(dataUrl(level)).resize({ width: 16, height: 16 });
  const notify = (title, body) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body });
    n.on("click", () => showWindow());
    n.show();
  };

  const tray = new Tray(iconFor("down"));
  tray.setToolTip("Jarvis");
  let control = null;

  const onClick = async (id) => {
    const a = control && control.actions;
    switch (id) {
      case "open": return showWindow();
      case "hub-config": return openHubSetup && openHubSetup();
      case "hub-restart": notify("Jarvis", t("notify.hubRestarting")); return a && a.restartHub();
      case "hub-start": notify("Jarvis", t("notify.hubStarting")); return a && a.startHub();
      case "update-runners": notify("Jarvis", t("notify.updatingRunners")); return a && a.updateRunners();
      case "runner-start": return a && a.runnerControl("start");
      case "runner-stop": return a && a.runnerControl("stop");
      case "runner-update": notify("Jarvis", t("notify.runnerUpdating")); return a && a.runnerSelfUpdate();
      case "logs-hub": return shell.openPath(a && a.logPath("hub"));
      case "logs-runner": return shell.openPath(a && a.logPath("runner"));
      case "voice-widget": return voice.toggleWidget();
      case "voice-shortcut": return voice.toggleShortcut();
      case "login": {
        const cur = app.getLoginItemSettings().openAtLogin;
        app.setLoginItemSettings({ openAtLogin: !cur, args: ["--tray"] });
        if (a) rebuild(a.getState()); // reflect the new checkbox immediately
        return;
      }
      case "quit": return quit();
      default: return undefined;
    }
  };

  function rebuild(st) {
    if (!st) return;
    tray.setImage(iconFor(st.level));
    tray.setToolTip(tooltipFor(st)); // recalculado: o idioma pode ter mudado desde a sondagem
    const template = trayTemplate(st, { openAtLogin: app.getLoginItemSettings().openAtLogin, voice: voice && voice.state() }).map((i) => {
      if (i.type === "separator") return { type: "separator" };
      const item = { label: i.label, enabled: i.enabled !== false, click: () => void onClick(i.id) };
      if (i.type === "checkbox") { item.type = "checkbox"; item.checked = !!i.checked; }
      return item;
    });
    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  tray.on("click", () => showWindow());
  control = startControl({ onState: rebuild, notify });

  return {
    notify: (text) => notify("Jarvis", text),
    destroy: () => { if (control) control.stop(); tray.destroy(); },
    // Troca de idioma (window.jarvis.setLanguage): redesenha menu e tooltip já, com o último estado
    // sondado, em vez de esperar a próxima mudança de estado — que pode nunca vir.
    refresh: () => { const st = control && control.actions.getState(); if (st) rebuild(st); },
  };
}

module.exports = { createTray };
