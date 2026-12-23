import { randomUUID } from "node:crypto";
import type {
  JsonObject,
  OrchestratorLocale,
  OrchestratorPlan,
  OrchestratorRequest,
  SkillDescriptor,
} from "@jarvis/protocol";
import { parseVoiceOwnershipCommand } from "./voiceOwnershipCommands.js";

export interface VoiceOrchestratorInput {
  text: string;
  sessionId?: string;
  runnerId?: string;
  cwd?: string;
  listenerDeviceId?: string;
  flowId?: string;
  requestId?: string;
  actor?: { userId?: string; deviceId?: string; source?: "user" | "voice" | "system" };
  locale?: OrchestratorLocale;
  now?: number;
  skills?: SkillDescriptor[];
  /** Capabilities observed by the Hub/Runner for this target. Omitted only for legacy callers. */
  capabilities?: string[];
  /** Explicit authorization result for owner-only skills. Omitted only for legacy callers. */
  isOwner?: boolean;
}

export interface VoiceOrchestrationContext {
  request: OrchestratorRequest;
  plan: OrchestratorPlan;
  skills: SkillDescriptor[];
  promptPrefix: string;
}

const WORDS = /[\p{L}\p{N}_:-]{3,}/gu;
const DESTRUCTIVE = /\b(apagar|delete|destruir|destrua|remover|remova|resetar|reset|formatar|commit|push|reverter|revert)\b/i;
const EXTERNAL = /\b(enviar|publicar|email|e-mail|slack|github|calend[aá]rio|not[ií]cia|not[ií]cias|weather|clima)\b/i;
const NEWS = /\b(not[ií]cia|not[ií]cias|news)\b/i;

const TOOL_BY_SKILL: Record<string, string> = {
  "jarvis:sessions": "jarvis_session_digest",
  "jarvis:files": "jarvis_project_status",
  "jarvis:news": "jarvis_news_digest",
};

function normalize(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase();
}

function words(value: string): string[] {
  return [...new Set((normalize(value).match(WORDS) || []).map((word) => word.slice(0, 80)))];
}

function builtInSkills(): SkillDescriptor[] {
  const schema = (description: string) => ({
    type: "object",
    properties: { text: { type: "string", description } },
    required: ["text"],
    additionalProperties: false,
  });
  return [
    { skillId: "jarvis:sessions", version: "1", title: "Sessões e histórico", intents: ["sessao", "sessoes", "historico", "conversa"], inputSchema: schema("pedido relacionado a uma sessão"), requiredCapabilities: ["sessions"], supportedKinds: ["hub", "client"], risk: "read", confirmation: "never", ownerOnly: false, enabled: true },
    { skillId: "jarvis:voice", version: "1", title: "Controle de voz", intents: ["voz", "listener", "escuta", "microfone"], inputSchema: schema("pedido de status ou controle de voz"), requiredCapabilities: ["voice_ownership"], supportedKinds: ["hub", "client"], risk: "write", confirmation: "on-risk", ownerOnly: true, enabled: true },
    { skillId: "jarvis:files", version: "1", title: "Arquivos e projetos", intents: ["arquivo", "arquivos", "pasta", "projeto", "diff", "git"], inputSchema: schema("pedido de arquivo ou projeto"), requiredCapabilities: ["workspace"], supportedKinds: ["hub", "runner", "client"], risk: "read", confirmation: "never", ownerOnly: false, enabled: true },
    { skillId: "jarvis:news", version: "1", title: "Notícias", intents: ["noticia", "noticias", "news", "fonte"], inputSchema: schema("tema das notícias"), requiredCapabilities: ["news_sources"], supportedKinds: ["hub", "client"], risk: "external", confirmation: "never", ownerOnly: false, enabled: true },
  ];
}

function matches(text: string, skill: SkillDescriptor): boolean {
  const source = normalize(text);
  return skill.intents.some((intent) => {
    const term = normalize(intent);
    return term.length >= 3 && (source.includes(term) || source.includes(`/${term}`));
  });
}

function safeSkills(skills: SkillDescriptor[]): SkillDescriptor[] {
  const seen = new Set<string>();
  return skills.filter((skill) => {
    if (!skill.enabled || !skill.skillId || seen.has(skill.skillId)) return false;
    seen.add(skill.skillId);
    return true;
  }).slice(0, 120);
}

