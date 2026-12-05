/** Safe file-manager operations used by the owner-only Explorer. */
import { cp, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { WorkspacePathError, type WorkspaceStore } from "./workspace.js";

export type WorkspaceFileOperationKind = "copy" | "move" | "rename" | "mkdir" | "create" | "delete";

export interface WorkspaceFileOperation {
  op: WorkspaceFileOperationKind;
  source?: string;
  destination?: string;
  cwd?: string;
  rootId?: string;
  destinationRootId?: string;
  content?: string;
  recursive?: boolean;
}

export interface WorkspaceFileOperationResult {
  ok: boolean;
  op: WorkspaceFileOperationKind;
  source?: string;
  destination?: string;
  rootId?: string;
  destinationRootId?: string;
  created?: boolean;
  error?: string;
  code?: string;
}

function result(operation: WorkspaceFileOperation, values: Partial<WorkspaceFileOperationResult> = {}): WorkspaceFileOperationResult {
  return { ok: false, op: operation.op, ...values };
}

async function copyNoOverwrite(source: string, destination: string): Promise<void> {
  const sourceStat = await stat(source);
  if (sourceStat.isDirectory()) {
    await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
  } else {
    await ensureDestinationParentAsync(destination);
    await cp(source, destination, { force: false, errorOnExist: true });
  }
}

async function ensureDestinationParentAsync(path: string): Promise<void> {
  try {
    const parent = await stat(dirname(path));
    if (!parent.isDirectory()) throw new WorkspacePathError("NOT_DIRECTORY", "a pasta de destino não existe");
  } catch (error: any) {
    if (error instanceof WorkspacePathError) throw error;
    throw new WorkspacePathError("NOT_FOUND", `pasta de destino não encontrada: ${dirname(path)}`);
  }
}

function samePath(source: string, destination: string): boolean {
  return resolve(source).toLowerCase() === resolve(destination).toLowerCase();
}

export async function performWorkspaceFileOperation(store: WorkspaceStore, operation: WorkspaceFileOperation): Promise<WorkspaceFileOperationResult> {
  const op = operation.op;
  try {
    if (!["copy", "move", "rename", "mkdir", "create", "delete"].includes(op)) return result(operation, { error: "operação inválida", code: "INVALID_OPERATION" });
    if (op === "mkdir" || op === "create") {
      const destination = operation.destination || operation.source || "";
      const resolved = store.resolvePath(destination, operation.cwd, operation.rootId, true);
      if (op === "mkdir") {
        await mkdir(resolved.path, { recursive: false });
      } else {
        if (typeof operation.content !== "string") return result(operation, { error: "conteúdo inválido", code: "INVALID_CONTENT" });
        const handle = await open(resolved.path, "wx");
        try { await handle.writeFile(operation.content, "utf8"); await handle.sync(); } finally { await handle.close(); }
      }
      return { ok: true, op, destination: resolved.path, rootId: resolved.root.id, created: true };
    }

    const sourceInput = operation.source || "";
    const source = store.resolvePath(sourceInput, operation.cwd, operation.rootId, false);
    if (op === "delete") {
      const st = await stat(source.path);
      if (st.isDirectory() && operation.recursive !== true) return result(operation, { source: source.path, rootId: source.root.id, error: "a pasta exige confirmação de exclusão recursiva", code: "RECURSIVE_CONFIRMATION_REQUIRED" });
      await rm(source.path, { recursive: st.isDirectory(), force: false });
      return { ok: true, op, source: source.path, rootId: source.root.id };
    }

    const destinationInput = operation.destination || "";
    const destination = store.resolvePath(destinationInput, operation.cwd, operation.destinationRootId || operation.rootId, true);
    if (samePath(source.path, destination.path)) return result(operation, { source: source.path, destination: destination.path, rootId: source.root.id, destinationRootId: destination.root.id, error: "origem e destino são iguais", code: "SAME_PATH" });
    await ensureDestinationParentAsync(destination.path);
    try {
      await stat(destination.path);
      return result(operation, { source: source.path, destination: destination.path, rootId: source.root.id, destinationRootId: destination.root.id, error: "o destino já existe", code: "DESTINATION_EXISTS" });
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (op === "copy") await copyNoOverwrite(source.path, destination.path);
    else await rename(source.path, destination.path);
    return { ok: true, op, source: source.path, destination: destination.path, rootId: source.root.id, destinationRootId: destination.root.id };
  } catch (error: any) {
    const code = error?.code || (error instanceof WorkspacePathError ? error.code : undefined);
    return result(operation, {
      source: operation.source,
      destination: operation.destination,
      error: String(error?.message || error).slice(0, 300),
      code,
    });
  }
}
