/** Structured routing contracts for the Hub voice orchestrator. */

export type OrchestratorRoute = "control" | "skill" | "clarify" | "reply" | "reject";
export type SkillRisk = "read" | "write" | "destructive" | "external";
export type ConfirmationPolicy = "never" | "on-risk" | "always";
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
export type OrchestratorLocale = "pt-BR" | "en-US";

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
}

export function isOrchestratorRoute(value: unknown): value is OrchestratorRoute {
  return value === "control" || value === "skill" || value === "clarify" || value === "reply" || value === "reject";
}

export function isSkillRisk(value: unknown): value is SkillRisk {
  return value === "read" || value === "write" || value === "destructive" || value === "external";
}