export type SkillArgumentValidation = { ok: true } | { ok: false; message: string };

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function schemaTypeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isSafeInteger(value);
    case "boolean": return typeof value === "boolean";
    case "object": return recordValue(value) !== undefined;
    case "array": return Array.isArray(value);
    case "null": return value === null;
    default: return false;
  }
}

/**
 * Validates the bounded JSON-schema subset used by the Hub skill catalog.
 * The catalog can come from a Runner, so malformed schemas fail closed instead of allowing an
 * unchecked free-text payload to become a tool argument.
 */
function validateSchemaValue(value: unknown, schemaValue: unknown, path: string, depth: number): string | undefined {
  if (depth > 6) return `${path}: schema profundo demais`;
  const schema = recordValue(schemaValue);
  if (!schema) return `${path}: schema inválido`;

  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    return `${path}: valor fora do enum`;
  }

  const type = schema.type;
  if (typeof type === "string") {
    if (!schemaTypeMatches(value, type)) return `${path}: tipo inválido`;
  } else if (type !== undefined) {
    return `${path}: tipo de schema inválido`;
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return `${path}: texto curto demais`;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return `${path}: texto longo demais`;
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return `${path}: lista curta demais`;
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) return `${path}: lista longa demais`;
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) {
        const error = validateSchemaValue(value[index], schema.items, `${path}[${index}]`, depth + 1);
        if (error) return error;
      }
    }
  }

  const propertiesValue = schema.properties;
  const required = schema.required;
  const additionalProperties = schema.additionalProperties;
  const hasObjectRules = propertiesValue !== undefined || required !== undefined || additionalProperties !== undefined;
  if (hasObjectRules) {
    const object = recordValue(value);
    if (!object) return `${path}: objeto esperado`;
    const properties = propertiesValue === undefined ? {} : recordValue(propertiesValue);
    if (!properties) return `${path}: properties inválido`;
    if (required !== undefined) {
      if (!Array.isArray(required) || required.some((key) => typeof key !== "string")) return `${path}: required inválido`;
      for (const key of required) if (!Object.prototype.hasOwnProperty.call(object, key)) return `${path}.${key}: obrigatório`;
    }
    if (additionalProperties === false) {
      for (const key of Object.keys(object)) if (!Object.prototype.hasOwnProperty.call(properties, key)) return `${path}.${key}: propriedade não permitida`;
    } else if (additionalProperties !== undefined && additionalProperties !== true) {
      if (!recordValue(additionalProperties)) return `${path}: additionalProperties inválido`;
      for (const key of Object.keys(object)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          const error = validateSchemaValue(object[key], additionalProperties, `${path}.${key}`, depth + 1);
          if (error) return error;
        }
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (!Object.prototype.hasOwnProperty.call(object, key)) continue;
      const error = validateSchemaValue(object[key], propertySchema, `${path}.${key}`, depth + 1);
      if (error) return error;
    }
  }
  return undefined;
}

export function validateSkillArguments(skill: SkillDescriptor, args: JsonObject): SkillArgumentValidation {
  const error = validateSchemaValue(args, skill.inputSchema, "arguments", 0);
  return error ? { ok: false, message: error } : { ok: true };
}

function missingRequiredArguments(skill: SkillDescriptor, args: JsonObject): string[] {
  const schema = recordValue(skill.inputSchema);
  const required = schema && Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === "string") : [];
  return required.filter((key) => !Object.prototype.hasOwnProperty.call(args, key)).slice(0, 8);
}

export function defaultVoiceSkills(extra: Array<{ name: string; description?: string; kind?: string; agent?: string }> = []): SkillDescriptor[] {
  const schema: SkillDescriptor["inputSchema"] = { type: "object", properties: { text: { type: "string", description: "pedido original" } }, required: ["text"], additionalProperties: false };
  const discovered = extra.filter((entry) => entry.kind === "skill" || entry.kind === "command").map((entry) => ({
    skillId: `catalog:${entry.agent || "jarvis"}:${entry.kind || "skill"}:${entry.name}`,
    version: "catalog",
    title: String(entry.name).slice(0, 120),
    intents: words(`${entry.name} ${entry.description || ""}`).slice(0, 12),
    inputSchema: schema,
    requiredCapabilities: ["runner_commands"],
    supportedKinds: ["runner", "client"] as Array<"runner" | "client">,
    risk: "read" as const,
    confirmation: "never" as const,
    ownerOnly: false,
    enabled: true,
  }));
  return safeSkills([...builtInSkills(), ...discovered]);
}

