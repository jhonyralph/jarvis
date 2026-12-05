/**
 * Shared workspace authority for the Explorer surface.
 *
 * A workspace is deliberately smaller than "the machine filesystem": only roots explicitly added
 * by the owner are visible to this service. The same class is used by the Hub's local runner and by
 * remote Runners so path containment and persistence do not drift between platforms.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { readJson, writeJsonAtomic } from "./persist.js";
import { listDirectoryAsync, type DirListing } from "./dir-listing.js";
import { readProjectFile, writeProjectFile, type FileContent, type FileWriteOptions, type FileWriteResult } from "./files.js";
import { searchProjectFiles, type FileSearchOptions, type FileSearchResult } from "./file-search.js";
import { performWorkspaceFileOperation, type WorkspaceFileOperation, type WorkspaceFileOperationResult } from "./workspace-file-operations.js";
import { gitFileDiff, gitFileHistory, gitFileStatus, type GitFileDiffRequest, type GitFileDiffResult, type GitFileHistoryResult, type GitFileStatusResult } from "./git-files.js";

export const WORKSPACE_SCHEMA_VERSION = 1;

export interface WorkspaceRoot {
  id: string;
  path: string;
  label: string;
  addedAt: number;
  lastUsedAt: number;
}

export interface WorkspaceQuickLink {
  id: string;
  label: string;
  path: string;
  useCount: number;
  lastUsedAt: number;
}

export interface WorkspaceState {
  schemaVersion: number;
  roots: WorkspaceRoot[];
  activeRootId?: string;
  quickLinks: WorkspaceQuickLink[];
}

export type WorkspaceEventKind = "created" | "changed" | "deleted" | "renamed" | "resync";

export interface WorkspaceEvent {
  rootId: string;
  kind: WorkspaceEventKind;
  path?: string;
  oldPath?: string;
  seq: number;
  at: number;
  reason?: string;
}

export interface WorkspaceServiceOptions {
  stateFile?: string;
  bootstrapRoot?: string;
  now?: () => number;
}

export interface WorkspacePath {
  root: WorkspaceRoot;
  path: string;
}

export class WorkspacePathError extends Error {
  readonly code: "INVALID_PATH" | "FORBIDDEN_ROOT" | "NOT_FOUND" | "NOT_DIRECTORY";
  constructor(code: WorkspacePathError["code"], message: string) {
    super(message);
    this.name = "WorkspacePathError";
    this.code = code;
  }
}

function platformPath(p: string): string { return process.platform === "win32" ? p.toLowerCase() : p; }

function within(root: string, candidate: string): boolean {
  const r = platformPath(resolve(root));
  const c = platformPath(resolve(candidate));
  if (r === c) return true;
  const rel = relative(r, c);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function canonicalExisting(path: string): string {
  try { return realpathSync(path); }
  catch (error: any) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") throw new WorkspacePathError("NOT_FOUND", `caminho não encontrado: ${path}`);
    throw new WorkspacePathError("INVALID_PATH", `não foi possível resolver o caminho: ${path}`);
  }
}

/** Resolve a path whose final component may not exist while still canonicalizing its parent. */
function canonicalForCreate(path: string): string {
  const abs = resolve(path);
  const missing: string[] = [];
  let current = abs;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) throw new WorkspacePathError("NOT_FOUND", `pasta pai não encontrada: ${path}`);
    missing.unshift(basename(current));
    current = parent;
  }
  const base = canonicalExisting(current);
  return missing.reduce((out, part) => join(out, part), base);
}

function rootId(path: string): string {
  return `root-${createHash("sha256").update(platformPath(path)).digest("hex").slice(0, 16)}`;
}

function safeLabel(path: string, label?: string): string {
  const candidate = typeof label === "string" ? label.trim() : "";
  return (candidate || basename(path) || path).slice(0, 100);
}

function cleanRoot(value: unknown): WorkspaceRoot | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.path !== "string" || typeof v.label !== "string") return null;
  if (!isAbsolute(v.path)) return null;
  return {
    id: v.id,
    path: resolve(v.path),
    label: v.label.slice(0, 100),
    addedAt: Number.isFinite(v.addedAt) ? Number(v.addedAt) : Date.now(),
    lastUsedAt: Number.isFinite(v.lastUsedAt) ? Number(v.lastUsedAt) : Date.now(),
  };
}

function cleanQuickLink(value: unknown): WorkspaceQuickLink | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.label !== "string" || typeof v.path !== "string" || !isAbsolute(v.path)) return null;
  return { id: v.id, label: v.label.slice(0, 100), path: resolve(v.path), useCount: Number(v.useCount) || 0, lastUsedAt: Number(v.lastUsedAt) || 0 };
}

