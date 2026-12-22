import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentEventBridge, createEventSequencer } from "@jarvis/core";
import { LoopGuard, loopNotice, type AgentLoop } from "./loopGuard.js";

let id = 0;
/** Roda uma lista de chamadas ("Ferramenta argumentos") e devolve os avisos, com a posição de cada um. */
function run(calls: string[], opts: { guard?: LoopGuard; turn?: string; parentId?: string } = {}): Array<AgentLoop & { at: number }> {
  const guard = opts.guard || new LoopGuard(), bridge = createAgentEventBridge(opts.turn || "t1", createEventSequencer(opts.turn || "t1"));
  return calls.flatMap((call, i) => {
    const [name] = call.split(" "), loop = guard.observe("s1", bridge.provider({ kind: "tool", name, summary: name, detail: call, argsKey: call, toolId: `c${++id}`, parentId: opts.parentId }));
    return loop ? [{ ...loop, at: i + 1 }] : [];
  });
}
const times = (n: number, ...calls: string[]) => Array.from({ length: n }, () => calls).flat();

test("a mesma chamada seguida: avisa na 5ª e de novo só quando dobra", () => {
  assert.deepEqual(run(times(4, "Bash npm test")), []);
  const got = run(times(14, "Bash npm test"));
  assert.deepEqual(got.map((l) => [l.at, l.times, l.level]), [[5, 5, 1], [10, 10, 2]]);
  assert.match(loopNotice(got[0]), /mesma chamada 5 vezes seguidas \(Bash\)/);
});

test("ciclo curto repetido: A-B e A-B-C", () => {
  assert.deepEqual(run(times(4, "Read a", "Bash ls")).map((l) => [l.at, l.period, l.times]), [[8, 2, 4]]);
  assert.deepEqual(run(times(4, "Read a", "Bash ls", "Grep x")).map((l) => [l.at, l.period]), [[12, 3]]);
  assert.match(loopNotice(run(times(4, "Read a", "Bash ls"))[0]), /ciclo de 2 chamadas/);
});

test("trabalho normal não vira alarme", () => {
  assert.deepEqual(run(Array.from({ length: 20 }, (_, i) => `Read app.js:${i * 200}`)), [], "trechos diferentes do mesmo arquivo");
  assert.deepEqual(run(Array.from({ length: 12 }, (_, i) => [`Edit a.ts v${i}`, "Bash npm test"]).flat()), [], "editar e testar");
  assert.deepEqual(run(times(20, "Bash sleep 30; gh run view 1")), [], "acompanhar um CI");
  assert.deepEqual(run(times(20, "TaskOutput x")), []);
  assert.deepEqual(run(times(20, "Read a"), { parentId: "sub1" }), [], "subagentes em paralelo não se misturam");
});

test("cada turno começa do zero, e o mesmo item reemitido não conta duas vezes", () => {
  const guard = new LoopGuard();
  assert.deepEqual(run(times(4, "Bash x"), { guard, turn: "t1" }), []);
  assert.deepEqual(run(times(4, "Bash x"), { guard, turn: "t2" }), []);
  const bridge = createAgentEventBridge("t9", createEventSequencer("t9"));
  for (let i = 0; i < 12; i++) assert.equal(guard.observe("s2", bridge.provider({ kind: "tool", name: "Bash", argsKey: "k", toolId: "mesmo" })), undefined);
});

test("máquina antiga, sem a chave dos argumentos: não adivinha", () => {
  const guard = new LoopGuard(), bridge = createAgentEventBridge("t1", createEventSequencer("t1"));
  for (let i = 0; i < 12; i++) assert.equal(guard.observe("s1", bridge.provider({ kind: "tool", name: "Bash", summary: "Bash: npm test", toolId: `x${i}` })), undefined);
});
