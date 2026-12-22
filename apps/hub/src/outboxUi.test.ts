import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../web/outbox.js", import.meta.url), "utf8");
function world() {
  const disk = new Map<string, string>(), sent: any[] = [], state = { online: false, now: 1_000, user: "dono", full: false };
  const storage = { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => { if (state.full) throw new Error("QuotaExceeded"); disk.set(k, v); }, removeItem: (k: string) => { disk.delete(k); } };
  const open = () => { const ctx: any = {}; ctx.window = ctx; runInNewContext(source, ctx); return ctx.createJarvisOutbox({ storage, now: () => state.now, user: () => state.user, send: (m: any) => { if (!state.online) return false; sent.push(JSON.parse(JSON.stringify(m))); return true; } }); };
  return { disk, sent, state, open };
}
const msg = (id: string, over = {}) => ({ msgId: id, runnerId: "local", sid: "s1", text: "oi " + id, opts: { model: "m" }, ...over });
const ids = (list: any[]) => [...list].map((i) => i.msgId);

test("escrita sem conexão sobrevive ao app fechado e sai na ordem quando volta", () => {
  const w = world();
  const a = w.open(); a.park(msg("1")); a.park(msg("2")); a.flush();
  assert.equal(w.sent.length, 0);
  const b = w.open();
  assert.deepEqual(ids(b.pending("local", "s1")), ["1", "2"]);
  w.state.online = true; b.flush();
  assert.deepEqual(w.sent.map((m) => [m.t, m.msgId, m.sessionId, m.model]), [["outbox_send", "1", "s1", "m"], ["outbox_send", "2", "s1", "m"]]);
  assert.deepEqual(ids(b.pending("local", "s1")), []);
  b.ack({ msgId: "1" }); b.ack({ msgId: "2", duplicate: true });
  assert.equal(w.open().size(), 0);
});

test("enviada num socket morto: sem confirmação, o MESMO id é reenviado na reconexão", () => {
  const w = world(); w.state.online = true;
  const o = w.open(); o.track(msg("1")); o.track(msg("2")); o.ack({ msgId: "2" });
  o.flush();
  assert.deepEqual(w.sent.map((m) => m.msgId), ["1"]);
});

test("mensagem velha não sai sozinha; recusada mostra o motivo; outro usuário não envia as suas", () => {
  const w = world(); w.state.online = true;
  const o = w.open(); o.park(msg("velha")); w.state.now += 13 * 3600_000; o.flush();
  assert.equal(w.sent.length, 0);
  assert.equal(o.pending("local", "s1")[0].expired, true);
  o.retry("velha"); assert.deepEqual(w.sent.map((m) => m.msgId), ["velha"]);
  o.ack({ msgId: "velha", ok: false, error: "sem acesso" });
  assert.equal(o.pending("local", "s1")[0].error, "sem acesso");
  o.flush(); assert.equal(w.sent.length, 1, "recusada não fica tentando");
  w.state.user = "convidado"; assert.deepEqual(ids(o.pending("local", "s1")), []);
});

test("sem espaço ou grande demais devolve false, para o texto voltar ao composer", () => {
  const w = world(); const o = w.open();
  w.state.full = true; assert.equal(o.park(msg("1")), false);
  w.state.full = false; assert.equal(o.park(msg("2", { text: "x".repeat(1_600_000) })), false);
  assert.equal(o.size(), 0);
});

test("duas abas: uma não apaga o que a outra escreveu nem traz de volta o que já saiu", () => {
  const w = world(); const a = w.open(), b = w.open();
  a.park(msg("1")); b.park(msg("2"));
  assert.deepEqual(ids(w.open().pending("local", "s1")), ["1", "2"]);
  a.ack({ msgId: "1" });
  b.park(msg("3"));
  assert.deepEqual(ids(w.open().pending("local", "s1")), ["2", "3"]);
  w.state.online = true; a.flush();
  assert.deepEqual(w.sent.map((m) => m.msgId), ["2", "3"], "a aba que reconecta leva as mensagens das duas");
});