function loadState(file: string): WorkspaceState {
  const raw = readJson<unknown>(file, undefined);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { schemaVersion: WORKSPACE_SCHEMA_VERSION, roots: [], quickLinks: [] };
  const v = raw as Record<string, unknown>;
  const roots = Array.isArray(v.roots) ? v.roots.map(cleanRoot).filter((x): x is WorkspaceRoot => !!x) : [];
  const quickLinks = Array.isArray(v.quickLinks) ? v.quickLinks.map(cleanQuickLink).filter((x): x is WorkspaceQuickLink => !!x) : [];
  const activeRootId = typeof v.activeRootId === "string" && roots.some((r) => r.id === v.activeRootId) ? v.activeRootId : roots[0]?.id;
  return { schemaVersion: WORKSPACE_SCHEMA_VERSION, roots, ...(activeRootId ? { activeRootId } : {}), quickLinks };
}

export function defaultWorkspaceStateFile(dir = join(process.env.JARVIS_HOME || homedir(), ".jarvis")): string {
  return join(dir, "workspace.json");
}

export class WorkspaceStore {
  readonly file: string;
  private stateValue: WorkspaceState;
  private readonly now: () => number;

  constructor(options: WorkspaceServiceOptions = {}) {
    this.file = options.stateFile || defaultWorkspaceStateFile();
    this.now = options.now || (() => Date.now());
    this.stateValue = loadState(this.file);
    if (!this.stateValue.roots.length && options.bootstrapRoot) {
      try { this.addRoot(options.bootstrapRoot, "Projeto atual"); } catch { /* a missing cwd is handled by the caller */ }
    }
  }

  snapshot(): WorkspaceState {
    return JSON.parse(JSON.stringify(this.stateValue)) as WorkspaceState;
  }

  roots(): WorkspaceRoot[] { return this.stateValue.roots.map((r) => ({ ...r })); }

  getRoot(id: string): WorkspaceRoot | undefined { return this.stateValue.roots.find((r) => r.id === id); }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file, this.stateValue, { pretty: true });
  }

  addRoot(input: string, label?: string): WorkspaceRoot {
    if (typeof input !== "string" || !input.trim()) throw new WorkspacePathError("INVALID_PATH", "raiz vazia");
    const path = canonicalExisting(input.trim());
    let st: ReturnType<typeof statSync>;
    try { st = statSync(path); } catch { throw new WorkspacePathError("NOT_FOUND", `raiz não encontrada: ${path}`); }
    if (!st.isDirectory()) throw new WorkspacePathError("NOT_DIRECTORY", `a raiz não é uma pasta: ${path}`);
    const id = rootId(path);
    const existing = this.getRoot(id);
    if (existing) {
      existing.lastUsedAt = this.now();
      if (label?.trim()) existing.label = safeLabel(path, label);
      this.stateValue.activeRootId = id;
      this.save();
      return { ...existing };
    }
    const root: WorkspaceRoot = { id, path, label: safeLabel(path, label), addedAt: this.now(), lastUsedAt: this.now() };
    this.stateValue.roots.push(root);
    this.stateValue.activeRootId = id;
    this.save();
    return { ...root };
  }

  removeRoot(id: string): WorkspaceState {
    const removed = this.getRoot(id);
    const before = this.stateValue.roots.length;
    this.stateValue.roots = this.stateValue.roots.filter((r) => r.id !== id);
    if (this.stateValue.roots.length === before) throw new WorkspacePathError("NOT_FOUND", "raiz não encontrada");
    if (removed) this.stateValue.quickLinks = this.stateValue.quickLinks.filter((link) => !within(removed.path, link.path));
    if (this.stateValue.activeRootId === id) this.stateValue.activeRootId = this.stateValue.roots[0]?.id;
    this.save();
    return this.snapshot();
  }

  activate(id: string): WorkspaceRoot {
    const root = this.getRoot(id);
    if (!root) throw new WorkspacePathError("NOT_FOUND", "raiz não encontrada");
    root.lastUsedAt = this.now();
    this.stateValue.activeRootId = id;
    this.save();
    return { ...root };
  }

  setQuickLink(pathInput: string, label?: string, remove = false): WorkspaceQuickLink[] {
    const path = canonicalExisting(pathInput);
    if (!this.stateValue.roots.some((r) => within(r.path, path))) throw new WorkspacePathError("FORBIDDEN_ROOT", "o link rápido precisa estar numa raiz adicionada");
    const id = `link-${createHash("sha256").update(platformPath(path)).digest("hex").slice(0, 16)}`;
    if (remove) this.stateValue.quickLinks = this.stateValue.quickLinks.filter((x) => x.id !== id);
    else {
      const existing = this.stateValue.quickLinks.find((x) => x.id === id);
      if (existing) { existing.useCount++; existing.lastUsedAt = this.now(); if (label?.trim()) existing.label = safeLabel(path, label); }
      else this.stateValue.quickLinks.push({ id, path, label: safeLabel(path, label), useCount: 1, lastUsedAt: this.now() });
    }
    this.stateValue.quickLinks.sort((a, b) => b.useCount - a.useCount || b.lastUsedAt - a.lastUsedAt || a.label.localeCompare(b.label));
    this.save();
    return this.stateValue.quickLinks.map((x) => ({ ...x }));
  }

  /** Resolve a path and prove both the existing target and the missing-parent case stay in a root. */
  resolvePath(input: string, cwd?: string, rootIdHint?: string, allowMissing = true): WorkspacePath {
    const raw = typeof input === "string" ? input.trim() : "";
    if (!raw) throw new WorkspacePathError("INVALID_PATH", "caminho vazio");
    if (!isAbsolute(raw) && !cwd) throw new WorkspacePathError("INVALID_PATH", "caminho relativo sem pasta de trabalho");
    const candidate = resolve(isAbsolute(raw) ? raw : join(cwd!, raw));
    const root = rootIdHint ? this.getRoot(rootIdHint) : this.stateValue.roots.find((r) => within(r.path, candidate));
    if (!root || !within(root.path, candidate)) throw new WorkspacePathError("FORBIDDEN_ROOT", "o caminho está fora das raízes adicionadas");
    const canonical = existsSync(candidate) ? canonicalExisting(candidate) : (allowMissing ? canonicalForCreate(candidate) : (() => { throw new WorkspacePathError("NOT_FOUND", `caminho não encontrado: ${candidate}`); })());
    if (!within(root.path, canonical)) throw new WorkspacePathError("FORBIDDEN_ROOT", "o caminho real escapa da raiz adicionada");
    root.lastUsedAt = this.now();
    return { root: { ...root }, path: canonical };
  }

  rootForPath(input: string, cwd?: string): WorkspacePath { return this.resolvePath(input, cwd, undefined, false); }
}