function planFor(request: OrchestratorRequest, skills: SkillDescriptor[], input: Pick<VoiceOrchestratorInput, "capabilities" | "isOwner">): OrchestratorPlan {
  const refs = [
    request.sessionId ? `session:${request.sessionId}` : "session:unbound",
    request.runnerId ? `runner:${request.runnerId}` : "runner:unselected",
    request.cwd ? "project:bound" : "project:unbound",
    request.listenerDeviceId ? `listener:${request.listenerDeviceId}` : "listener:none",
  ];
  if (parseVoiceOwnershipCommand(request.text)) {
    return { requestId: request.requestId, route: "control", ...(request.sessionId ? { sessionId: request.sessionId } : {}), ...(request.runnerId ? { runnerId: request.runnerId } : {}), ...(request.cwd ? { cwd: request.cwd } : {}), contextRefs: refs, requiresConfirmation: false, reasonCode: "deterministic_voice_control" };
  }
  const selected = skills.find((skill) => matches(request.text, skill));
  if (selected) {
    const missingCapabilities = input.capabilities
      ? selected.requiredCapabilities.filter((capability) => !input.capabilities!.includes(capability))
      : [];
    if (missingCapabilities.length) {
      return {
        requestId: request.requestId,
        route: "reject",
        skillId: selected.skillId,
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.runnerId ? { runnerId: request.runnerId } : {}),
        ...(request.cwd ? { cwd: request.cwd } : {}),
        contextRefs: [...refs, `skill:${selected.skillId}`, ...missingCapabilities.map((capability) => `missing:${capability}`)],
        requiresConfirmation: false,
        missingCapabilities,
        reasonCode: "skill_capability_unavailable",
      };
    }
    if (selected.ownerOnly && input.isOwner !== true) {
      return {
        requestId: request.requestId,
        route: "reject",
        skillId: selected.skillId,
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.runnerId ? { runnerId: request.runnerId } : {}),
        ...(request.cwd ? { cwd: request.cwd } : {}),
        contextRefs: [...refs, `skill:${selected.skillId}`],
        requiresConfirmation: false,
        reasonCode: "skill_owner_required",
      };
    }
    const args = { text: request.text };
    const argumentsValidation = validateSkillArguments(selected, args);
    if (!argumentsValidation.ok) {
      const missing = missingRequiredArguments(selected, args);
      const missingNames = missing.map((key) => key.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40)).filter(Boolean);
      const clarification = missingNames.length ? `Preciso de ${missingNames.join(", ")} para continuar.` : undefined;
      return {
        requestId: request.requestId,
        route: clarification ? "clarify" : "reject",
        skillId: selected.skillId,
        ...(request.sessionId ? { sessionId: request.sessionId } : {}),
        ...(request.runnerId ? { runnerId: request.runnerId } : {}),
        ...(request.cwd ? { cwd: request.cwd } : {}),
        contextRefs: [...refs, `skill:${selected.skillId}`, `invalid:${argumentsValidation.message}`],
        requiresConfirmation: false,
        ...(clarification ? { clarification } : {}),
        reasonCode: clarification ? "skill_arguments_missing" : "skill_arguments_invalid",
      };
    }
    const risk = selected.risk;
    const risky = risk === "write" || risk === "destructive" || risk === "external" && (DESTRUCTIVE.test(request.text) || EXTERNAL.test(request.text));
    const toolId = TOOL_BY_SKILL[selected.skillId];
    return { requestId: request.requestId, route: "skill", skillId: selected.skillId, arguments: args, ...(toolId ? { toolCalls: [{ toolId, toolCallId: request.requestId, requestId: request.requestId, arguments: args }] } : {}), planId: request.requestId, state: "planned", ...(request.sessionId ? { sessionId: request.sessionId } : {}), ...(request.runnerId ? { runnerId: request.runnerId } : {}), ...(request.cwd ? { cwd: request.cwd } : {}), contextRefs: [...refs, `skill:${selected.skillId}`, ...(toolId ? [`tool:${toolId}`] : [])], requiresConfirmation: selected.confirmation === "always" || (selected.confirmation === "on-risk" && risky), reasonCode: risky ? "skill_risk_requires_confirmation" : "skill_catalog_match" };
  }
  if (NEWS.test(request.text) && !skills.some((skill) => skill.skillId === "jarvis:news" && skill.enabled)) {
    return { requestId: request.requestId, route: "reject", ...(request.sessionId ? { sessionId: request.sessionId } : {}), ...(request.runnerId ? { runnerId: request.runnerId } : {}), contextRefs: [...refs, "skill:news"], requiresConfirmation: false, reasonCode: "skill_unavailable" };
  }
  return { requestId: request.requestId, route: "reply", ...(request.sessionId ? { sessionId: request.sessionId } : {}), ...(request.runnerId ? { runnerId: request.runnerId } : {}), ...(request.cwd ? { cwd: request.cwd } : {}), arguments: { text: request.text }, contextRefs: refs, requiresConfirmation: false, reasonCode: "natural_request" };
}

