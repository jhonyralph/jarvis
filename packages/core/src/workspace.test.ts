import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitFileDiff, gitFileHistory, gitFileStatus, performWorkspaceFileOperation, WorkspacePathError, WorkspaceService, WorkspaceStore } from "./index.js";

function temp(prefix: string): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("workspace stores only explicit roots and rejects paths outside them", () => {
  const { dir, done } = temp("jarvis-workspace-");
  const outside = temp("jarvis-outside-");
  try {
    mkdirSync(join(dir, "project"));
    const store = new WorkspaceStore({ stateFile: join(dir, "state.json") });
    const root = store.addRoot(join(dir, "project"));
    assert.equal(root.path, join(dir, "project"));
    assert.equal(store.snapshot().activeRootId, root.id);
    assert.equal(store.resolvePath("notes.txt", root.path).path, join(dir, "project", "notes.txt"));
    assert.throws(() => store.resolvePath(outside.dir, undefined), (error) => error instanceof WorkspacePathError && error.code === "FORBIDDEN_ROOT");
    assert.throws(() => store.setQuickLink(outside.dir, "fora"), (error) => error instanceof WorkspacePathError && error.code === "FORBIDDEN_ROOT");
  } finally { done(); outside.done(); }
});

test("workspace operations copy, move, create and delete without overwriting", async () => {
  const { dir, done } = temp("jarvis-workspace-ops-");
  try {
    const project = join(dir, "project");
    mkdirSync(join(project, "dest"), { recursive: true });
    writeFileSync(join(project, "one.txt"), "one");
    writeFileSync(join(project, "dest", "existing.txt"), "existing");
    const store = new WorkspaceStore({ stateFile: join(dir, "state.json") });
    const root = store.addRoot(project);
    const copied = await performWorkspaceFileOperation(store, { op: "copy", source: "one.txt", destination: "dest/two.txt", cwd: project, rootId: root.id });
    assert.equal(copied.ok, true);
    assert.equal(readFileSync(join(project, "dest", "two.txt"), "utf8"), "one");
    const collision = await performWorkspaceFileOperation(store, { op: "copy", source: "one.txt", destination: "dest/existing.txt", cwd: project, rootId: root.id });
    assert.equal(collision.ok, false);
    const moved = await performWorkspaceFileOperation(store, { op: "move", source: "dest/two.txt", destination: "renamed.txt", cwd: project, rootId: root.id });
    assert.equal(moved.ok, true);
    const created = await performWorkspaceFileOperation(store, { op: "create", destination: "new.txt", cwd: project, rootId: root.id, content: "new" });
    assert.equal(created.ok, true);
    const deleted = await performWorkspaceFileOperation(store, { op: "delete", source: "renamed.txt", cwd: project, rootId: root.id });
    assert.equal(deleted.ok, true);
  } finally { done(); }
});

test("workspace service emits a sequenced event for an explicit change", () => {
  const { dir, done } = temp("jarvis-workspace-watch-");
  try {
    const project = join(dir, "project"); mkdirSync(project);
    const service = new WorkspaceService({ stateFile: join(dir, "state.json"), bootstrapRoot: project });
    const root = service.state().roots[0];
    const seen: number[] = [];
    service.start((event) => { seen.push(event.seq); });
    service.emit({ rootId: root.id, kind: "created", path: join(project, "x.txt") });
    service.emit({ rootId: root.id, kind: "changed", path: join(project, "x.txt") });
    assert.deepEqual(seen, [1, 2]);
    service.stop();
  } finally { done(); }
});

test("git file inspection reports status, touched history and a non-empty selected commit diff", async (t) => {
  const { dir, done } = temp("jarvis-git-file-");
  try {
    try {
      execFileSync("git", ["init", "-q", dir], { windowsHide: true });
      execFileSync("git", ["-C", dir, "config", "user.email", "jarvis@test.invalid"], { windowsHide: true });
      execFileSync("git", ["-C", dir, "config", "user.name", "Jarvis Test"], { windowsHide: true });
    } catch { t.skip("git não disponível nesta máquina"); return; }
    const file = join(dir, "file.txt");
    writeFileSync(file, "one\n");
    execFileSync("git", ["-C", dir, "add", "--", "file.txt"], { windowsHide: true });
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "first"], { windowsHide: true });
    const first = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
    writeFileSync(file, "one\ntwo\n");
    const status = await gitFileStatus(file, dir);
    assert.equal(status.ok, true, JSON.stringify(status)); assert.equal(status.state, "modified");
    const working = await gitFileDiff({ path: file, cwd: dir, comparison: "working-tree" });
    assert.equal(working.ok, true); assert.equal(working.changed, true); assert.match(working.diff || "", /\+two/);
    execFileSync("git", ["-C", dir, "add", "--", "file.txt"], { windowsHide: true });
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "second"], { windowsHide: true });
    const second = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
    const selected = await gitFileDiff({ path: file, cwd: dir, comparison: "commit", commit: second });
    assert.equal(selected.changed, true); assert.match(selected.diff || "", /\+two/);
    writeFileSync(join(dir, "other.txt"), "other\n");
    execFileSync("git", ["-C", dir, "add", "--", "other.txt"], { windowsHide: true });
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "unrelated"], { windowsHide: true });
    const unrelated = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
    const untouched = await gitFileDiff({ path: file, cwd: dir, comparison: "commit", commit: unrelated });
    assert.equal(untouched.changed, false, "um commit que não tocou no arquivo não deve aparecer como alteração");
    const history = await gitFileHistory(file, dir);
    assert.equal(history.ok, true); assert.deepEqual(history.commits.slice(0, 2).map((x) => x.hash), [second, first]);
    const initial = await gitFileDiff({ path: file, cwd: dir, comparison: "commit", commit: first });
    assert.equal(initial.changed, true, "o commit inicial toca o arquivo");
    const invalid = await gitFileDiff({ path: file, cwd: dir, comparison: "commit", commit: "--version" });
    assert.equal(invalid.ok, false);
  } finally { done(); }
});