export class WorkspaceService {
  readonly store: WorkspaceStore;
  private readonly now: () => number;
  private readonly watchers = new Map<string, FSWatcher[]>();
  private eventSeq = 0;
  private onEvent?: (event: WorkspaceEvent) => void;

  constructor(options: WorkspaceServiceOptions = {}) {
    this.now = options.now || (() => Date.now());
    this.store = new WorkspaceStore(options);
  }

  start(onEvent?: (event: WorkspaceEvent) => void): void {
    this.onEvent = onEvent;
    this.syncWatchers();
  }

  stop(): void { for (const watchers of this.watchers.values()) for (const watcher of watchers) watcher.close(); this.watchers.clear(); }

  state(): WorkspaceState { return this.store.snapshot(); }

  addRoot(path: string, label?: string): WorkspaceState { const root = this.store.addRoot(path, label); this.syncWatchers(); return { ...this.store.snapshot(), activeRootId: root.id }; }

  removeRoot(rootId: string): WorkspaceState { const state = this.store.removeRoot(rootId); this.syncWatchers(); return state; }

  activate(rootId: string): WorkspaceState { this.store.activate(rootId); return this.store.snapshot(); }

  setQuickLink(path: string, label?: string, remove = false): WorkspaceState { this.store.setQuickLink(path, label, remove); return this.store.snapshot(); }

  async list(rootId: string, path?: string): Promise<DirListing & { rootId: string }> {
    const root = this.store.getRoot(rootId);
    if (!root) throw new WorkspacePathError("NOT_FOUND", "raiz não encontrada");
    const resolved = this.store.resolvePath(path || root.path, root.path, rootId, false);
    // Workspace roots already provide the drive boundary; avoid probing all Windows drives while
    // expanding a project, especially when a disconnected mapped drive is present.
    const listing = await listDirectoryAsync(resolved.path, { files: true, drives: () => [] });
    return { ...listing, rootId };
  }

  read(path: string, cwd?: string, rootId?: string): FileContent {
    const resolved = this.store.resolvePath(path, cwd, rootId, false);
    return readProjectFile(resolved.path);
  }

