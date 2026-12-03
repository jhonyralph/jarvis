import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDue, scheduleLabel, validateCron, RoutineStore, routineNeedsOwner, type Routine } from "./routines.js";

function routine(over: Partial<Routine> = {}): Routine {
  return { id: "r1", name: "Testes noturnos", prompt: "rode os testes", hour: 8, minute: 0, enabled: true, createdAt: 0, ...over };
}
// A specific local time: Wed 2026-07-15 08:00. getDay(): 0=Sun … 3=Wed.
const wed0800 = () => new Date(2026, 6, 15, 8, 0, 0);

test("isDue: fires at the exact hour+minute", () => {
  assert.equal(isDue(routine(), wed0800()), true);
  assert.equal(isDue(routine(), new Date(2026, 6, 15, 8, 1, 0)), false, "one minute off → no");
  assert.equal(isDue(routine(), new Date(2026, 6, 15, 9, 0, 0)), false, "wrong hour → no");
});

test("isDue: disabled routines never fire", () => {
  assert.equal(isDue(routine({ enabled: false }), wed0800()), false);
});

test("isDue: weekday filter restricts the days", () => {
  assert.equal(isDue(routine({ days: [1, 2, 3, 4, 5] }), wed0800()), true, "Wed is in seg–sex");
  assert.equal(isDue(routine({ days: [0, 6] }), wed0800()), false, "Wed not in weekend");
  assert.equal(isDue(routine({ days: [] }), wed0800()), true, "empty days = every day");
});

test("isDue: at most once per minute (guards a sub-minute re-tick)", () => {
  const now = wed0800();
  const r = routine({ lastRunAt: now.getTime() });   // already ran this minute
  assert.equal(isDue(r, now), false);
  const r2 = routine({ lastRunAt: new Date(2026, 6, 15, 7, 59, 0).getTime() }); // ran the previous minute
  assert.equal(isDue(r2, now), true);
});

test("scheduleLabel is human-readable", () => {
  assert.equal(scheduleLabel(routine({ hour: 8, minute: 5 })), "todo dia 08:05");
  assert.equal(scheduleLabel(routine({ days: [1, 2, 3, 4, 5], hour: 9, minute: 30 })), "seg,ter,qua,qui,sex 09:30");
});

test("cron supports steps, ranges, lists, aliases and common macros", () => {
  assert.equal(isDue(routine({ cron: "*/15 8-10 * * MON-FRI" }), new Date(2026, 6, 15, 9, 30)), true);
  assert.equal(isDue(routine({ cron: "*/15 8-10 * * MON-FRI" }), new Date(2026, 6, 15, 9, 31)), false);
  assert.equal(isDue(routine({ cron: "0 8,12 * JAN,JUL *" }), new Date(2026, 6, 15, 12, 0)), true);
  assert.equal(isDue(routine({ cron: "@weekly" }), new Date(2026, 6, 19, 0, 0)), true, "Sunday midnight");
});

test("cron follows standard day-of-month OR day-of-week semantics", () => {
  const r = routine({ cron: "0 8 15 * 1" });
  assert.equal(isDue(r, new Date(2026, 6, 15, 8, 0)), true, "the 15th matches even on Wednesday");
  assert.equal(isDue(r, new Date(2026, 6, 20, 8, 0)), true, "Monday matches even when it is not the 15th");
  assert.equal(isDue(r, new Date(2026, 6, 21, 8, 0)), false);
});

test("cron validation returns normalized descriptions and actionable field errors", () => {
  assert.deepEqual(validateCron("  0   8 * * 1-5 "), { ok: true, expression: "0 8 * * 1-5", description: "Seg–sex às 08:00" });
  assert.deepEqual(validateCron("@daily"), { ok: true, expression: "0 0 * * *", description: "Todo dia às 00:00" });
  const badMinute = validateCron("60 8 * * *"), badFields = validateCron("0 8 * *"), badStep = validateCron("*/0 * * * *");
  assert.match(badMinute.ok ? "" : badMinute.error, /minuto.*0–59/);
  assert.match(badFields.ok ? "" : badFields.error, /5 campos/);
  assert.match(badStep.ok ? "" : badStep.error, /passo inválido/);
});

test("cron validation accepts natural interval schedules and shows concrete values", () => {
  assert.deepEqual(validateCron("a cada 3 horas"), { ok: true, expression: "0 */3 * * *", description: "A cada 3 horas" });
  assert.deepEqual(validateCron("a casa 4 horas"), { ok: true, expression: "0 */4 * * *", description: "A cada 4 horas" });
  assert.deepEqual(validateCron("cada 2 dias às 08:30"), { ok: true, expression: "30 8 */2 * *", description: "A cada 2 dias às 08:30" });
  assert.deepEqual(validateCron("a cada 2 dias a cada 6 horas"), { ok: true, expression: "0 */6 */2 * *", description: "A cada 2 dias, a cada 6 horas" });
});

