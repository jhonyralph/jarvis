import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectCatalog } from "./project-catalog.js";

test("resolve por cwd e não confunde projetos homônimos", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-projects-"));
  try {
    let now = 100;
    const catalog = new ProjectCatalog(join(dir, "projects.json"), () => now);
    catalog.observe({ runnerId: "pc", cwd: "C:/org-a/api", remoteUrl: "git@github.com:org-a/api.git", workspace: "Plataforma" });
    now += 1;
    catalog.observe({ runnerId: "pc", cwd: "C:/org-b/api", remoteUrl: "git@github.com:org-b/api.git" });
    assert.equal(catalog.resolve({ project: "api" }).state, "ambiguous");
    const resolved = catalog.resolve({ organization: "org-a", project: "api" });
    assert.equal(resolved.state, "resolved");
    assert.equal(resolved.project?.organizationId, "org:github.com/org-a");
    assert.equal(catalog.resolve({ organization: "org-a", workspace: "Plataforma", project: "api" }).state, "resolved");
    assert.equal(resolved.project?.workspaceId, "workspace:org:github.com/org-a:plataforma");
    assert.equal(catalog.resolve({ cwd: "C:/org-b/api", runnerId: "pc" }).project?.repository, "api");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("persiste binding provisório e pode atualizá-lo com remote", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-projects-"));
  try {
    const file = join(dir, "projects.json");
    const first = new ProjectCatalog(file, () => 1);
    first.observe({ runnerId: "pc", cwd: "C:/Work/local" });
    const second = new ProjectCatalog(file, () => 2);
    second.observe({ runnerId: "pc", cwd: "C:/Work/local", remoteUrl: "https://github.com/acme/local.git" });
    const found = second.resolve({ cwd: "C:/Work/local", runnerId: "pc" });
    assert.equal(found.state, "resolved");
    assert.equal(found.project?.source, "git_remote");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
