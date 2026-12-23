import type { JarvisToolCall, JarvisToolDescriptor, JarvisToolErrorCode, JarvisToolResult, JsonObject } from "@jarvis/protocol";
import { JarvisToolRegistry } from "@jarvis/core";
import type { JarvisReaderAccess } from "./jarvisReaderTypes.js";

export interface JarvisConfirmationEvidence {
  planId: string;
  requestId: string;
  actorId: string;
  conversationId: string;
  confirmedAt: number;
}

export interface JarvisExecutionContext {
  actorId: string;
  conversationId: string;
  owner: boolean;
  runnerId?: string;
  sessionId?: string;
  cwd?: string;
  capabilities: Set<string>;
  confirmation?: JarvisConfirmationEvidence;
  /** Explicit user wording, verified by the Hub ingress, may authorize direct dispatch. */
  directDispatchAllowed?: boolean;
  /** Hub-owned callback used after a plan has been validated and stored. */
  dispatchPlan?: (planId: string) => Promise<JarvisDispatchOutcome>;
  /** Leitura de sessões/arquivos já amarrada ao aparelho que pediu (ver jarvisReaderTypes.ts). */
  reader?: JarvisReaderAccess;
}

export interface JarvisDispatchOutcome {
  ok: boolean;
  text: string;
  data?: JsonObject;
}

export type JarvisToolHandler = (call: JarvisToolCall, descriptor: JarvisToolDescriptor, context: JarvisExecutionContext) => Promise<Omit<JarvisToolResult, "toolId" | "toolCallId" | "requestId" | "generatedAt">>;

const ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const PREVIEW_TOOLS = new Set(["jarvis_prepare_new_work", "jarvis_prepare_session_message", "jarvis_research"]);

function resultBase(call: JarvisToolCall, now: number): Pick<JarvisToolResult, "toolId" | "toolCallId" | "requestId" | "generatedAt"> {
  return { toolId: call.toolId, toolCallId: call.toolCallId, requestId: call.requestId, generatedAt: now };
}

function rejected(call: JarvisToolCall, now: number, code: JarvisToolErrorCode, message: string): JarvisToolResult {
  return { ...resultBase(call, now), status: "rejected", text: message, error: { code, message }, verified: false };
}

/** Executes only registered handlers; it has no generic shell/file escape hatch. */
export class JarvisToolExecutor {
  private readonly results = new Map<string, JarvisToolResult>();
  private readonly now: () => number;

  constructor(private readonly registry: JarvisToolRegistry, private readonly handlers: Map<string, JarvisToolHandler>, now: () => number = Date.now) {
    this.now = now;
  }

  async execute(call: JarvisToolCall, context: JarvisExecutionContext): Promise<JarvisToolResult> {
    const now = this.now();
    if (!ID_RE.test(call.toolCallId) || !ID_RE.test(call.requestId)) return rejected(call, now, "invalid_arguments", "Identificador da chamada inválido.");
    const key = `${context.actorId}\u0000${call.requestId}\u0000${call.toolCallId}`;
    const previous = this.results.get(key);
    if (previous) return { ...previous, duplicate: true };
    const validation = this.registry.validate(call.toolId, call.arguments);
    if (!validation.ok) return this.remember(key, rejected(call, now, validation.code, validation.message));
    const tool = validation.tool;
    if (tool.ownerOnly && !context.owner) return this.remember(key, rejected(call, now, "owner_required", "Esta capacidade exige autorização do proprietário."));
    const missing = tool.requiredCapabilities.filter((capability) => !context.capabilities.has(capability));
    if (missing.length) return this.remember(key, rejected(call, now, "capability_missing", "A capacidade não está disponível neste contexto."));
    const requiresConfirmation = tool.confirmation === "always" || (tool.confirmation === "on-risk" && tool.risk !== "read");
    // Prepare tools may produce a preview. A consequential dispatch still belongs to the
    // Hub handler, which checks explicit direct-dispatch authorization or a confirmed plan.
    if (requiresConfirmation && !PREVIEW_TOOLS.has(tool.id) && !this.validConfirmation(call, context, now)) {
      return this.remember(key, rejected(call, now, "confirmation_required", "Preciso confirmar o plano com você antes de executar essa ação."));
    }
    const handler = this.handlers.get(tool.id);
    if (!handler) return this.remember(key, rejected(call, now, "tool_not_found", "A capacidade está registrada, mas não possui executor."));
    try {
      const handled = await handler(call, tool, context);
      const result: JarvisToolResult = { ...resultBase(call, now), ...handled, text: handled.text.slice(0, tool.maxOutputChars || 20_000), verified: handled.verified === true };
      return this.remember(key, result);
    } catch (error) {
      return this.remember(key, rejected(call, now, "source_unavailable", String((error as Error)?.message || error).slice(0, 500)));
    }
  }

  clearForTests(): void { this.results.clear(); }

  registerHandler(toolId: string, handler: JarvisToolHandler): void {
    this.handlers.set(toolId, handler);
  }

  private validConfirmation(call: JarvisToolCall, context: JarvisExecutionContext, now: number): boolean {
    const evidence = context.confirmation;
    return !!evidence && evidence.planId.length > 0 && evidence.requestId === call.requestId && evidence.actorId === context.actorId
      && evidence.conversationId === context.conversationId && evidence.confirmedAt <= now && now - evidence.confirmedAt <= 5 * 60_000;
  }

  private remember(key: string, result: JarvisToolResult): JarvisToolResult {
    this.results.set(key, result);
    while (this.results.size > 1_024) this.results.delete(this.results.keys().next().value as string);
    return result;
  }
}

export function toolResultText(result: JarvisToolResult): string {
  if (result.text) return result.text;
  return result.error?.message || "A capacidade não retornou detalhes.";
}

export function objectValue(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}
