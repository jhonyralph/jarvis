/**
 * Slash-command / skill discovery + expansion. commands.ts reads ~/.claude by default; it honors
 * JARVIS_CLAUDE_HOME (set here before import) so we point it at a throwaway fixture. node --test runs
 * each file in its own process.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOME = mkdtempSync(join(tmpdir(), "jarvis-cmd-"));
const CLAUDE = join(HOME, "claude"), CODEX = join(HOME, "codex");
mkdirSync(join(CLAUDE, "skills", "my-skill"), { recursive: true });
mkdirSync(join(CLAUDE, "commands", "flow"), { recursive: true });
mkdirSync(join(CODEX, "skills", ".system", "codex-system"), { recursive: true });
mkdirSync(join(CODEX, "prompts"), { recursive: true });
mkdirSync(join(HOME, ".agents", "skills", "general-skill"), { recursive: true });
writeFileSync(join(CLAUDE, "skills", "my-skill", "SKILL.md"), `---
name: my-skill
description: >-
  A test skill that does
  something useful.
---
Body of the skill.`);
writeFileSync(join(CODEX, "skills", ".system", "codex-system", "SKILL.md"), `---
name: codex-system
description: Codex system skill.
---
Body.`);
writeFileSync(join(HOME, ".agents", "skills", "general-skill", "SKILL.md"), `---
name: general-skill
description: General Codex skill.
---
Body.`);
writeFileSync(join(CLAUDE, "commands", "flow", "discovery.md"), `---
description: Discovery phase — break an epic into features
argument-hint: <epic>
---
Run discovery for: $ARGUMENTS

- step one
- step two`);
writeFileSync(join(CLAUDE, "commands", "plain.md"), `Just a body, no frontmatter, with $ARGUMENTS.`);
// A Codex prompt: flat file (no frontmatter), plus one whose NAME CLASHES with a Claude command.
writeFileSync(join(CODEX, "prompts", "cx-only.md"), `Codex-only prompt for $ARGUMENTS here.`);
writeFileSync(join(CODEX, "prompts", "plain.md"), `CODEX version of plain — should lose to Claude.`);
writeFileSync(join(HOME, "claude.json"), JSON.stringify({ mcpServers: { "my-mcp": { type: "http", url: "https://x" } } }));
writeFileSync(join(CODEX, "config.toml"), `[projects."x"]\ntrust_level = "trusted"\n[mcp_servers.cx-mcp]\ncommand = "node"\n`);
// Framework Jarvis (universal) fixture: a skill whose name CLASHES with the Claude builtin "review",
// plus a universal command "plan" that no provider defines natively.
const JF = join(HOME, "framework");
mkdirSync(join(JF, "skills", "review"), { recursive: true });
mkdirSync(join(JF, "commands"), { recursive: true });
writeFileSync(join(JF, "skills", "review", "SKILL.md"), `---
name: review
description: Universal review skill.
---
Review the diff carefully for $ARGUMENTS.`);
writeFileSync(join(JF, "commands", "plan.md"), `Plan the work for $ARGUMENTS across steps.`);
// Um comando e uma skill do framework que citam arquivos do próprio framework, e um comando NATIVO
// que cita uma pasta `skills/` do projeto — só os dois primeiros ganham a linha da raiz.
writeFileSync(join(JF, "commands", "audit.md"), `Read reference/rules/audit.md, then audit $ARGUMENTS.`);
mkdirSync(join(JF, "skills", "triage"), { recursive: true });
writeFileSync(join(JF, "skills", "triage", "SKILL.md"), `---
name: triage
description: Triage with the framework checklist.
---
Follow reference/checklists/triage.md for $ARGUMENTS.`);
writeFileSync(join(CLAUDE, "commands", "proj.md"), `List the files under skills/ of this repository for $ARGUMENTS.`);
// Comandos SEM `$ARGUMENTS` (o caso de quase todo o /ia:*): o texto depois do nome não pode sumir.
writeFileSync(join(JF, "commands", "recap.md"), `---
description: Recap the feature.
---
Summarize where the feature stands.`);
writeFileSync(join(CLAUDE, "commands", "standup.md"), `Write today's standup notes.`);
process.env.JARVIS_FRAMEWORK_HOME = JF;
process.env.JARVIS_CLAUDE_HOME = CLAUDE;
process.env.JARVIS_CODEX_HOME = CODEX;
process.env.JARVIS_CLAUDE_JSON = join(HOME, "claude.json");
process.env.JARVIS_CODEX_CONFIG = join(CODEX, "config.toml");
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;

const { listCommands, listCommandsPublic, expandCommand, cmdAgentOf } = await import("./commands.js");

test("listCommands finds skills and namespaced commands with metadata", () => {
  const all = listCommands();
  const skill = all.find((c) => c.name === "my-skill");
  assert.ok(skill, "skill discovered");
  assert.equal(skill!.kind, "skill");
  assert.match(skill!.description, /test skill that does something useful/);
  const cmd = all.find((c) => c.name === "flow:discovery");
  assert.ok(cmd, "namespaced command discovered as flow:discovery");
  assert.equal(cmd!.kind, "command");
  assert.equal(cmd!.argHint, "<epic>");
  assert.ok(all.find((c) => c.name === "plain"), "a frontmatter-less command still lists by filename");
});

test("listCommandsPublic strips filesystem paths", () => {
  assert.ok(listCommandsPublic().every((c) => !("path" in c)), "no path leaks to the client");
});

test("expandCommand substitutes $ARGUMENTS in a command body", () => {
  const r = expandCommand("/flow:discovery my epic here");
  assert.ok(r);
  assert.equal(r!.name, "flow:discovery");
  assert.match(r!.expanded, /Run discovery for: my epic here/);
  assert.match(r!.expanded, /step one/);
  assert.doesNotMatch(r!.expanded, /\$ARGUMENTS/, "no unsubstituted placeholder remains");
});

test("expandCommand turns a skill into a use-the-skill instruction", () => {
  const r = expandCommand("/my-skill some context");
  assert.ok(r);
  assert.match(r!.expanded, /Use the "my-skill" skill/);
  assert.match(r!.expanded, /some context/);
});

test("Codex prompts are discovered (flat, first-line description) alongside Claude", () => {
  const all = listCommands();
  const cx = all.find((c) => c.name === "cx-only");
  assert.ok(cx, "codex prompt discovered");
  assert.equal(cx!.agent, "codex");
  assert.equal(cx!.kind, "command");
  assert.match(cx!.description, /Codex-only prompt/, "first body line used as description");
  const skill = all.find((c) => c.name === "my-skill");
  assert.equal(skill!.agent, "claude");
});

test("Codex lists its .system skills and general .agents skills", () => {
  const codex = listCommands().filter((c) => c.agent === "codex" && c.kind === "skill");
  assert.ok(codex.some((c) => c.name === "codex-system" && c.source === "user"));
  assert.ok(codex.some((c) => c.name === "general-skill" && c.source === "user"));
});

test("same-named commands remain visible per agent; unscoped expansion keeps deterministic Claude priority", () => {
  const plain = listCommands().filter((c) => c.name === "plain");
  assert.equal(plain.length, 2, "homonymous provider commands must not hide one another");
  assert.deepEqual(new Set(plain.map((c) => c.agent)), new Set(["claude", "codex"]));
  assert.match(expandCommand("/plain X")!.expanded, /no frontmatter, with X/, "the Claude body is expanded, not Codex's");
});

test("expandCommand is name-tolerant (leaf name resolves a namespaced command)", () => {
  const r = expandCommand("/discovery my epic");
  assert.ok(r, "/discovery resolves flow:discovery by leaf name");
  assert.equal(r!.name, "flow:discovery");
  assert.match(r!.expanded, /Run discovery for: my epic/);
});

test("cmdAgentOf maps adapter names to the command-owning agent", () => {
  assert.equal(cmdAgentOf("claude-code"), "claude");
  assert.equal(cmdAgentOf("codex"), "codex");
  assert.equal(cmdAgentOf("aider"), null);
  assert.equal(cmdAgentOf(undefined), null);
});

test("expandCommand is agent-scoped: a Codex turn never runs a Claude command", () => {
  assert.equal(expandCommand("/flow:discovery x", undefined, "codex"), null, "Claude command not offered under Codex");
  assert.match(expandCommand("/cx-only y", undefined, "codex")!.expanded, /Codex-only prompt for y/, "Codex prompt resolves under Codex");
  assert.match(expandCommand("/flow:discovery x", undefined, "claude")!.expanded, /Run discovery for: x/, "and resolves under Claude");
  assert.equal(expandCommand("/flow:discovery x", undefined, null), null, "an adapter with no command system expands nothing");
});

test("MCP servers from ~/.claude.json are listed (kind:mcp, Claude) and expand to a hint", () => {
  const mcp = listCommands().find((c) => c.name === "my-mcp");
  assert.ok(mcp, "mcp server listed");
  assert.equal(mcp!.kind, "mcp");
  assert.equal(mcp!.agent, "claude");
  assert.match(expandCommand("/my-mcp do X", undefined, "claude")!.expanded, /Use the "my-mcp" MCP server/);
  assert.equal(expandCommand("/my-mcp", undefined, "codex"), null, "not offered under Codex");
});

test("Codex MCP servers from config.toml are listed (agent:codex)", () => {
  const m = listCommands().find((c) => c.name === "cx-mcp");
  assert.ok(m, "codex mcp server discovered");
  assert.equal(m!.kind, "mcp");
  assert.equal(m!.agent, "codex");
});

test("Claude built-in commands are listed and pass through unexpanded", () => {
  const cr = listCommands().find((c) => c.name === "code-review");
  assert.ok(cr, "code-review listed");
  assert.equal(cr!.kind, "builtin");
  assert.equal(cr!.agent, "claude");
  assert.equal(expandCommand("/code-review", undefined, "claude"), null, "built-in passes through raw (Claude resolves it)");
});

test("expandCommand finds a /command on any line and keeps the rest as context", () => {
  const r = expandCommand("contexto antes\n/flow:discovery meu epico", undefined, "claude");
  assert.ok(r, "command on a later line is expanded");
  assert.match(r!.expanded, /Run discovery for: meu epico/);
  assert.match(r!.expanded, /contexto antes/, "preceding lines are preserved");
});

test("expandCommand finds a /command mid-line after whitespace", () => {
  const r = expandCommand("antes /cx-only argumento", undefined, "codex");
  assert.ok(r, "command in the middle of the line is expanded");
  assert.match(r!.expanded, /^antes Codex-only prompt for argumento here\.$/);
  assert.equal(expandCommand("C:/Workspace/app", undefined, "codex"), null, "Windows paths are not treated as slash commands");
});

test("expandCommand returns null for non-commands and unknown names", () => {
  assert.equal(expandCommand("just a normal message"), null);
  assert.equal(expandCommand("/nope-not-real args"), null);
  assert.equal(expandCommand("email me at a/b"), null);
});

test("Framework Jarvis skills and commands are discovered as agent:jarvis", () => {
  const all = listCommands();
  const skill = all.find((c) => c.name === "review" && c.agent === "jarvis");
  assert.ok(skill, "universal review skill discovered");
  assert.equal(skill!.kind, "skill");
  const plan = all.find((c) => c.name === "plan" && c.agent === "jarvis");
  assert.ok(plan, "universal plan command discovered");
  assert.equal(plan!.kind, "command");
});

test("a Jarvis universal command expands under ANY AI, including command-less adapters", () => {
  // works under Codex (a native command system) even though "plan" is not a Codex command
  assert.match(expandCommand("/plan the login flow", undefined, "codex")!.expanded, /Plan the work for the login flow/);
  // works under an adapter cmdAgentOf maps to null (no native command system)
  assert.match(expandCommand("/plan the login flow", undefined, null)!.expanded, /Plan the work for the login flow/);
});

test("a Jarvis skill INLINES its SKILL.md body (so an AI without the skill can still run it)", () => {
  const r = expandCommand("/plan x", undefined, null); // sanity: framework reachable under null adapter
  assert.ok(r);
  const s = expandCommand("/review the auth diff", undefined, "codex");
  assert.ok(s, "review resolves via the universal framework under Codex");
  assert.match(s!.expanded, /Framework Jarvis/, "identifies the framework source");
  assert.match(s!.expanded, /Review the diff carefully for the auth diff/, "the SKILL.md body is inlined and args substituted");
  assert.doesNotMatch(s!.expanded, /Use the "review" skill\./, "not the name-only native hint");
});

test("preference decides a native-vs-Jarvis homonym", () => {
  // "review" exists as a Claude builtin AND a Jarvis universal skill.
  // native → the builtin wins → passes through raw (expandCommand returns null).
  assert.equal(expandCommand("/review x", undefined, "claude", { preference: "native" }), null, "native prefers the Claude builtin (raw pass-through)");
  // jarvis → the universal skill wins → inlined body.
  const j = expandCommand("/review x", undefined, "claude", { preference: "jarvis" });
  assert.ok(j, "jarvis preference resolves the universal skill");
  assert.match(j!.expanded, /Review the diff carefully for x/);
  assert.equal(j!.source, "jarvis", "a origem usada volta no resultado (transparência)");
  // "ask" NÃO pode ser um "native" disfarçado: sem escolha explícita vale a versão do framework, que é
  // a que o usuário curou e a única que funciona em qualquer IA (o corpo vai inline no prompt).
  const a = expandCommand("/review x", undefined, "claude");
  assert.ok(a, "ask resolve o universal em vez de sombrear a skill importada");
  assert.match(a!.expanded, /Review the diff carefully for x/);
});

test("prefixo explícito de origem vence a preferência (o menu insere jarvis:/native:)", () => {
  const j = expandCommand("/jarvis:review x", undefined, "claude", { preference: "native" });
  assert.ok(j, "jarvis: força o universal mesmo com preferência native");
  assert.match(j!.expanded, /Review the diff carefully for x/);
  assert.equal(j!.source, "jarvis");
  // native: força o lado nativo — aqui o builtin do Claude, que passa cru (null)
  assert.equal(expandCommand("/native:review x", undefined, "claude", { preference: "jarvis" }), null, "native: força o builtin mesmo com preferência jarvis");
  // um prefixo sem correspondência não deve casar com outra coisa por engano
  assert.equal(expandCommand("/jarvis:cx-only x", undefined, "codex"), null, "jarvis:<nome que só existe nativo> não resolve");
});

test("comando/skill do framework que cita reference/… diz onde fica a raiz NESTA máquina", () => {
  // O conteúdo é publicado igual para todas as máquinas, então o caminho absoluto só pode vir na hora.
  const c = expandCommand("/audit the login", undefined, "codex")!;
  assert.match(c.expanded, /Read reference\/rules\/audit\.md, then audit the login\./);
  assert.ok(c.expanded.includes(`nesta máquina ficam em ${JF}`), "a raiz do framework vem na expansão");
  const s = expandCommand("/triage the outage", undefined, "claude")!;
  assert.match(s.expanded, /Follow reference\/checklists\/triage\.md for the outage\./);
  assert.ok(s.expanded.includes(`nesta máquina ficam em ${JF}`), "a skill inlinada também");
});

test("sem caminho do framework no corpo, e em comando nativo, nada é acrescentado", () => {
  assert.doesNotMatch(expandCommand("/plan x", undefined, "codex")!.expanded, /Framework Jarvis:/, "plan não cita arquivo do framework");
  const native = expandCommand("/proj x", undefined, "claude")!;
  assert.match(native.expanded, /under skills\/ of this repository for x/);
  assert.doesNotMatch(native.expanded, /Framework Jarvis:/, "skills/ de um comando nativo é a pasta do projeto");
});

test("corpo sem $ARGUMENTS ainda recebe o que foi digitado depois do comando", () => {
  const fw = expandCommand("/recap feat-0001-soma", undefined, "codex")!;
  assert.equal(fw.expanded, "Summarize where the feature stands.\n\nContexto: feat-0001-soma", "comando do framework");
  const nat = expandCommand("/standup only blockers", undefined, "claude")!;
  assert.equal(nat.expanded, "Write today's standup notes.\n\nContexto: only blockers", "comando nativo também");
  assert.equal(expandCommand("/recap", undefined, "codex")!.expanded, "Summarize where the feature stands.", "sem argumento, sem linha de contexto");
  const ph = expandCommand("/plan the login flow", undefined, "codex")!.expanded;
  assert.equal(ph, "Plan the work for the login flow across steps.", "com o marcador, o argumento entra só no lugar dele");
});

test.after(() => rmSync(HOME, { recursive: true, force: true }));
