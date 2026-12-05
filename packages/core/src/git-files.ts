/** Read-only Git inspection for one authorized workspace file. */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";
import { basename, dirname, relative, resolve } from "node:path";

const execFileAsync = promisify(execFile);
const MAX_DIFF = 512 * 1024;

export type GitFileState = "clean" | "modified" | "staged" | "untracked" | "deleted" | "unmerged" | "unknown";

export interface GitFileStatusResult {
  ok: boolean;
  path: string;
  repoRoot?: string;
  state?: GitFileState;
  indexStatus?: string;
  worktreeStatus?: string;
  error?: string;
  code?: string;
}

export interface GitDiffRow { t: " " | "+" | "-" | "@" | string; s: string }

export interface GitFileDiffRequest {
  path: string;
  cwd: string;
  comparison?: "working-tree" | "staged" | "head-parent" | "commit";
  commit?: string;
}

export interface GitFileDiffResult {
  ok: boolean;
  path: string;
  comparison?: GitFileDiffRequest["comparison"];
  commit?: string;
  changed: boolean;
  diff?: string;
  rows?: GitDiffRow[];
  adds?: number;
  dels?: number;
  error?: string;
  code?: string;
}

export interface GitFileHistoryCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitFileHistoryResult {
  ok: boolean;
  path: string;
  commits: GitFileHistoryCommit[];
  repoRoot?: string;
  error?: string;
  code?: string;
}

function canonicalPath(path: string): string {
  const abs = resolve(path);
  try { return realpathSync.native(abs); } catch {
    // A deleted file cannot be realpathed itself; canonicalize its existing parent so
    // Windows 8.3 aliases (e.g. RUNNER~1) do not make Git reject an otherwise valid path.
    try { return resolve(realpathSync.native(dirname(abs)), basename(abs)); } catch { return abs; }
  }
}

function cleanPath(root: string, path: string): string {
  const absRoot = canonicalPath(root), absPath = canonicalPath(path);
  const rel = relative(absRoot, absPath);
  return rel.replace(/\\/g, "/");
}

function commandError(error: any): { error: string; code?: string } {
  const code = typeof error?.code === "string" ? error.code : undefined;
  const stderr = String(error?.stderr || error?.stdout || error?.message || error || "falha no Git").trim();
  if (code === "ENOENT") return { error: "Git não está instalado nesta máquina", code: "GIT_UNAVAILABLE" };
  if (/not a git repository/i.test(stderr)) return { error: "a pasta não é um repositório Git", code: "NOT_REPOSITORY" };
  return { error: stderr.slice(0, 500), code };
}

async function git(cwd: string, args: string[]): Promise<string> {
  const result = await execFileAsync("git", ["-C", cwd, ...args], { windowsHide: true, timeout: 5_000, maxBuffer: 2 * 1024 * 1024 });
  return String(result.stdout || "");
}

async function repoRoot(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
}

function statusFromPorcelain(line: string): GitFileState {
  const x = line[0] || " ", y = line[1] || " ";
  if (x === "?" && y === "?") return "untracked";
  if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) return "unmerged";
  if (x !== " " && y !== " ") return "staged";
  if (x !== " ") return "staged";
  if (y !== " ") return y === "D" ? "deleted" : "modified";
  return "clean";
}

export async function gitFileStatus(path: string, cwd: string): Promise<GitFileStatusResult> {
  try {
    const root = await repoRoot(cwd), rel = cleanPath(root, path);
    const raw = await git(root, ["status", "--porcelain=v1", "--", rel]);
    const line = raw.split(/\r?\n/).find(Boolean) || "";
    return { ok: true, path, repoRoot: root, state: statusFromPorcelain(line), indexStatus: line[0] || " ", worktreeStatus: line[1] || " " };
  } catch (error: any) {
    const e = commandError(error);
    return { ok: false, path, ...e };
  }
}

function rowsFor(diff: string): { rows: GitDiffRow[]; adds: number; dels: number } {
  const rows: GitDiffRow[] = [];
  let adds = 0, dels = 0;
  for (const line of diff.split(/\r?\n/).slice(0, 20_000)) {
    const t = line.startsWith("+++") || line.startsWith("---") ? " " : (line[0] || " ");
    if (t === "+") adds++; else if (t === "-") dels++;
    rows.push({ t, s: line });
  }
  return { rows, adds, dels };
}

async function diffFor(root: string, rel: string, comparison: GitFileDiffRequest["comparison"], commit?: string): Promise<string> {
  if (comparison === "working-tree" || !comparison) return git(root, ["diff", "--no-ext-diff", "--unified=80", "--", rel]);
  if (comparison === "staged") return git(root, ["diff", "--cached", "--no-ext-diff", "--unified=80", "--", rel]);
  if (comparison === "head-parent") {
    try { return await git(root, ["diff", "--no-ext-diff", "--unified=80", "HEAD^", "HEAD", "--", rel]); }
    catch (error: any) {
      if (/bad revision|ambiguous argument|unknown revision/i.test(String(error?.stderr || error?.message))) return "";
      throw error;
    }
  }
  // The UI supplies hashes from `git log`; keeping this to abbreviated/full hex object ids
  // prevents a user-controlled value from being interpreted as another git option.
  if (!commit || !/^[0-9a-fA-F]{7,64}$/.test(commit)) throw new Error("commit inválido");
  const touched = await git(root, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "-m", commit, "--", rel]);
  if (!touched.trim()) return "";
  try { return await git(root, ["diff", "--no-ext-diff", "--unified=80", `${commit}^`, commit, "--", rel]); }
  catch (error: any) {
    // A root commit has no parent; diff-tree is the correct representation for it.
    if (/bad revision|unknown revision/i.test(String(error?.stderr || error?.message))) return git(root, ["diff-tree", "--root", "-p", "--no-ext-diff", "--unified=80", commit, "--", rel]);
    throw error;
  }
}

export async function gitFileDiff(request: GitFileDiffRequest): Promise<GitFileDiffResult> {
  const comparison = request.comparison || "working-tree";
  try {
    const root = await repoRoot(request.cwd), rel = cleanPath(root, request.path);
    const diff = (await diffFor(root, rel, comparison, request.commit)).slice(0, MAX_DIFF);
    const rows = rowsFor(diff);
    return { ok: true, path: request.path, comparison, commit: request.commit, changed: !!diff.trim(), diff, ...rows };
  } catch (error: any) {
    const e = commandError(error);
    return { ok: false, path: request.path, comparison, commit: request.commit, changed: false, ...e };
  }
}

export async function gitFileHistory(path: string, cwd: string): Promise<GitFileHistoryResult> {
  try {
    const root = await repoRoot(cwd), rel = cleanPath(root, path);
    const raw = await git(root, ["log", "--follow", "--format=%H%x00%h%x00%an%x00%ad%x00%s", "--date=iso-strict", "--", rel]);
    const commits = raw.split(/\r?\n/).filter(Boolean).map((line) => {
      const [hash, shortHash, author, date, ...subject] = line.split("\0");
      return { hash, shortHash, author, date, subject: subject.join("\0").slice(0, 300) };
    }).filter((item) => item.hash && item.shortHash);
    return { ok: true, path, repoRoot: root, commits };
  } catch (error: any) {
    const e = commandError(error);
    return { ok: false, path, commits: [], ...e };
  }
}
