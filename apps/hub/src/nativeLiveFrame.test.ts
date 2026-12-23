/**
 * Regressão 2026-12-20: o roteador de frames do Live NATIVO (app.js → handleNativeLiveFrame) termina
 * com "return true" para todo frame 'live_*' — e engolia o 'live_reply', que é o resultado de uma
 * ferramenta do GPT-Live do NAVEGADOR. A ferramenta rodava no Hub, mas o resultado nunca voltava à
 * OpenAI e a Live ficava muda depois de "vou checar… só um segundo". A função é extraída do próprio
 * app.js para o teste não testar uma cópia.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP_JS = readFileSync(fileURLToPath(new URL("../web/app.js", import.meta.url)), "utf8").replace(/\r\n/g, "\n");

function loadHandler() {
  const start = APP_JS.indexOf("    function handleNativeLiveFrame(m){");
  assert.ok(start >= 0, "handleNativeLiveFrame sumiu do app.js");
  const end = APP_JS.indexOf("\n    }\n", start);
  const source = APP_JS.slice(start, end + "\n    }".length);
  const states: unknown[] = [];
  const factory = new Function(
    "nativeLiveOpenWaiters", "handleNativeLiveState", "applyGptLiveUsage", "rejectNativeLiveOpenWaiter", "toast", "nativeLiveSessionId",
    `${source}\nreturn handleNativeLiveFrame;`,
  );
  const handler = factory(new Map(), (s: unknown) => states.push(s), () => {}, () => false, () => {}, "") as (m: unknown) => boolean;
  return { handler, states };
}

test("o resultado de ferramenta do GPT-Live do navegador passa adiante (não é engolido pelo Live nativo)", () => {
  const { handler } = loadHandler();
  assert.equal(handler({ t: "live_reply", liveSessionId: "live_x", requestId: "live_1", text: "ok" }), false);
});

test("frames do Live nativo continuam sendo tratados por ele", () => {
  const { handler, states } = loadHandler();
  assert.equal(handler({ t: "live_state", state: "active", liveSessionId: "live_n" }), true);
  assert.equal(states.length, 1);
  assert.equal(handler({ t: "gpt_live_answer" }), false, "frames que não são 'live_*' não são dele");
});
