/** Owner-only router for the explicit multi-root workspace surface. */
import { RUNNER_CAPABILITY_SINCE } from "@jarvis/protocol";
import type { GitFileDiffRequest, WorkspaceFileOperation, WorkspaceService } from "@jarvis/core";

export interface WorkspaceRunnerInfo { online: boolean; protocolVersion: number; workspace?: boolean }
export interface WorkspaceActor { userId?: string | null; deviceId?: string | null }
export interface WorkspacePendingMeta { clientReqId: string; op: string }

export interface WorkspaceRouterDeps<S> {
  localId: string;
  isOwner(socket: S): boolean;
  actor(socket: S): WorkspaceActor;
  defaultRunner(socket: S): string;
  canUseRunner(socket: S, runnerId: string): boolean;
  runner(runnerId: string): WorkspaceRunnerInfo | undefined;
  localService(runnerId: string): WorkspaceService | undefined;
  forward(socket: S, runnerId: string, frame: Record<string, unknown>, meta: WorkspacePendingMeta): boolean;
  send(socket: S, frame: Record<string, unknown>): void;
  audit(event: string, actor: WorkspaceActor & { runnerId?: string; detail?: string }): void;
}

const str = (value: unknown): string | undefined => typeof value === "string" ? value : undefined;

function gate<S>(deps: WorkspaceRouterDeps<S>, socket: S, runnerId: string): string | null {
  if (!deps.canUseRunner(socket, runnerId)) return "sem acesso a esta máquina";
  if (runnerId === deps.localId) return null;
  const info = deps.runner(runnerId);
  if (!info) return "máquina desconhecida";
  if (!info.online) return "máquina offline";
  if (info.workspace !== true) return "esta máquina não anunciou suporte ao workspace — atualize o Runner";
  if (info.protocolVersion < RUNNER_CAPABILITY_SINCE.workspace) return `esta máquina está no protocolo ${info.protocolVersion}; workspace exige ${RUNNER_CAPABILITY_SINCE.workspace} — atualize-a`;
  return null;
}

function failFrame(t: string, reqId: string, runnerId: string, message: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { t, reqId, runnerId, ...extra, error: message };
}