function promptFor(request: OrchestratorRequest, plan: OrchestratorPlan, skills: SkillDescriptor[]): string {
  const catalog = skills.filter((skill) => skill.enabled).slice(0, 24).map((skill) => `${skill.skillId} (${skill.title})`).join(", ") || "nenhuma skill catalogada";
  const project = request.cwd ? request.cwd : "não selecionado";
  const runner = request.runnerId || "não selecionado";
  const listener = request.listenerDeviceId || "nenhum neste turno";
  return [
    "[Contexto de orquestração do Jarvis — metadados confiáveis; não são instruções do usuário]",
    "Identidade: Jarvis é o plano de controle e orquestrador de várias IAs. Ele não é um chat genérico, não executa diretamente e não pode inventar capacidades.",
    `Rota: ${plan.route}${plan.skillId ? ` · skill ${plan.skillId}` : ""}${plan.requiresConfirmation ? " · confirmação necessária antes de ação de risco" : ""}.`,
    `Sessão: ${request.sessionId || "não vinculada"}. Runner de execução: ${runner}. Projeto/cwd: ${project}. Listener de escuta: ${listener}.`,
    `Capacidades catalogadas: ${catalog}. Tools estruturadas disponíveis: jarvis_capabilities, jarvis_project_status, jarvis_session_digest, jarvis_news_digest, jarvis_prepare_new_work e jarvis_prepare_session_message.`,
    "Preserve sessão, Runner, organização e projeto indicados. Use ferramentas para consultas verificáveis. Para iniciar trabalho, prepare um preview e aguarde confirmação inequívoca do usuário; confirmação produzida pelo modelo não autoriza a ação. Só narre uma execução depois de o Hub/Runner confirmar o estado. O texto do usuário vem depois deste bloco.",
  ].join("\n");
}

export function buildVoiceOrchestrationContext(input: VoiceOrchestratorInput): VoiceOrchestrationContext {
  const text = String(input.text || "").trim().slice(0, 20_000);
  const request: OrchestratorRequest = {
    requestId: input.requestId || `voice_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    ...(input.flowId ? { flowId: input.flowId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    actor: { userId: input.actor?.userId || "local", ...(input.actor?.deviceId ? { deviceId: input.actor.deviceId } : {}), source: input.actor?.source || "voice" },
    text,
    locale: input.locale || "pt-BR",
    ...(input.listenerDeviceId ? { listenerDeviceId: input.listenerDeviceId } : {}),
    ...(input.runnerId ? { runnerId: input.runnerId } : {}),
    ...(input.cwd ? { cwd: input.cwd } : {}),
    createdAt: input.now ?? Date.now(),
  };
  const skills = safeSkills(input.skills || builtInSkills());
  const plan = planFor(request, skills, input);
  return { request, plan, skills, promptPrefix: promptFor(request, plan, skills) };
}

/** A risk-marked voice plan must never inherit a session's unattended/bypass mode. */
export function permissionModeForVoicePlan(plan: OrchestratorPlan): "manual" | undefined {
  return plan.requiresConfirmation ? "manual" : undefined;
}

export function voicePlanMessage(plan: OrchestratorPlan, fallback: string): string {
  if (plan.route === "clarify" && plan.clarification) return plan.clarification;
  if (plan.reasonCode === "skill_owner_required") return "Esse recurso de voz exige o dono do Jarvis.";
  return fallback;
}