test("cron keeps the at-most-once guard and has readable labels", () => {
  const now = new Date(2026, 6, 15, 8, 0);
  assert.equal(isDue(routine({ cron: "0 8 * * *", lastRunAt: now.getTime() }), now), false);
  assert.equal(scheduleLabel(routine({ cron: "*/15 * * * *" })), "A cada 15 minutos");
});

test("RoutineStore: CRUD round-trips and persists", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-routines-"));
  try {
    const s = new RoutineStore(dir);
    const r = s.add({ name: "Manhã", prompt: "resumo", hour: 9, minute: 0, cron: "0 9 * * 1-5", days: [1, 2, 3, 4, 5], runnerId: "machine-2", agent: "gemini", model: "auto", auto: { effort: true }, cwd: "/repo", speak: true });
    assert.ok(r.id);
    assert.equal(r.enabled, true);
    assert.equal(s.list().length, 1);
    assert.equal(r.runnerId, "machine-2");
    assert.equal(r.agent, "gemini");
    assert.equal(r.cron, "0 9 * * 1-5");
    assert.equal(r.auto?.effort, true);
    s.update(r.id, { minute: 30, enabled: false });
    assert.equal(s.get(r.id)?.minute, 30);
    assert.equal(s.get(r.id)?.enabled, false);
    // survives a reload from disk
    assert.equal(new RoutineStore(dir).get(r.id)?.minute, 30);
    assert.equal(new RoutineStore(dir).get(r.id)?.runnerId, "machine-2");
    assert.equal(s.remove(r.id), true);
    assert.equal(s.list().length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("RoutineStore.due + markRun: fires once, then not again in the same minute", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-routines-"));
  try {
    const s = new RoutineStore(dir);
    const r = s.add({ name: "x", prompt: "p", hour: 8, minute: 0 });
    const now = wed0800();
    assert.deepEqual(s.due(now).map((x) => x.id), [r.id], "due at 08:00");
    s.markRun(r.id, now.getTime());
    assert.deepEqual(s.due(now).map((x) => x.id), [], "not due again in the same minute");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("RoutineStore persists server-owned context identity and migrates legacy routines", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-routines-binding-"));
  try {
    const store = new RoutineStore(dir);
    const bound = store.add({ name: "Contexto", prompt: "eventos amanhã", hour: 8, minute: 0, principalId: "mallory" } as never, { principalId: "alice", deviceId: "phone" });
    assert.equal(bound.principalId, "alice");
    assert.equal(bound.deviceId, "phone");
    store.update(bound.id, {}, { principalId: "mallory", deviceId: "other" });
    assert.equal(store.get(bound.id)?.principalId, "alice", "a later client/device cannot rebind an existing routine");
    assert.equal(new RoutineStore(dir).get(bound.id)?.deviceId, "phone");

    const legacy = store.add({ name: "Legada", prompt: "agenda", hour: 9, minute: 0 });
    assert.equal(legacy.principalId, undefined);
    assert.equal(store.update(legacy.id, {}, { principalId: "alice", deviceId: "tablet" })?.principalId, "alice");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("RoutineStore clamps out-of-range hour/minute", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-routines-"));
  try {
    const r = new RoutineStore(dir).add({ name: "x", prompt: "p", hour: 99, minute: -5 });
    assert.equal(r.hour, 23);
    assert.equal(r.minute, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("RoutineStore rejects invalid cron without partially mutating a routine", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-routines-"));
  try {
    const s = new RoutineStore(dir), r = s.add({ name: "original", prompt: "p", hour: 8, minute: 0, cron: "0 8 * * *" });
    assert.throws(() => s.add({ name: "bad", prompt: "p", hour: 0, minute: 0, cron: "99 * * * *" }), /minuto/);
    assert.throws(() => s.update(r.id, { name: "mutated", cron: "bad" }), /5 campos/);
    assert.equal(s.get(r.id)?.name, "original");
    assert.equal(s.list().length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("natural intervals that do not fit one cron line are refused with what to use instead (issue #3)", () => {
  for (const text of ["every 90 minutes", "a cada 45 minutos", "a cada 7 minutos"]) {
    const v = validateCron(text);
    assert.equal(v.ok, false, text);
    assert.match(v.ok ? "" : v.error, /divida|recomeça a cada hora/, text);
    assert.match(v.ok ? "" : v.error, /15, 20, 30/, "diz quais valores servem");
  }
  for (const text of ["a cada 36 horas", "every 5 hours", "a cada 2 dias a cada 5 horas"]) {
    const v = validateCron(text);
    assert.equal(v.ok, false, text);
    assert.match(v.ok ? "" : v.error, /meia-noite/, text);
  }
  const days = validateCron("a cada 45 dias");
  assert.equal(days.ok, false, "45 dias viraria 'dia 1 de todo mês'");
  assert.match(days.ok ? "" : days.error, /1 a 31 dias/);
});

test("natural intervals that DO fit keep working, and whole hours in minutes become hours (issue #3)", () => {
  assert.deepEqual(validateCron("every 15 minutes"), { ok: true, expression: "*/15 * * * *", description: "A cada 15 minutos" });
  assert.deepEqual(validateCron("a cada 120 minutos"), { ok: true, expression: "0 */2 * * *", description: "A cada 2 horas" });
  assert.deepEqual(validateCron("every 60 minutes"), { ok: true, expression: "0 */1 * * *", description: "A cada 1 hora" });
  assert.deepEqual(validateCron("a cada 24 horas"), { ok: true, expression: "0 0 * * *", description: "Todo dia às 00:00" });
  assert.deepEqual(validateCron("a cada 8 horas"), { ok: true, expression: "0 */8 * * *", description: "A cada 8 horas" });
  assert.deepEqual(validateCron("a cada 2 dias a cada 24 horas"), { ok: true, expression: "0 0 */2 * *", description: "A cada 2 dias às 00:00" });
});

test("hand-typed cron: step larger than the field is refused; a non-dividing step is kept but described honestly (issue #3)", () => {
  for (const expr of ["*/90 * * * *", "0 */36 * * *", "0 8 */45 * *", "10-20/30 * * * *"]) {
    const v = validateCron(expr);
    assert.equal(v.ok, false, expr);
    assert.match(v.ok ? "" : v.error, /maior que o intervalo/, expr);
  }
  assert.equal(validateCron("*/60 * * * *").ok, true, "passo = tamanho do campo ainda é válido (de hora em hora)");
  assert.deepEqual(validateCron("*/45 * * * *"), { ok: true, expression: "*/45 * * * *", description: "Nos minutos 00 e 45 de cada hora" });
  assert.deepEqual(validateCron("0 */7 * * *"), { ok: true, expression: "0 */7 * * *", description: "Todo dia às 00:00, 07:00, 14:00 e 21:00" });
  // O que a descrição diz é o que dispara.
  const fires = [0, 45, 60, 105].map((min) => isDue(routine({ cron: "*/45 * * * *" }), new Date(2026, 6, 15, 8 + Math.floor(min / 60), min % 60)));
  assert.deepEqual(fires, [true, true, true, true]);
  assert.equal(isDue(routine({ cron: "*/90 * * * *" }), new Date(2026, 6, 15, 9, 0)), false, "cron salvo inválido não dispara (e a tela mostra 'Cron inválido')");
});

test("refusal messages are readable text, not escape sequences (issue #3)", () => {
  assert.deepEqual(validateCron("a cada 36 horas"), { ok: false, error: "“a cada 36 horas” não cabe numa agenda cron (ela recomeça à meia-noite). Use 1, 2, 3, 4, 6, 8, 12 ou 24 horas, ou dias (“a cada 2 dias às 08:00”)." });
  assert.deepEqual(validateCron("every 90 minutes"), { ok: false, error: "“a cada 90 minutos” não cabe numa agenda cron (ela recomeça a cada hora). Use 1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30 minutos, ou horas inteiras (“a cada 2 horas”)." });
  assert.deepEqual(validateCron("a cada 45 dias"), { ok: false, error: "“a cada 45 dias” não cabe numa agenda cron (ela recomeça todo mês). Use de 1 a 31 dias." });
  for (const text of ["a cada 36 horas", "every 90 minutes", "a cada 45 dias", "*/90 * * * *"]) {
    const v = validateCron(text);
    assert.equal(v.ok, false, text);
    assert.equal(!v.ok && v.error.includes("\\"), false, "sem barra invertida (escape mal gravado): " + text);
  }
});

test("routineNeedsOwner: rotina legada sem dono não roda com a auth ligada", () => {
  assert.equal(routineNeedsOwner(routine(), true), true, "sem principalId + auth ligada → precisa de dono");
  assert.equal(routineNeedsOwner(routine({ principalId: "  " }), true), true, "principalId em branco conta como ausente");
  assert.equal(routineNeedsOwner(routine({ principalId: "user-1" }), true), false, "vinculada → pode rodar");
  assert.equal(routineNeedsOwner(routine(), false), false, "auth desligada → instalação local roda sem dono");
});