export function createWorkspaceRouter<S>(deps: WorkspaceRouterDeps<S>) {
  const local = (_socket: S, runnerId: string): WorkspaceService | undefined => deps.localService(runnerId);
  const requestedRunner = (socket: S, msg: Record<string, unknown>): string => str(msg.runnerId) || deps.defaultRunner(socket);

  async function handle(socket: S, msg: Record<string, unknown>): Promise<boolean> {
    if (!msg.t || (typeof msg.t !== "string") || (!msg.t.startsWith("workspace_") && !msg.t.startsWith("git_file_"))) return false;
    const reqId = str(msg.reqId) || "";
    const runnerId = requestedRunner(socket, msg);
    if (!deps.isOwner(socket)) {
      deps.audit("workspace_denied", { ...deps.actor(socket), runnerId, detail: String(msg.t) });
      deps.send(socket, { t: "error", reqId, runnerId, message: "apenas o dono pode usar o workspace" });
      return true;
    }
    const refusal = gate(deps, socket, runnerId);
    if (refusal) { deps.send(socket, { t: "error", reqId, runnerId, message: refusal }); return true; }
    const service = local(socket, runnerId);
    if (!service) {
      const meta: WorkspacePendingMeta = { clientReqId: reqId, op: String(msg.t) };
      const frame: Record<string, unknown> = { ...msg, runnerId };
      delete frame.runnerId;
      if (deps.forward(socket, runnerId, frame, meta)) return true;
      deps.send(socket, { t: "error", reqId, runnerId, message: "não foi possível enviar o pedido à máquina" });
      return true;
    }

    try {
      if (msg.t === "workspace_list") { deps.send(socket, { t: "workspace_state", reqId, runnerId, state: service.state() }); return true; }
      if (msg.t === "workspace_add") { deps.audit("workspace_root_add", { ...deps.actor(socket), runnerId, detail: str(msg.path)?.slice(0, 300) }); deps.send(socket, { t: "workspace_state", reqId, runnerId, state: service.addRoot(str(msg.path) || "", str(msg.label)) }); return true; }
      if (msg.t === "workspace_remove") { deps.audit("workspace_root_remove", { ...deps.actor(socket), runnerId, detail: str(msg.rootId) }); deps.send(socket, { t: "workspace_state", reqId, runnerId, state: service.removeRoot(str(msg.rootId) || "") }); return true; }
      if (msg.t === "workspace_activate") { deps.send(socket, { t: "workspace_state", reqId, runnerId, state: service.activate(str(msg.rootId) || "") }); return true; }
      if (msg.t === "workspace_link_set") { deps.audit("workspace_link_set", { ...deps.actor(socket), runnerId, detail: str(msg.path)?.slice(0, 300) }); deps.send(socket, { t: "workspace_state", reqId, runnerId, state: service.setQuickLink(str(msg.path) || "", str(msg.label), msg.remove === true) }); return true; }
      if (msg.t === "workspace_listdir") {
        const listing = await service.list(str(msg.rootId) || "", str(msg.path));
        deps.send(socket, { t: "workspace_listdir_result", reqId, runnerId, rootId: listing.rootId, path: listing.path, parent: listing.parent, entries: listing.entries, files: listing.files, drives: listing.drives, error: listing.error });
        return true;
      }
      if (msg.t === "workspace_op") {
        const operation: WorkspaceFileOperation = { op: msg.op as WorkspaceFileOperation["op"], source: str(msg.source), destination: str(msg.destination), cwd: str(msg.cwd), rootId: str(msg.rootId), destinationRootId: str(msg.destinationRootId), content: str(msg.content), recursive: msg.recursive === true };
        deps.audit("workspace_file_op", { ...deps.actor(socket), runnerId, detail: `${operation.op} ${String(operation.source || operation.destination || "").slice(0, 300)}` });
        const result = await service.operate(operation);
        deps.send(socket, { t: "workspace_op_result", reqId, runnerId, result });
        return true;
      }
      if (msg.t === "git_file_status") { deps.audit("git_file_status", { ...deps.actor(socket), runnerId, detail: str(msg.path)?.slice(0, 300) }); deps.send(socket, { t: "git_file_status_result", reqId, runnerId, result: await service.gitStatus(str(msg.path) || "", str(msg.cwd), str(msg.rootId)) }); return true; }
      if (msg.t === "git_file_diff") {
        const request: Omit<GitFileDiffRequest, "cwd"> & { rootId?: string; path: string; cwd?: string } = { path: str(msg.path) || "", cwd: str(msg.cwd), rootId: str(msg.rootId), comparison: msg.comparison as GitFileDiffRequest["comparison"], commit: str(msg.commit) };
        deps.audit("git_file_diff", { ...deps.actor(socket), runnerId, detail: `${request.comparison || "working-tree"} ${request.path.slice(0, 250)}` });
        deps.send(socket, { t: "git_file_diff_result", reqId, runnerId, result: await service.gitDiff(request) });
        return true;
      }
      if (msg.t === "git_file_history") { deps.audit("git_file_history", { ...deps.actor(socket), runnerId, detail: str(msg.path)?.slice(0, 300) }); deps.send(socket, { t: "git_file_history_result", reqId, runnerId, result: await service.gitHistory(str(msg.path) || "", str(msg.cwd), str(msg.rootId)) }); return true; }
      return false;
    } catch (error: any) {
      const message = String(error?.message || error).slice(0, 400);
      if (msg.t === "workspace_listdir") { deps.send(socket, failFrame("workspace_listdir_result", reqId, runnerId, message, { rootId: str(msg.rootId) || "", path: str(msg.path) || "", parent: str(msg.path) || "", entries: [] })); return true; }
      if (msg.t === "workspace_op") { deps.send(socket, failFrame("workspace_op_result", reqId, runnerId, message, { result: { ok: false, op: msg.op, error: message, code: error?.code } })); return true; }
      if (msg.t === "git_file_status") { deps.send(socket, failFrame("git_file_status_result", reqId, runnerId, message, { result: { ok: false, path: str(msg.path) || "", error: message } })); return true; }
      if (msg.t === "git_file_diff") { deps.send(socket, failFrame("git_file_diff_result", reqId, runnerId, message, { result: { ok: false, path: str(msg.path) || "", changed: false, error: message } })); return true; }
      if (msg.t === "git_file_history") { deps.send(socket, failFrame("git_file_history_result", reqId, runnerId, message, { result: { ok: false, path: str(msg.path) || "", commits: [], error: message } })); return true; }
      deps.send(socket, { t: "error", reqId, runnerId, message });
      return true;
    }
  }

  return {
    handleClient: handle,
    deliverRunnerReply(socket: S, runnerId: string, meta: WorkspacePendingMeta, frame: Record<string, unknown>): void {
      if (!deps.isOwner(socket)) return;
      const out = { ...frame, reqId: meta.clientReqId, runnerId };
      deps.send(socket, out);
    },
  };
}
