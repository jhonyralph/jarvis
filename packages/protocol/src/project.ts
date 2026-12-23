/** Canonical project identity shared by the Hub, runners and Live control plane. */

export type ProjectSource = "git_remote" | "workspace_config" | "user" | "path_provisional";
export type ProjectResolutionState = "resolved" | "ambiguous" | "provisional" | "not_found";

export interface CanonicalGitRemote {
  host: string;
  namespace: string;
  repository: string;
  key: string;
  organizationId: string;
  projectId: string;
}

export interface OrganizationRecord {
  id: string;
  name: string;
  host?: string;
  namespace?: string;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceGroupRecord {
  id: string;
  organizationId: string;
  name: string;
  root?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectBinding {
  id: string;
  projectId: string;
  organizationId: string;
  workspaceId?: string;
  runnerId: string;
  cwd: string;
  cwdKey: string;
  remoteKey?: string;
  source: ProjectSource;
  confirmed: boolean;
  lastSeenAt: number;
}

export interface ProjectAlias {
  value: string;
  normalized: string;
  scope: "global" | "organization";
  suggested: boolean;
  confirmed: boolean;
}

export interface ProjectRecord {
  id: string;
  organizationId: string;
  workspaceId?: string;
  name: string;
  repository: string;
  remoteKey?: string;
  aliases: ProjectAlias[];
  bindings: ProjectBinding[];
  source: ProjectSource;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectResolutionRequest {
  organization?: string;
  workspace?: string;
  project?: string;
  alias?: string;
  runnerId?: string;
  cwd?: string;
}

export interface ProjectResolution {
  state: ProjectResolutionState;
  request: ProjectResolutionRequest;
  project?: ProjectRecord;
  candidates: ProjectRecord[];
  reason?: string;
}

function cleanRemotePath(value: string): string {
  return value.trim().replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "").replace(/\/+/g, "/");
}

/**
 * Converts common HTTPS, SSH and scp-style Git remotes into a credential-free identity.
 * A remote containing a token is never returned as a persisted URL; only host/namespace/repo
 * components are retained.
 */
export function canonicalizeGitRemote(value: unknown): CanonicalGitRemote | undefined {
  if (typeof value !== "string") return undefined;
  const raw = value.trim();
  if (!raw || raw.length > 2_000) return undefined;
  let host = "";
  let remotePath = "";
  const scp = !/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(raw)
    ? raw.match(/^(?:[^@\s]+@)?([^:\s/]+):(.+)$/)
    : null;
  if (scp) {
    host = scp[1]!.toLowerCase();
    remotePath = scp[2]!;
  } else {
    try {
      const url = new URL(raw);
      host = url.hostname.toLowerCase();
      remotePath = url.pathname;
    } catch {
      return undefined;
    }
  }
  const parts = cleanRemotePath(remotePath).split("/").filter(Boolean);
  if (!host || parts.length < 2) return undefined;
  const repository = parts.at(-1)!;
  const namespace = parts.slice(0, -1).join("/");
  const key = `${host}/${namespace}/${repository}`.toLowerCase();
  const organizationId = `org:${host}/${namespace}`.toLowerCase();
  return { host, namespace, repository, key, organizationId, projectId: `project:${key}` };
}

export function normalizeProjectName(value: unknown): string {
  return typeof value === "string" ? value.trim().toLocaleLowerCase().replace(/\s+/g, " ") : "";
}

/** Windows paths are case-insensitive; using one key also avoids duplicate bindings after a move. */
export function normalizeProjectPath(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/[\\/]+/g, "/").replace(/\/$/, "").toLocaleLowerCase();
}

export function suggestedProjectAliases(organization: string, project: string): string[] {
  const org = organization.trim();
  const name = project.trim();
  if (!name) return [];
  return [...new Set([`${org}/${name}`, name].filter(Boolean))];
}
