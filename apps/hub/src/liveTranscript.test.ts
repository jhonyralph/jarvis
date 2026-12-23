import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveTranscriptStore, transcriptText } from "./liveTranscript.js";
import { DocumentSeriesIndex, createLocalTextFile, listLocalFolder } from "./localFiles.js";

const meta = (liveSessionId: string, principal = "owner") => ({ liveSessionId, principal, runnerId: "local", sessionId: "s1", startedAt: 1_000 });

test("transcrição: grava na ordem mesmo com falas simultâneas e só devolve ao dono", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-live-transcript-"));
  try {
    const store = new LiveTranscriptStore(dir);
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.append(meta("live_aaa111"), { role: i % 2 ? "assistant" : "user", text: `fala ${i}`, ts: 2_000 + i })));
    await store.append(meta("live_bbb222", "outra-pessoa"), { role: "user", text: "não é sua", ts: 3_000 });
    await store.append(meta("../../etc"), { role: "user", text: "fora", ts: 1 });
    await store.append(meta("live_aaa111"), { role: "system" as any, text: "ignorada", ts: 1 });
    const read = await store.read("live_aaa111");
    assert.equal(read?.meta.principal, "owner");
    assert.deepEqual(read?.turns.map((turn) => turn.text), Array.from({ length: 20 }, (_, i) => `fala ${i}`));
    const mine = await store.list("owner");
    assert.deepEqual(mine.map((item) => item.liveSessionId), ["live_aaa111"]);
    assert.equal(await store.read("../../etc"), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("transcrição: linha cortada numa queda é ignorada e não contamina a fala seguinte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-live-transcript-"));
  try {
    const store = new LiveTranscriptStore(dir);
    await store.append(meta("live_ccc333"), { role: "user", text: "primeira", ts: 1 });
    writeFileSync(join(dir, "live_ccc333.jsonl"), readFileSync(join(dir, "live_ccc333.jsonl"), "utf8") + '{"role":"assistant","te', "utf8");
    const fresh = new LiveTranscriptStore(dir);
    await fresh.append(meta("live_ccc333"), { role: "assistant", text: "\nsegunda", ts: 2 });
    const read = await fresh.read("live_ccc333");
    assert.deepEqual(read?.turns.map((turn) => turn.text), ["primeira", "segunda"], "só a linha cortada se perde; a fala seguinte começa numa linha nova");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("texto da transcrição: junta falas seguidas do mesmo lado e, se longo, fica com o final", () => {
  const turns = [
    { role: "user" as const, text: "Pode começar", ts: 0 },
    { role: "user" as const, text: "a entrevista.", ts: 0 },
    { role: "assistant" as const, text: "Fale de você.", ts: 0 },
  ];
  const full = transcriptText(turns);
  assert.equal(full.turns, 2);
  assert.equal(full.text, "[--:--] Usuário: Pode começar a entrevista.\n[--:--] GPT-Live: Fale de você.");
  const cut = transcriptText(turns, 20);
  assert.equal(cut.truncated, true);
  assert.match(cut.text, /^\(início cortado\)\n.*Fale de você\.$/s);
});

test("arquivo local: cria as pastas que faltam, nunca sobrescreve e lista pastas primeiro", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-local-files-"));
  try {
    const target = join(dir, "entrevistas", "treino", "entrevista.md");
    const first = await createLocalTextFile(target, "um");
    const second = await createLocalTextFile(target, "dois");
    assert.deepEqual([first.ok, first.path], [true, target]);
    assert.deepEqual([second.ok, second.path], [true, join(dir, "entrevistas", "treino", "entrevista-2.md")]);
    assert.equal(readFileSync(target, "utf8"), "um");
    await createLocalTextFile(join(dir, "entrevistas", "a.txt"), "a");
    const listed = await listLocalFolder(join(dir, "entrevistas"));
    assert.deepEqual(listed.entries?.map((entry) => [entry.name, entry.dir]), [["treino", true], ["a.txt", false]]);
    assert.equal(listed.entries?.[1].size, 1);
    const missing = await listLocalFolder(join(dir, "nao-existe"));
    assert.deepEqual([missing.ok, missing.error], [false, "a pasta não existe"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("série de documentos: lembra a pasta por usuário e tema, e sobrevive a reinício", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-series-"));
  try {
    const file = join(dir, "sub", "series.json");
    const index = new DocumentSeriesIndex(file);
    assert.equal(await index.folder("owner", "entrevista"), undefined);
    await index.remember("owner", "entrevista", "C:\\docs\\entrevistas");
    await index.remember("outra", "entrevista", "C:\\outra");
    const reloaded = new DocumentSeriesIndex(file);
    assert.equal(await reloaded.folder("owner", "entrevista"), "C:\\docs\\entrevistas");
    assert.equal(await reloaded.folder("owner", "relatorio"), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
