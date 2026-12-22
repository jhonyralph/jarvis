import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const code = readFileSync(fileURLToPath(new URL("../web/camera.js", import.meta.url)), "utf8");
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

/** DOM mínimo: só o que a câmera usa. */
function world(opts: { cameras?: number; error?: string; hold?: boolean; native?: string; touch?: boolean } = {}) {
  const nodes: any[] = [], listeners: Record<string, any> = {}, tracks: { stopped: boolean }[] = [], photos: any[] = [], files: any[] = [], asked: any[] = [];
  let release = () => {}, closed = 0;
  const node = (tag: string): any => {
    const classes = new Set<string>();
    const n: any = { tag, children: [], style: {}, attrs: {}, ev: {}, classList: { toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); }, contains: (c: string) => classes.has(c) },
      set className(v: string) { for (const c of v.split(" ")) classes.add(c); }, append(c: any) { n.children.push(c); }, setAttribute(k: string, v: string) { n.attrs[k] = v; }, addEventListener(k: string, f: any) { n.ev[k] = f; },
      remove() { n.removed = true; }, focus() {}, click() { n.clicked = true; }, play: async () => {}, videoWidth: 4000, videoHeight: 3000,
      getContext: () => ({ drawImage() {} }), toDataURL: (type: string) => `data:${type};base64,Rk9UTw==` };
    nodes.push(n); return n;
  };
  const document = { createElement: node, body: node("body"), hidden: false, addEventListener: (k: string, f: any) => { listeners[k] = f; }, removeEventListener: (k: string) => { delete listeners[k]; } };
  const mediaDevices = {
    async getUserMedia(c: any) {
      asked.push(c);
      if (opts.hold) await new Promise<void>((r) => { release = r; });
      if (opts.error) throw Object.assign(new Error("x"), { name: opts.error });
      const track = { stopped: false, stop() { track.stopped = true; }, getSettings: () => ({ deviceId: "cam0" }) }; tracks.push(track);
      return { getTracks: () => [track], getVideoTracks: () => [track] };
    },
    enumerateDevices: async () => Array.from({ length: opts.cameras ?? 1 }, (_, i) => ({ kind: "videoinput", deviceId: `cam${i}` })),
  };
  const window: any = { matchMedia: () => ({ matches: !!opts.touch }), ...(opts.native ? { Capacitor: { isNativePlatform: () => true, getPlatform: () => opts.native } } : {}) };
  vm.runInNewContext(code, { window, document, navigator: { mediaDevices }, createImageBitmap: async (f: any) => { if (f.bad) throw new Error("formato"); return { width: 4000, height: 3000 }; }, Date, Math, Object, String, Error });
  const camera = window.createJarvisCamera({ onPhoto: (p: any) => photos.push(p), onFile: (f: any) => files.push(f), onClose: () => { closed++; } });
  const button = (text: string) => nodes.find((n) => n.tag === "button" && String(n.textContent).includes(text));
  return { api: window.createJarvisCamera, camera, nodes, listeners, tracks, photos, files, asked, button, document, release: () => release(), closed: () => closed, note: () => nodes.find((n) => n.attrs.role === "status")?.textContent };
}

test("a foto é reduzida sem deformar e o celular usa a câmera do aparelho", () => {
  const { api } = world();
  assert.deepEqual({ ...api.fit(4000, 3000) }, { width: 1568, height: 1176 });
  assert.deepEqual({ ...api.fit(640, 480) }, { width: 640, height: 480 });
  assert.deepEqual([api.captureMode({ native: "", touch: false }), api.captureMode({ native: "", touch: true }), api.captureMode({ native: "android" }), api.captureMode({ native: "ios", touch: true })], ["preview", "device", "device", "preview"]);
});

test("prévia: só vídeo, uma foto, e a câmera apaga ao tirar", async () => {
  const w = world(); w.camera.open(); await tick();
  assert.equal(w.asked[0].audio, false, "nunca pede o microfone");
  assert.equal(w.button("Trocar").classList.contains("hidden"), true);
  w.button("📷").onclick();
  assert.equal(w.photos.length, 1);
  assert.match(w.photos[0].name, /^foto-\d+\.jpg$/); assert.match(w.photos[0].url, /^data:image\/jpeg;base64,/);
  assert.equal(w.tracks[0].stopped, true); assert.equal(w.closed(), 1);
});

test("fechar, Esc ou trocar de aba apagam a câmera sem anexar nada", async () => {
  for (const leave of ["Cancelar", "keydown", "visibilitychange"]) {
    const w = world(); w.camera.open(); await tick();
    if (leave === "Cancelar") w.button(leave).onclick();
    else { w.document.hidden = true; w.listeners[leave]({ key: "Escape", preventDefault() {}, stopPropagation() {} }); }
    assert.deepEqual([w.tracks[0].stopped, w.photos.length, Object.keys(w.listeners).length], [true, 0, 0], leave);
  }
});

test("fechada enquanto o sistema pergunta: a permissão dada depois não deixa a câmera ligada", async () => {
  const w = world({ hold: true }); w.camera.open(); await tick();
  w.camera.close(); w.release(); await tick();
  assert.equal(w.tracks.length, 1); assert.equal(w.tracks[0].stopped, true);
});

test("com duas câmeras dá para trocar, e a anterior é desligada", async () => {
  const w = world({ cameras: 2 }); w.camera.open(); await tick();
  const swap = w.button("Trocar"); assert.equal(swap.classList.contains("hidden"), false);
  swap.onclick(); await tick();
  assert.equal(w.asked[1].video.deviceId.exact, "cam1");
  assert.deepEqual(w.tracks.map((t) => t.stopped), [true, false]);
});

test("câmera bloqueada, ausente ou ocupada: a tela diz o motivo e não deixa fotografar", async () => {
  for (const [error, says] of [["NotAllowedError", /bloqueada/], ["NotFoundError", /Nenhuma câmera/], ["NotReadableError", /em uso/]] as const) {
    const w = world({ error }); w.camera.open(); await tick();
    assert.match(w.note(), says); assert.equal(w.button("📷").disabled, true);
  }
});

test("celular: a foto do aparelho sai reduzida, e o formato que o navegador não abre vai como veio", async () => {
  const w = world({ touch: true });
  w.camera.open(); let input = w.nodes.find((n) => n.tag === "input");
  assert.deepEqual([input.attrs.capture, input.accept, input.clicked, w.asked.length], ["environment", "image/*", true, 0]);
  input.files = [{ name: "IMG_1.jpg" }]; await input.onchange();
  assert.equal(w.photos.length, 1); assert.equal(input.removed, true);
  w.camera.open(); input = w.nodes.filter((n) => n.tag === "input")[1];
  input.files = [{ name: "IMG_2.heic", bad: true }]; await input.onchange();
  assert.deepEqual([w.photos.length, w.files.length], [1, 1]);
});
