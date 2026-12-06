import test from "node:test";
import assert from "node:assert/strict";
import { buildVoiceOrchestrationContext, defaultVoiceSkills, permissionModeForVoicePlan, validateSkillArguments } from "./voiceOrchestrator.js";

test("routes voice ownership commands deterministically without a model", () => {
  const result = buildVoiceOrchestrationContext({ text: "/voice status", sessionId: "voice", runnerId: "local", cwd: "C:\\work" });
  assert.equal(result.plan.route, "control");
  assert.equal(result.plan.reasonCode, "deterministic_voice_control");
  assert.equal(result.plan.requiresConfirmation, false);
});

test("preserves session, runner, project and listener in the filtered context", () => {
  const result = buildVoiceOrchestrationContext({ text: "mostre os arquivos do projeto", sessionId: "s1", runnerId: "runner-b", cwd: "C:\\projeto", listenerDeviceId: "desktop-a", skills: defaultVoiceSkills() });
  assert.equal(result.plan.route, "skill");
  assert.equal(result.plan.runnerId, "runner-b");
  assert.equal(result.plan.sessionId, "s1");
  assert.match(result.promptPrefix, /Runner de execução: runner-b/);
  assert.match(result.promptPrefix, /Listener de escuta: desktop-a/);
  assert.doesNotMatch(result.promptPrefix, /C:\\projeto\\secret/);
});

test("does not claim a missing news capability", () => {
  const result = buildVoiceOrchestrationContext({ text: "me dê notícias", skills: [] });
  assert.equal(result.plan.route, "reject");
  assert.equal(result.plan.reasonCode, "skill_unavailable");
});

test("marks risky voice skill plans for confirmation", () => {
  const skills = [{ ...defaultVoiceSkills()[2], skillId: "jarvis:files", risk: "destructive" as const, confirmation: "on-risk" as const }];
  const result = buildVoiceOrchestrationContext({ text: "apagar o arquivo", skills });
  assert.equal(result.plan.route, "skill");
  assert.equal(result.plan.requiresConfirmation, true);
  assert.equal(permissionModeForVoicePlan(result.plan), "manual");
});

test("rejects a matched skill when the target does not advertise its capability", () => {
  const result = buildVoiceOrchestrationContext({ text: "mostre os arquivos", skills: defaultVoiceSkills(), capabilities: ["sessions"] });
  assert.equal(result.plan.route, "reject");
  assert.equal(result.plan.reasonCode, "skill_capability_unavailable");
  assert.deepEqual(result.plan.missingCapabilities, ["workspace"]);
});

test("rejects owner-only skills for a non-owner actor before dispatch", () => {
  const result = buildVoiceOrchestrationContext({ text: "controle o microfone", skills: defaultVoiceSkills(), capabilities: ["voice_ownership"], isOwner: false });
  assert.equal(result.plan.route, "reject");
  assert.equal(result.plan.reasonCode, "skill_owner_required");
  assert.equal(result.plan.requiresConfirmation, false);
});

test("validates skill arguments against the declared schema before creating a plan", () => {
  const skill = {
    ...defaultVoiceSkills()[2],
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", minLength: 2 } },
      required: ["path"],
      additionalProperties: false,
    },
  };
  const invalid = validateSkillArguments(skill, { text: "arquivo" });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.message, /path.*obrigatório/);
});

test("fails closed when object constraints omit properties", () => {
  const skill = {
    ...defaultVoiceSkills()[2],
    inputSchema: { type: "object", required: ["path"], additionalProperties: false },
  };
  const invalid = validateSkillArguments(skill, { text: "arquivo" });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.message, /path.*obrigatório/);
});

test("fails closed on malformed object schema metadata", () => {
  const skill = {
    ...defaultVoiceSkills()[2],
    inputSchema: { type: "object", properties: "not-an-object" },
  };
  const invalid = validateSkillArguments(skill, { text: "arquivo" });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.match(invalid.message, /properties inválido/);
});

test("rejects a matched skill whose generated arguments do not satisfy its schema", () => {
  const skill = {
    ...defaultVoiceSkills()[2],
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
  };
  const result = buildVoiceOrchestrationContext({ text: "mostre os arquivos", skills: [skill], capabilities: ["workspace"] });
  assert.equal(result.plan.route, "clarify");
  assert.equal(result.plan.reasonCode, "skill_arguments_missing");
  assert.equal(result.plan.clarification, "Preciso de path para continuar.");
});
