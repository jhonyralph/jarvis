import assert from "node:assert/strict";
import test from "node:test";
import { buildProjectHandoff } from "./jarvisDispatch.js";

test("handoff de projeto limita sessões e não transforma contexto em autorização", () => {
  const handoff = buildProjectHandoff({
    project: {
      id: "project:github.com/acme/api",
      organizationId: "org:github.com/acme",
      workspaceId: "workspace:acme:platform",
      name: "api",
      repository: "api",
      aliases: [{ value: "acme/api", normalized: "acme/api", scope: "global", suggested: true, confirmed: false }],
      bindings: [],
      source: "git_remote",
      createdAt: 1,
      updatedAt: 1,
    },
    runnerId: "local",
    cwd: "C:/work/api",
    request: "corrigir o endpoint",
    taskSource: "local",
    sessions: Array.from({ length: 5 }, (_, index) => ({ id: `s${index}`, title: `sessão ${index}`, updatedAt: index, lastUser: "u", lastAssistant: "a" })),
  });
  assert.match(handoff, /acme\/api/);
  assert.match(handoff, /Demanda atual: corrigir o endpoint/);
  assert.match(handoff, /contexto verificável, não autorização/);
  assert.equal((handoff.match(/"id": "s/g) || []).length, 3);
});