  async write(path: string, cwd: string | undefined, content: string, options: FileWriteOptions, rootId?: string): Promise<FileWriteResult> {
    const resolved = this.store.resolvePath(path, cwd, rootId, true);
    return writeProjectFile(resolved.path, undefined, content, options);
  }

  async search(cwd: string, query: string, options: FileSearchOptions, rootId?: string): Promise<FileSearchResult> {
    const resolved = this.store.resolvePath(cwd, undefined, rootId, false);
    return searchProjectFiles(resolved.path, query, options);
  }

  async operate(operation: WorkspaceFileOperation): Promise<WorkspaceFileOperationResult> {
    return performWorkspaceFileOperation(this.store, operation);
  }

  async gitStatus(path: string, cwd?: string, rootId?: string): Promise<GitFileStatusResult> {
    const resolved = this.store.resolvePath(path, cwd, rootId, false);
    return gitFileStatus(resolved.path, resolved.root.path);
  }

  async gitDiff(request: Omit<GitFileDiffRequest, "cwd"> & { path: string; cwd?: string; rootId?: string }): Promise<GitFileDiffResult> {
    const resolved = this.store.resolvePath(request.path, request.cwd, request.rootId, false);
    return gitFileDiff({ ...request, path: resolved.path, cwd: resolved.root.path });
  }

  async gitHistory(path: string, cwd?: string, rootId?: string): Promise<GitFileHistoryResult> {
    const resolved = this.store.resolvePath(path, cwd, rootId, false);
    return gitFileHistory(resolved.path, resolved.root.path);
  }

  emit(event: Omit<WorkspaceEvent, "seq" | "at">): WorkspaceEvent {
    const full: WorkspaceEvent = { ...event, seq: ++this.eventSeq, at: this.now() };
    this.onEvent?.(full);
    return full;
  }

  private syncWatchers(): void {
    const wanted = new Map(this.store.roots().map((root) => [root.id, root]));
    for (const [id, watchers] of this.watchers) if (!wanted.has(id)) { for (const watcher of watchers) watcher.close(); this.watchers.delete(id); }
    for (const root of wanted.values()) if (!this.watchers.has(root.id)) this.attachWatcher(root);
  }

  private attachWatcher(root: WorkspaceRoot): void {
    try {
      const watcher = watch(root.path, { recursive: true, persistent: false }, (eventType, filename) => {
        const name = filename ? String(filename) : "";
        const path = name ? resolve(root.path, name) : root.path;
        const exists = existsSync(path);
        this.emit({ rootId: root.id, kind: exists ? (eventType === "rename" ? "created" : "changed") : "deleted", path });
      });
      watcher.on("error", (error) => this.emit({ rootId: root.id, kind: "resync", reason: String((error as Error)?.message || error) }));
      this.watchers.set(root.id, [watcher]);
    } catch (error: any) {
      // Linux Node versions do not support recursive fs.watch. Attach one watcher per directory and
      // add a watcher when a new directory appears. This keeps nested creates/edits visible instead
      // of only reporting changes directly below the root.
      const watchers: FSWatcher[] = [], watchedDirs = new Set<string>();
      const attachDirectory = (directory: string): void => {
        const dir = resolve(directory);
        if (watchedDirs.has(dir)) return;
        watchedDirs.add(dir);
        try {
          for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory() && !entry.isSymbolicLink()) attachDirectory(join(dir, entry.name));
          }
          const watcher = watch(dir, { persistent: false }, (eventType, filename) => {
            const name = filename ? String(filename) : "";
            const path = name ? resolve(dir, name) : dir;
            if (!within(root.path, path)) return;
            if (eventType === "rename" && existsSync(path)) {
              try { if (statSync(path).isDirectory()) attachDirectory(path); } catch { /* vanished between event and stat */ }
            }
            this.emit({ rootId: root.id, kind: existsSync(path) ? (eventType === "rename" ? "created" : "changed") : "deleted", path });
          });
          watcher.on("error", (nestedError) => this.emit({ rootId: root.id, kind: "resync", reason: String((nestedError as Error)?.message || nestedError) }));
          watchers.push(watcher);
        } catch (nestedError: any) {
          this.emit({ rootId: root.id, kind: "resync", reason: String(nestedError?.message || error?.message || error) });
        }
      };
      attachDirectory(root.path);
      if (watchers.length) this.watchers.set(root.id, watchers);
      else this.emit({ rootId: root.id, kind: "resync", reason: String(error?.message || error) });
    }
  }
}

export function workspacePathKey(rootId: string, path: string): string { return `${rootId}\0${normalize(path)}`; }
