import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSpawnHelperExecutable } from "./spawn-helper.js";

// O Windows não tem bit de execução: lá o chmod não muda nada e a asserção não provaria coisa alguma.
const posix = { skip: process.platform === "win32" ? "sem bit de execução no Windows" : false };

function fixture(run: (root: string, helper: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "jarvis-pty-"));
  try {
    const dir = join(root, "prebuilds", "darwin-arm64");
    mkdirSync(dir, { recursive: true });
    const helper = join(dir, "spawn-helper");
    writeFileSync(helper, "#!/bin/sh\nexit 0\n");
    chmodSync(helper, 0o644);
    run(root, helper);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("spawn-helper: devolve a execução que o pacote npm não traz, e de novo após um npm ci", posix, () => {
  fixture((root, helper) => {
    assert.deepEqual(ensureSpawnHelperExecutable(root, "darwin", "arm64"), [helper]);
    assert.equal(statSync(helper).mode & 0o777, 0o755);
    assert.deepEqual(ensureSpawnHelperExecutable(root, "darwin", "arm64"), [], "já executável: não mexe");
    chmodSync(helper, 0o644);
    assert.deepEqual(ensureSpawnHelperExecutable(root, "darwin", "arm64"), [helper]);
  });
});

test("spawn-helper: fora do macOS não toca em nada; sem o arquivo, não falha", () => {
  fixture((root, helper) => {
    const before = statSync(helper).mode;
    assert.deepEqual(ensureSpawnHelperExecutable(root, "linux", "arm64"), []);
    assert.deepEqual(ensureSpawnHelperExecutable(root, "win32", "x64"), []);
    assert.deepEqual(ensureSpawnHelperExecutable(root, "darwin", "x64"), []);
    assert.equal(statSync(helper).mode, before);
  });
});

test("spawn-helper: localiza o node-pty instalado de verdade", () => {
  assert.doesNotThrow(() => ensureSpawnHelperExecutable(undefined, "darwin", "arquitetura-inexistente"));
});
