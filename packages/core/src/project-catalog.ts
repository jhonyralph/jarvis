import { homedir } from "node:os";
import { join } from "node:path";
import {
  canonicalizeGitRemote,
  normalizeProjectName,
  normalizeProjectPath,
  suggestedProjectAliases,
  type CanonicalGitRemote,
  type OrganizationRecord,
  type ProjectAlias,
  type ProjectBinding,
  type ProjectRecord,
  type ProjectResolution,
  type ProjectResolutionRequest,
  type ProjectSource,
  type WorkspaceGroupRecord,
} from "@jarvis/protocol";
import { readJson, writeJsonAtomic } from "./persist.js";

interface CatalogState {
  version: 1;
  organizations: OrganizationRecord[];
  workspaces: WorkspaceGroupRecord[];
  projects: ProjectRecord[];
}

export interface ObserveProjectInput {
  runnerId: string;
  cwd: string;
  remoteUrl?: string;
  organization?: string;
  project?: string;
  workspace?: string;
  confirmed?: boolean;
  now?: number;
}

function emptyState(): CatalogState {
  return { version: 1, organizations: [], workspaces: [], projects: [] };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function safeName(value: string, fallback: string): string {
  const normalized = value.trim().replace(/\s+/g, " ").slice(0, 160);
  return normalized || fallback;
}

function organizationName(remote: CanonicalGitRemote, explicit?: string): string {
  return safeName(explicit || remote.namespace, remote.host);
}

function projectName(remote: CanonicalGitRemote | undefined, explicit: string | undefined, cwd: string): string {
  if (explicit?.trim()) return safeName(explicit, "Projeto");
  if (remote) return remote.repository;
  const parts = cwd.replace(/[\\/]+$/g, "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || "Projeto local";
}

function projectKeyForPath(runnerId: string, cwd: string): string {
  return `path:${runnerId}:${normalizeProjectPath(cwd)}`;
}

function bindingId(runnerId: string, cwd: string): string {
  return `binding:${projectKeyForPath(runnerId, cwd)}`;
}

function workspaceIdFor(organizationId: string, workspace: string): string {
  return `workspace:${organizationId}:${normalizeProjectName(workspace)}`;
}

function alias(value: string, scope: ProjectAlias["scope"], suggested: boolean, confirmed: boolean): ProjectAlias {
  return { value, normalized: normalizeProjectName(value), scope, suggested, confirmed };
}

function orgMatches(organization: OrganizationRecord | undefined, query: string): boolean {
  if (!organization) return false;
  const q = normalizeProjectName(query);
  return q === normalizeProjectName(organization.id) || q === normalizeProjectName(organization.name)
    || q === normalizeProjectName(organization.namespace) || q === normalizeProjectName(organization.host);
}

function workspaceMatches(workspace: WorkspaceGroupRecord | undefined, query: string): boolean {
  if (!workspace) return false;
  const q = normalizeProjectName(query);
  return q === normalizeProjectName(workspace.id) || q === normalizeProjectName(workspace.name);
}

/**
 * Small, durable catalog. It never scans the disk: callers explicitly observe a cwd/remote when a
 * session or runner makes that information available. This keeps project identity tenant-safe and
 * prevents a voice query from discovering arbitrary folders.
 */
export class ProjectCatalog {
  readonly file: string;
  private readonly now: () => number;
  private state: CatalogState;

  constructor(file = join(process.env.JARVIS_HOME || homedir(), ".jarvis", "hub", "projects.json"), now: () => number = Date.now) {
    this.file = file;
    this.now = now;
    const loaded = readJson<Partial<CatalogState>>(file, emptyState());
    this.state = {
      version: 1,
      organizations: Array.isArray(loaded.organizations) ? loaded.organizations.filter(Boolean) as OrganizationRecord[] : [],
      workspaces: Array.isArray(loaded.workspaces) ? loaded.workspaces.filter(Boolean) as WorkspaceGroupRecord[] : [],
      projects: Array.isArray(loaded.projects) ? loaded.projects.filter(Boolean) as ProjectRecord[] : [],
    };
  }

  list(): ProjectRecord[] { return clone(this.state.projects); }

  organizations(): OrganizationRecord[] { return clone(this.state.organizations); }

  workspaces(): WorkspaceGroupRecord[] { return clone(this.state.workspaces); }

  get(projectId: string): ProjectRecord | undefined {
    const project = this.state.projects.find((item) => item.id === projectId);
    return project ? clone(project) : undefined;
  }

  observe(input: ObserveProjectInput): ProjectRecord {
    const now = input.now ?? this.now();
    const cwd = input.cwd.trim();
    const cwdKey = normalizeProjectPath(cwd);
    if (!input.runnerId.trim() || !cwdKey) throw new Error("runnerId e cwd são obrigatórios para observar um projeto");
    const remote = canonicalizeGitRemote(input.remoteUrl);
    const projectId = remote?.projectId || `project:${projectKeyForPath(input.runnerId, cwd)}`;
    const orgId = remote?.organizationId || `org:local:${input.runnerId}`;
    const orgName = remote ? organizationName(remote, input.organization) : safeName(input.organization || "Local", "Local");
    let organization = this.state.organizations.find((item) => item.id === orgId);
    if (!organization) {
      organization = { id: orgId, name: orgName, ...(remote ? { host: remote.host, namespace: remote.namespace } : {}), createdAt: now, updatedAt: now };
      this.state.organizations.push(organization);
    } else {
      organization.updatedAt = now;
      if (input.organization?.trim()) organization.name = orgName;
    }
    const workspaceName = input.workspace?.trim() || "";
    const workspaceId = workspaceName ? workspaceIdFor(orgId, workspaceName) : undefined;
    if (workspaceId) {
      const workspace = this.state.workspaces.find((item) => item.id === workspaceId);
      if (!workspace) this.state.workspaces.push({ id: workspaceId, organizationId: orgId, name: safeName(workspaceName, "Workspace"), createdAt: now, updatedAt: now });
      else { workspace.updatedAt = now; workspace.name = safeName(workspaceName, workspace.name); }
    }
    const name = projectName(remote, input.project, cwd);
    let project = this.state.projects.find((item) => item.id === projectId);
    if (!project) {
      const aliases = suggestedProjectAliases(organization.name, name).map((value, index) => alias(value, index === 0 ? "global" : "organization", true, false));
      project = { id: projectId, organizationId: orgId, ...(workspaceId ? { workspaceId } : {}), name, repository: remote?.repository || name, ...(remote ? { remoteKey: remote.key } : {}), aliases, bindings: [], source: remote ? "git_remote" : "path_provisional", createdAt: now, updatedAt: now };
      this.state.projects.push(project);
    } else {
      project.updatedAt = now;
      if (remote) { project.remoteKey = remote.key; project.source = "git_remote"; project.repository = remote.repository; }
      if (input.project?.trim()) project.name = name;
      if (workspaceId) project.workspaceId = workspaceId;
    }
    const id = bindingId(input.runnerId, cwd);
    const existing = project.bindings.find((binding) => binding.id === id);
    const next: ProjectBinding = { id, projectId, organizationId: orgId, ...(workspaceId ? { workspaceId } : {}), runnerId: input.runnerId, cwd, cwdKey, ...(remote ? { remoteKey: remote.key } : {}), source: remote ? "git_remote" : "path_provisional", confirmed: input.confirmed === true, lastSeenAt: now };
    if (existing) Object.assign(existing, next);
    else project.bindings.push(next);
    // A moved/identified path can upgrade a provisional record. Remove only the same binding from
    // the previous path project; never delete the project record or its aliases/history.
    for (const other of this.state.projects) {
      if (other.id === projectId) continue;
      const at = other.bindings.findIndex((binding) => binding.id === id);
      if (at >= 0) other.bindings.splice(at, 1);
    }
    this.flush();
    return clone(project);
  }

  resolve(request: ProjectResolutionRequest): ProjectResolution {
    const wantedCwd = normalizeProjectPath(request.cwd);
    const wantedWorkspace = normalizeProjectName(request.workspace);
    const wantedProject = normalizeProjectName(request.project || request.alias);
    const wantedAlias = normalizeProjectName(request.alias);
    let candidates = this.state.projects.filter((project) => {
      if (request.runnerId && !project.bindings.some((binding) => binding.runnerId === request.runnerId)) return false;
      if (wantedCwd && !project.bindings.some((binding) => binding.cwdKey === wantedCwd && (!request.runnerId || binding.runnerId === request.runnerId))) return false;
      if (wantedProject) {
        const matchesName = normalizeProjectName(project.name) === wantedProject || normalizeProjectName(project.repository) === wantedProject || project.id.toLocaleLowerCase() === wantedProject;
        const matchesAlias = project.aliases.some((item) => item.normalized === wantedProject || item.normalized === wantedAlias);
        if (!matchesName && !matchesAlias) return false;
      }
      if (request.organization) {
        const org = this.state.organizations.find((item) => item.id === project.organizationId);
        if (!orgMatches(org, request.organization)) return false;
      }
      if (wantedWorkspace) {
        const workspace = this.state.workspaces.find((item) => item.id === project.workspaceId);
        if (!workspaceMatches(workspace, wantedWorkspace)) return false;
      }
      return true;
    });
    candidates = candidates.sort((a, b) => b.updatedAt - a.updatedAt);
    const base = { state: "not_found" as const, request: { ...request }, candidates: clone(candidates) };
    if (candidates.length === 1) return { ...base, state: "resolved", project: clone(candidates[0]) };
    if (candidates.length > 1) return { ...base, state: "ambiguous", reason: request.organization ? "mais de um projeto corresponde à organização e ao nome informados" : "há mais de um projeto possível; informe a organização" };
    if (wantedCwd || wantedProject) return { ...base, state: "not_found", reason: "nenhum projeto cadastrado corresponde ao destino" };
    return { ...base, state: "not_found", reason: "organização, projeto ou pasta não informados" };
  }

  confirmAlias(projectId: string, value: string): ProjectRecord | undefined {
    const project = this.state.projects.find((item) => item.id === projectId);
    const normalized = normalizeProjectName(value);
    if (!project || !normalized) return undefined;
    const collision = this.state.projects.some((item) => item.id !== projectId && item.aliases.some((itemAlias) => itemAlias.normalized === normalized && itemAlias.scope === "global"));
    if (collision) throw new Error("alias já está em uso por outro projeto");
    const current = project.aliases.find((item) => item.normalized === normalized);
    if (current) { current.confirmed = true; current.suggested = false; }
    else project.aliases.push(alias(value.trim(), "global", false, true));
    project.updatedAt = this.now();
    this.flush();
    return clone(project);
  }

  private flush(): void {
    writeJsonAtomic(this.file, this.state, { pretty: true });
  }
}
