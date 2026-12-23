import test from "node:test";
import assert from "node:assert/strict";
import { confidentProjectMatch, fuzzyProjectMatches, projectNameScore } from "./projectFuzzy.js";
import { guardConversationFileRead, secretReason } from "./jarvisFileGuard.js";

const projects = ["orbita-ia-framework", "ia-framework", "jarvis", "cockpit-comercial", "agents-gateway", "Mirante"]
  .map((name) => ({ id: name, label: name, names: [name] }));

test("projeto aproximado: nome claro acerta, nome dividido entre dois vira pergunta", () => {
  assert.equal(confidentProjectMatch(fuzzyProjectMatches("orbita framework", projects))?.id, "orbita-ia-framework");
  assert.equal(confidentProjectMatch(fuzzyProjectMatches("coquepit comercial", projects))?.id, "cockpit-comercial");
  assert.equal(confidentProjectMatch(fuzzyProjectMatches("agente gateway", projects))?.id, "agents-gateway");
  assert.equal(confidentProjectMatch(fuzzyProjectMatches("Jarvis", projects))?.id, "jarvis");
  // Caso real de 2026-12-20: a transcrição fica perto de dois projetos → não escolhe sozinho.
  const ambiguous = fuzzyProjectMatches("Daily Altar AI Framework", projects);
  assert.equal(confidentProjectMatch(ambiguous), undefined);
  assert.deepEqual(ambiguous.map((item) => item.id).sort(), ["ia-framework", "orbita-ia-framework"]);
  assert.equal(fuzzyProjectMatches("receita de bolo", projects).length, 0);
  assert.equal(projectNameScore("", "jarvis"), 0);
});

test("leitura de arquivo pela conversa: só dentro de projeto, sem subir pasta e sem segredo", () => {
  const roots = ["C:\\Users\\Jonathan\\Workspace\\jarvis", "/srv/app"];
  assert.deepEqual(guardConversationFileRead("docs/prompt.md", roots, "C:\\Users\\Jonathan\\Workspace\\jarvis"), { ok: true, path: "C:\\Users\\Jonathan\\Workspace\\jarvis\\docs\\prompt.md" });
  assert.equal(guardConversationFileRead("c:/users/jonathan/workspace/JARVIS/README.md", roots).ok, true);
  assert.equal(guardConversationFileRead("/srv/app/src/main.ts", roots).ok, true);
  assert.equal(guardConversationFileRead("../../.ssh/id_rsa", roots, "C:\\Users\\Jonathan\\Workspace\\jarvis").ok, false);
  assert.equal(guardConversationFileRead("C:\\Users\\Jonathan\\Workspace\\jarvis-outro\\a.md", roots).ok, false);
  assert.equal(guardConversationFileRead("/srv/application/x.md", roots).ok, false);
  assert.equal(guardConversationFileRead("C:\\Users\\Jonathan\\Workspace\\jarvis\\.env", roots).ok, false);
  assert.equal(guardConversationFileRead("C:\\Users\\Jonathan\\Workspace\\jarvis\\.env.production", roots).ok, false);
  assert.equal(guardConversationFileRead("/srv/app/certs/server.key", roots).ok, false);
  assert.equal(guardConversationFileRead("relativo.md", roots).ok, false);
  // Sessão aberta na home não libera a máquina inteira.
  assert.equal(guardConversationFileRead("C:\\Users\\Jonathan\\notas.md", ["C:\\Users\\Jonathan"]).ok, false);
  assert.equal(guardConversationFileRead("/home/ana/x.md", ["/home/ana"]).ok, false);
  assert.match(secretReason("C:/Users/Jonathan/.jarvis/hub.env") || "", /credenciais|segredo/);
  assert.match(secretReason("/home/ana/.aws/config") || "", /credenciais/);
  assert.equal(secretReason("/srv/app/docs/PROMPT.md"), undefined);
});
