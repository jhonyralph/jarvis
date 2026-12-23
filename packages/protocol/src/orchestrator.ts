/** Structured routing contracts for the Hub voice orchestrator. */

export type OrchestratorRoute = "control" | "skill" | "clarify" | "reply" | "reject";
export type SkillRisk = "read" | "write" | "destructive" | "external";
export type ConfirmationPolicy = "never" | "on-risk" | "always";
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type OrchestratorLocale = "pt-BR" | "en-US";
export type JarvisToolRisk = "read" | "write" | "external" | "destructive";
export type JarvisToolExecutor = "hub" | "runner" | "service" | "mcp";
export type JarvisToolAvailability = "enabled" | "disabled" | "degraded";
export type JarvisToolConfirmationPolicy = "never" | "on-risk" | "always";
export type OrchestrationState = "received" | "resolved" | "planned" | "awaiting_confirmation" | "executing" | "validating" | "completed" | "partial" | "failed" | "cancelled";

export type JarvisToolErrorCode =
  | "tool_not_found"
  | "tool_disabled"
  | "invalid_arguments"
  | "capability_missing"
  | "owner_required"
  | "organization_ambiguous"
  | "organization_not_found"
  | "project_ambiguous"
  | "project_not_found"
  | "runner_offline"
  | "session_ambiguous"
  | "session_not_found"
  | "confirmation_required"
  | "confirmation_expired"
  | "confirmation_not_correlated"
  | "plugin_not_allowlisted"
  | "source_unavailable"
  | "result_unverified"
  | "duplicate_request"
  | "unsupported_request";

export interface JarvisToolDescriptor {
  id: string;
  version: string;
  title: string;
  description: string;
  inputSchema: JsonObject;
  outputSchema: JsonObject;
  risk: JarvisToolRisk;
  executor: JarvisToolExecutor;
  requiredCapabilities: string[];
  confirmation: JarvisToolConfirmationPolicy;
  ownerOnly: boolean;
  availability: JarvisToolAvailability;
  pluginId?: string;
  idempotent: boolean;
  maxInputChars?: number;
  maxOutputChars?: number;
}

export interface JarvisToolCall {
  toolId: string;
  toolCallId: string;
  requestId: string;
  arguments: JsonObject;
  organizationId?: string;
  projectId?: string;
  sessionId?: string;
  runnerId?: string;
  confirmed?: boolean;
}

export interface JarvisToolResult {
  toolId: string;
  toolCallId: string;
  requestId: string;
  status: "accepted" | "running" | "completed" | "partial" | "failed" | "rejected" | "unknown";
  data?: JsonObject;
  text: string;
  error?: { code: JarvisToolErrorCode; message: string };
  verified: boolean;
  duplicate?: boolean;
  sourceRefs?: string[];
  generatedAt: number;
}

export interface OrchestrationPlanV1 {
  planId: string;
  requestId: string;
  state: OrchestrationState;
  toolCalls: JarvisToolCall[];
  organizationId?: string;
  projectId?: string;
  runnerId?: string;
  sessionId?: string;
  contextRefs: string[];
  requiresConfirmation: boolean;
  confirmationExpiresAt?: number;
  clarification?: string;
  reasonCode?: JarvisToolErrorCode | "context_missing" | "unsupported_request";
}

export interface ConfirmationCommand {
  planId: string;
  requestId: string;
  actorId: string;
  conversationId: string;
  confirmed: boolean;
  confirmedAt: number;
}

export interface JarvisLivePolicy {
  policyVersion: string;
  identity: "jarvis_orchestrator";
  mode: "typed_tools" | "textual_fallback";
  allowedToolIds: string[];
  organizationId?: string;
  projectId?: string;
  sessionId?: string;
  pendingPlanId?: string;
}

export interface OrchestratorRequest {
  requestId: string;
  flowId?: string;
  sessionId?: string;
  actor: { userId: string; deviceId?: string; source: "user" | "voice" | "system" };
  text: string;
  locale: OrchestratorLocale;
  listenerDeviceId?: string;
  runnerId?: string;
  cwd?: string;
  createdAt: number;
}

export interface SkillDescriptor {
  skillId: string;
  version: string;
  title: string;
  intents: string[];
  inputSchema: JsonObject;
  requiredCapabilities: string[];
  supportedKinds: Array<"hub" | "runner" | "client">;
  risk: SkillRisk;
  confirmation: ConfirmationPolicy;
  ownerOnly: boolean;
  enabled: boolean;
}

export interface OrchestratorPlan {
  requestId: string;
  route: OrchestratorRoute;
  skillId?: string;
  arguments?: JsonObject;
  sessionId?: string;
  runnerId?: string;
  cwd?: string;
  contextRefs: string[];
  requiresConfirmation: boolean;
  /** Safe, user-facing question when the matched skill lacks required input. */
  clarification?: string;
  missingCapabilities?: string[];
  reasonCode?: string;
  planId?: string;
  state?: OrchestrationState;
  toolCalls?: JarvisToolCall[];
  organizationId?: string;
  projectId?: string;
  confirmationExpiresAt?: number;
}

export function isOrchestratorRoute(value: unknown): value is OrchestratorRoute {
  return value === "control" || value === "skill" || value === "clarify" || value === "reply" || value === "reject";
}

export function isSkillRisk(value: unknown): value is SkillRisk {
  return value === "read" || value === "write" || value === "destructive" || value === "external";
}
