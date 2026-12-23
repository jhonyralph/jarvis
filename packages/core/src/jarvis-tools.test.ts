import test from "node:test";
import assert from "node:assert/strict";
import { JarvisToolRegistry } from "./jarvis-tools.js";

test("registry expõe somente tools habilitadas e bloqueia argumentos grandes", () => {
  const registry = new JarvisToolRegistry();
  assert.ok(registry.get("jarvis_project_status"));
  assert.equal(registry.list().some((tool) => tool.id === "jarvis_capabilities"), true);
  assert.equal(registry.validate("jarvis_project_status", {}).ok, true);
  const result = registry.validate("jarvis_news_digest", { topic: "x".repeat(9_000) });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "invalid_arguments");
});

test("tools de escrita exigem owner-only e confirmação sempre", () => {
  const registry = new JarvisToolRegistry();
  const prepare = registry.get("jarvis_prepare_new_work");
  assert.equal(prepare?.ownerOnly, true);
  assert.equal(prepare?.confirmation, "always");
});

test("registry valida required, tipos e propriedades desconhecidas", () => {
  const registry = new JarvisToolRegistry();
  const missing = registry.validate("jarvis_prepare_new_work", {});
  assert.equal(missing.ok, false);
  const wrongType = registry.validate("jarvis_news_digest", { limit: "5" });
  assert.equal(wrongType.ok, false);
  const extra = registry.validate("jarvis_project_status", { unexpected: true });
  assert.equal(extra.ok, false);
});

test("tools de ação expõem despacho direto e pesquisa isolada com enumeração validada", () => {
  const registry = new JarvisToolRegistry();
  const research = registry.get("jarvis_research");
  assert.equal(research?.risk, "external");
  assert.equal(research?.ownerOnly, true);
  assert.equal(registry.validate("jarvis_research", { topic: "filmes", dispatchMode: "direct" }).ok, true);
  const invalidMode = registry.validate("jarvis_prepare_new_work", { request: "teste", dispatchMode: "now" });
  assert.equal(invalidMode.ok, false);
});

test("leitura livre: buscar/ler sessão e ler arquivo são só leitura, sem confirmação e validam limites", () => {
  const registry = new JarvisToolRegistry();
  for (const id of ["jarvis_session_search", "jarvis_session_read", "jarvis_file_read"]) {
    const tool = registry.get(id);
    assert.equal(tool?.risk, "read", id);
    assert.equal(tool?.confirmation, "never", id);
    assert.equal(tool?.ownerOnly, true, id);
  }
  assert.equal(registry.validate("jarvis_session_search", { project: "orbita-ia-framework", position: 2 }).ok, true);
  assert.equal(registry.validate("jarvis_session_search", { position: 0 }).ok, false);
  assert.equal(registry.validate("jarvis_session_read", {}).ok, false);
  assert.equal(registry.validate("jarvis_session_read", { sessionId: "claude:abc", maxChars: 50_000 }).ok, false);
  assert.equal(registry.validate("jarvis_file_read", { path: "docs/prompt.md" }).ok, true);
  assert.equal(registry.validate("jarvis_file_read", { path: "a", command: "rm" }).ok, false);
});
