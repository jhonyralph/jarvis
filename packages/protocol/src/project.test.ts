import test from "node:test";
import assert from "node:assert/strict";
import { canonicalizeGitRemote, normalizeProjectPath, suggestedProjectAliases } from "./project.js";

test("canonicaliza remotes HTTPS e SSH sem persistir credencial", () => {
  const https = canonicalizeGitRemote("https://token:secret@github.com/acme/api.git");
  const ssh = canonicalizeGitRemote("git@github.com:acme/api.git");
  assert.deepEqual(https, ssh);
  assert.equal(https?.key, "github.com/acme/api");
  assert.equal((https as unknown as Record<string, unknown>).url, undefined);
});

test("normaliza caminho Windows e sugere alias escopado", () => {
  assert.equal(normalizeProjectPath("C:\\Work\\API\\"), "c:/work/api");
  assert.deepEqual(suggestedProjectAliases("Acme", "api"), ["Acme/api", "api"]);
});

