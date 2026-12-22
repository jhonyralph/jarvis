// A bolinha de voz e o atalho global, com o Electron de mentira (ele nunca roda em CI).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const req = createRequire(import.meta.url);
const { createVoiceWidget, placeWidget, SIZE, SHORTCUT } = req("./voice-widget.js");
const { trayTemplate, classify } = req("../control/status.js");
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };

function world({ prefs = {}, taken = false, page = true } = {}) {
  const w = { file: JSON.stringify(prefs), windows: [], keys: {}, ipc: {}, sent: [], shown: 0, changes: 0, warned: [] };
  const hub = { send: (channel) => w.sent.push(channel) };
  class BrowserWindow {
    constructor(opts) { this.opts = opts; this.ev = {}; this.got = []; this.dead = false; w.windows.push(this);
      this.webContents = { send: (_c, payload) => this.got.push(payload), on: (k, f) => { this.ev[`wc:${k}`] = f; }, setWindowOpenHandler() {} }; }
    isDestroyed() { return this.dead; } setAlwaysOnTop() {} once(k, f) { this.ev[k] = f; } on(k, f) { this.ev[k] = f; }
    getPosition() { return [300, 400]; } showInactive() { this.visible = true; } loadFile() { return Promise.resolve(); }
    destroy() { this.dead = true; this.ev.closed(); }
  }
  w.widget = createVoiceWidget({
    BrowserWindow, userDataDir: "x", hubPage: () => (page ? hub : null), showWindow: () => { w.shown++; }, onChange: () => { w.changes++; }, warn: (m) => w.warned.push(m), log: { warn() {}, error() {} },
    globalShortcut: { register: (k, f) => { if (taken) return false; w.keys[k] = f; return true; }, unregister: (k) => { delete w.keys[k]; } },
    screen: { getAllDisplays: () => [{ workArea: AREA }], getPrimaryDisplay: () => ({ workArea: AREA }) },
    ipcMain: { on: (c, f) => { w.ipc[c] = f; } },
    io: { readFile: () => w.file, writeFile: (_f, body) => { w.file = body; }, mkdir() {}, join: (...p) => p.join("/") },
  });
  return Object.assign(w, { hub, saved: () => JSON.parse(w.file), last: () => w.windows.at(-1) });
}

test("nasce desligado: nem janela nem atalho até o dono ligar", () => {
  const w = world();
  assert.deepEqual([w.windows.length, Object.keys(w.keys).length], [0, 0]);
  assert.equal(w.widget.state().widget, false); assert.equal(w.widget.state().shortcut, false);
});

test("a bolinha não rouba o foco e a escolha é guardada sem apagar o idioma", () => {
  const w = world({ prefs: { lang: "es" } });
  w.widget.toggleWidget();
  const { opts } = w.last();
  assert.deepEqual([opts.focusable, opts.alwaysOnTop, opts.skipTaskbar, opts.webPreferences.sandbox, opts.webPreferences.nodeIntegration], [false, true, true, true, false]);
  assert.deepEqual(w.saved(), { lang: "es", widget: true });
  w.last().ev.moved(); assert.deepEqual(w.saved().widgetPos, { x: 300, y: 400 });
  w.widget.toggleWidget();
  assert.deepEqual([w.last().dead, w.widget.state().widget, w.saved().widget], [true, false, false]);
});

test("reabre ligada e no mesmo lugar", () => {
  const w = world({ prefs: { widget: true, voiceShortcut: true, widgetPos: { x: 50, y: 60 } } });
  assert.deepEqual([w.last().opts.x, w.last().opts.y], [50, 60]);
  assert.equal(w.widget.state().shortcut, true);
});

test("posição guardada num monitor que não existe mais volta para a tela principal", () => {
  const corner = { x: 1920 - SIZE.width - 24, y: 1040 - SIZE.height - 24 };
  assert.deepEqual(placeWidget({ x: 2500, y: 100 }, [AREA], AREA), corner);
  assert.deepEqual(placeWidget(undefined, [AREA], AREA), corner);
  assert.deepEqual(placeWidget({ x: "10", y: 5 }, [AREA], AREA), corner);
  assert.deepEqual(placeWidget({ x: 2500, y: 100 }, [AREA, { x: 1920, y: 0, width: 1920, height: 1040 }], AREA), { x: 2500, y: 100 });
});

test("atalho e clique pedem à página para falar ou parar; sem o Hub, abrem a janela", () => {
  const w = world({ prefs: { widget: true } });
  w.widget.toggleShortcut(); w.keys[SHORTCUT]();
  w.ipc["jarvis:widget:toggle"]({ sender: w.last().webContents });
  assert.deepEqual(w.sent, ["jarvis:voice:toggle", "jarvis:voice:toggle"]);
  w.ipc["jarvis:widget:toggle"]({ sender: {} }); w.ipc["jarvis:widget:open"]({ sender: {} });
  assert.deepEqual([w.sent.length, w.shown], [2, 0], "só a própria bolinha manda nela");
  const off = world({ page: false }); off.widget.toggleShortcut(); off.keys[SHORTCUT]();
  assert.deepEqual([off.shown, off.sent.length], [1, 0]);
});

test("atalho já usado por outro programa: avisa e continua desligado", () => {
  const w = world({ taken: true });
  w.widget.toggleShortcut();
  assert.equal(w.widget.state().shortcut, false); assert.equal(w.saved().voiceShortcut, false);
  assert.match(w.warned[0], /outro programa/);
});

test("o estado só vem da página do Hub, e some quando ela sai", () => {
  const w = world({ prefs: { widget: true } }), presence = w.ipc["jarvis:presence"], win = w.last();
  presence({ sender: {} }, "speaking"); assert.equal(win.got.length, 0);
  presence({ sender: w.hub }, "listening"); presence({ sender: w.hub }, "<b>x</b>");
  assert.deepEqual(win.got.map((g) => g.state), ["listening"]); assert.equal(win.got[0].label, "Escutando…");
  w.widget.pageLeft(); assert.equal(win.got.at(-1).state, "offline");
});

test("menu da bandeja: mostra os dois interruptores com o estado atual", () => {
  const st = classify({ hasHub: false, hubReachable: false, hasRunnerTask: false, runnerRunning: null });
  const items = trayTemplate(st, { voice: { widget: true, shortcut: false, shortcutLabel: "Ctrl+Alt+J" } });
  assert.equal(items.find((i) => i.id === "voice-widget").checked, true);
  const shortcut = items.find((i) => i.id === "voice-shortcut");
  assert.equal(shortcut.checked, false); assert.match(shortcut.label, /Ctrl\+Alt\+J/);
  assert.equal(trayTemplate(st).some((i) => i.id === "voice-widget"), false);
});
