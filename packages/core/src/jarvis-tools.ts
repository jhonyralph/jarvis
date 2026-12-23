import type {
  JarvisToolAvailability,
  JarvisToolDescriptor,
  JarvisToolErrorCode,
  JarvisToolRisk,
  JsonObject,
} from "@jarvis/protocol";

function schema(properties: JsonObject, required: string[] = []): JsonObject {
  return { type: "object", additionalProperties: false, properties, required };
}

const stringField = (description: string, maxLength = 400): JsonObject => ({ type: "string", description, maxLength });
const actionFields = (): JsonObject => ({
  dispatchMode: { type: "string", enum: ["preview", "direct"], description: "Preview pede confirmação; direct só vale quando o usuário autorizou envio imediato." },
  agent: stringField("IA/agente para esta ação; omitido permite seleção automática"),
  model: stringField("Modelo para esta ação; omitido permite seleção automática"),
  effort: stringField("Esforço para esta ação; omitido permite seleção automática"),
});

function schemaError(schema: JsonObject, value: JsonObject, path = "argumentos"): string | undefined {
  if (schema.type !== "object" || value === null || typeof value !== "object" || Array.isArray(value)) return "os argumentos precisam ser um objeto";
  const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties) ? schema.properties as JsonObject : {};
  const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === "string") : [];
  for (const key of required) if (!(key in value)) return `${path}.${key} é obrigatório`;
  if (schema.additionalProperties === false) for (const key of Object.keys(value)) if (!(key in properties)) return `${path}.${key} não é aceito`;
  for (const [key, raw] of Object.entries(value)) {
    const definition = properties[key];
    if (!definition || typeof definition !== "object" || Array.isArray(definition)) continue;
    const type = definition.type;
    if (type === "string" && typeof raw !== "string") return `${path}.${key} precisa ser texto`;
    if (type === "integer" && (!Number.isInteger(raw) || typeof raw !== "number")) return `${path}.${key} precisa ser inteiro`;
    if (type === "number" && (typeof raw !== "number" || !Number.isFinite(raw))) return `${path}.${key} precisa ser número`;
    if (type === "boolean" && typeof raw !== "boolean") return `${path}.${key} precisa ser booleano`;
    if (type === "object" && (raw === null || typeof raw !== "object" || Array.isArray(raw))) return `${path}.${key} precisa ser objeto`;
    if (type === "array" && !Array.isArray(raw)) return `${path}.${key} precisa ser lista`;
    if (Array.isArray(definition.enum) && !definition.enum.includes(raw)) return `${path}.${key} tem um valor não permitido`;
    if (typeof raw === "string" && typeof definition.maxLength === "number" && raw.length > definition.maxLength) return `${path}.${key} excede o limite`;
    if (typeof raw === "number" && typeof definition.minimum === "number" && raw < definition.minimum) return `${path}.${key} está abaixo do mínimo`;
    if (typeof raw === "number" && typeof definition.maximum === "number" && raw > definition.maximum) return `${path}.${key} está acima do máximo`;
  }
  return undefined;
}

function descriptor(input: Omit<JarvisToolDescriptor, "availability"> & { availability?: JarvisToolAvailability }): JarvisToolDescriptor {
  return { availability: "enabled", ...input };
}

export function builtInJarvisToolDescriptors(): JarvisToolDescriptor[] {
  return [
    descriptor({
      id: "jarvis_capabilities", version: "1", title: "Capacidades do Jarvis",
      description: "Lista apenas as funcionalidades instaladas e habilitadas no contexto atual.",
      inputSchema: schema({}, []), outputSchema: schema({ tools: { type: "array" } }), risk: "read", executor: "hub",
      requiredCapabilities: [], confirmation: "never", ownerOnly: false, idempotent: true, maxOutputChars: 8_000,
    }),
    descriptor({
      id: "jarvis_project_status", version: "1", title: "Status de projeto",
      description: "Resolve uma organização e projeto e retorna status verificável, Runner e sessões recentes.",
      inputSchema: schema({ organization: stringField("Organização ou namespace"), workspace: stringField("Workspace lógico"), project: stringField("Projeto ou repositório"), cwd: stringField("Pasta do projeto") }),
      outputSchema: schema({ state: { type: "string" }, project: { type: "object" }, sessions: { type: "array" }, warnings: { type: "array" } }),
      risk: "read", executor: "hub", requiredCapabilities: ["project_catalog"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 12_000,
    }),
    descriptor({
      id: "jarvis_session_digest", version: "1", title: "Resumo de sessões",
      description: "Retorna no máximo as três sessões mais recentes de um projeto, usando metadados limitados.",
      inputSchema: schema({ organization: stringField("Organização"), workspace: stringField("Workspace lógico"), project: stringField("Projeto"), cwd: stringField("Pasta do projeto"), limit: { type: "integer", minimum: 1, maximum: 3 } }),
      outputSchema: schema({ sessions: { type: "array" }, warnings: { type: "array" } }), risk: "read", executor: "hub",
      requiredCapabilities: ["project_catalog"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 12_000,
    }),
    // Leitura livre (2026-12-20): achar sessões por assunto/projeto/posição em todas as máquinas, ler o
    // conteúdo de uma sessão e ler arquivos de projeto. Tudo só leitura; escrever continua nos prepare_*.
    descriptor({
      id: "jarvis_session_search", version: "1", title: "Buscar sessões",
      description: "Procura sessões de trabalho em todas as máquinas: por assunto (query, busca no conteúdo inteiro), por projeto (nome aproximado é aceito) e por posição (position=1 a mais recente, 2 a penúltima). Sem query, lista as sessões do projeto da mais recente para a mais antiga.",
      inputSchema: schema({ query: stringField("Palavras para procurar no título e no conteúdo das sessões", 200), project: stringField("Projeto ou repositório (nome aproximado é aceito)"), organization: stringField("Organização"), cwd: stringField("Pasta do projeto", 1_000), runnerId: stringField("Máquina", 200), agent: stringField("IA da sessão (ex.: claude-code, codex)", 40), days: { type: "integer", minimum: 1, maximum: 3650, description: "Só sessões dos últimos N dias" }, position: { type: "integer", minimum: 1, maximum: 50, description: "1 = mais recente, 2 = penúltima..." }, limit: { type: "integer", minimum: 1, maximum: 10 } }),
      outputSchema: schema({ sessions: { type: "array" }, project: { type: "object" }, warnings: { type: "array" } }), risk: "read", executor: "hub",
      requiredCapabilities: ["session_history"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 12_000,
    }),
    descriptor({
      id: "jarvis_session_read", version: "1", title: "Ler sessão",
      description: "Lê as mensagens de uma sessão (de qualquer máquina). Com focus, traz os trechos em volta das palavras; sem focus, as mensagens mais recentes. Use o id e a máquina devolvidos por jarvis_session_search.",
      inputSchema: schema({ sessionId: stringField("Id da sessão", 200), runnerId: stringField("Máquina da sessão", 200), focus: stringField("Palavras para localizar os trechos relevantes", 200), maxChars: { type: "integer", minimum: 500, maximum: 12_000 } }, ["sessionId"]),
      outputSchema: schema({ session: { type: "object" }, messages: { type: "array" }, truncated: { type: "boolean" } }), risk: "read", executor: "hub",
      requiredCapabilities: ["session_history"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 14_000,
    }),
    descriptor({
      id: "jarvis_file_read", version: "1", title: "Ler arquivo",
      description: "Lê um arquivo de texto (ex.: um prompt, um README, uma especificação). Neste computador vale qualquer pasta fora das de sistema e de credenciais; em outra máquina, só as pastas de projeto. Caminho relativo vale contra a pasta do projeto ou a última pasta usada na conversa. Arquivos de segredo (.env, chaves, credenciais) são recusados.",
      inputSchema: schema({ path: stringField("Caminho do arquivo (absoluto ou relativo à pasta do projeto)", 1_000), project: stringField("Projeto dono da pasta"), runnerId: stringField("Máquina", 200), cwd: stringField("Pasta base para caminho relativo", 1_000), maxChars: { type: "integer", minimum: 500, maximum: 20_000 } }, ["path"]),
      outputSchema: schema({ path: { type: "string" }, content: { type: "string" }, truncated: { type: "boolean" } }), risk: "read", executor: "hub",
      requiredCapabilities: ["file_read"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 22_000,
    }),
    descriptor({
      id: "jarvis_folder_list", version: "1", title: "Listar pasta",
      description: "Lista o que há numa pasta deste computador (subpastas e arquivos, com tamanho e data). Caminho relativo vale contra a pasta do projeto ou a última pasta usada na conversa; \"..\" sobe uma pasta. Pastas de sistema e de credenciais são recusadas.",
      inputSchema: schema({ path: stringField("Pasta (absoluta ou relativa)", 1_000), project: stringField("Projeto cuja pasta serve de base"), limit: { type: "integer", minimum: 1, maximum: 300 } }, ["path"]),
      outputSchema: schema({ path: { type: "string" }, entries: { type: "array" }, truncated: { type: "boolean" } }), risk: "read", executor: "hub",
      requiredCapabilities: ["file_read"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 12_000,
    }),
    descriptor({
      id: "jarvis_file_write", version: "1", title: "Criar arquivo",
      description: "Cria um arquivo .md ou .txt neste computador (ex.: o resumo de uma conversa, notas, um relatório). Nunca sobrescreve: se o nome já existe, grava como nome-2.md. Sem pasta, usa a pasta da sessão em uso. Pastas de sistema e de credenciais são recusadas.",
      inputSchema: schema({ path: stringField("Pasta ou caminho completo do arquivo", 1_000), name: stringField("Nome do arquivo (.md ou .txt)", 160), content: stringField("Conteúdo do arquivo", 200_000), project: stringField("Projeto cuja pasta serve de base") }, ["content"]),
      outputSchema: schema({ path: { type: "string" }, bytes: { type: "integer" } }), risk: "write", executor: "hub",
      requiredCapabilities: ["file_write"], confirmation: "never", ownerOnly: true, idempotent: false, maxOutputChars: 2_000,
    }),
    descriptor({
      id: "jarvis_news_digest", version: "1", title: "Resumo de notícias",
      description: "Retorna notícias coletadas pelo serviço do Jarvis, com fontes e horário de atualização.",
      inputSchema: schema({ topic: stringField("Tema das notícias"), date: { type: "string", description: "Data YYYY-MM-DD opcional" }, limit: { type: "integer", minimum: 1, maximum: 8 } }),
      outputSchema: schema({ reports: { type: "array" }, sources: { type: "array" }, warnings: { type: "array" } }), risk: "external", executor: "service",
      requiredCapabilities: ["news"], confirmation: "never", ownerOnly: true, idempotent: true, maxOutputChars: 16_000,
    }),
    descriptor({
      id: "jarvis_prepare_new_work", version: "1", title: "Preparar nova demanda",
      description: "Prepara uma nova demanda. Por padrão mostra um preview; envio direto só é permitido quando o usuário o pediu explicitamente. Pode escolher IA, modelo e esforço.",
      inputSchema: schema({ organization: stringField("Organização"), workspace: stringField("Workspace lógico"), project: stringField("Projeto"), cwd: stringField("Pasta"), request: stringField("Demanda", 2_000), runnerId: stringField("Runner"), ...actionFields() }, ["request"]),
      outputSchema: schema({ planId: { type: "string" }, preview: { type: "object" }, state: { type: "string" } }), risk: "write", executor: "hub",
      requiredCapabilities: ["project_catalog", "session_dispatch"], confirmation: "always", ownerOnly: true, idempotent: true, maxOutputChars: 8_000,
    }),
    descriptor({
      id: "jarvis_prepare_session_message", version: "1", title: "Preparar mensagem para sessão",
      description: "Prepara uma mensagem para uma sessão existente. Mantém a IA, modelo e esforço da sessão quando ela já começou; pode escolher esses valores apenas para uma sessão nova.",
      inputSchema: schema({ organization: stringField("Organização"), workspace: stringField("Workspace lógico"), project: stringField("Projeto"), sessionId: stringField("Sessão"), message: stringField("Mensagem", 2_000), ...actionFields() }, ["sessionId", "message"]),
      outputSchema: schema({ planId: { type: "string" }, preview: { type: "object" }, state: { type: "string" } }), risk: "write", executor: "hub",
      requiredCapabilities: ["session_dispatch"], confirmation: "always", ownerOnly: true, idempotent: true, maxOutputChars: 8_000,
    }),
    descriptor({
      id: "jarvis_research", version: "1", title: "Pesquisa isolada",
      description: "Cria uma sessão separada, somente para pesquisar e responder perguntas sobre assuntos gerais. Não altera projetos nem a sessão ativa.",
      inputSchema: schema({ topic: stringField("Tema da pesquisa", 400), question: stringField("Pergunta completa", 2_000), runnerId: stringField("Runner opcional"), cwd: stringField("Pasta opcional"), ...actionFields() }, ["topic"]),
      outputSchema: schema({ planId: { type: "string" }, sessionId: { type: "string" }, state: { type: "string" }, sources: { type: "array" } }), risk: "external", executor: "hub",
      requiredCapabilities: ["session_dispatch"], confirmation: "always", ownerOnly: true, idempotent: true, maxOutputChars: 10_000,
    }),
  ];
}

export class JarvisToolRegistry {
  private readonly tools = new Map<string, JarvisToolDescriptor>();

  constructor(initial: JarvisToolDescriptor[] = builtInJarvisToolDescriptors()) {
    for (const item of initial) this.register(item);
  }

  register(tool: JarvisToolDescriptor): void {
    if (!/^[a-z][a-z0-9_]{2,80}$/.test(tool.id)) throw new Error("id de ferramenta inválido");
    if (!tool.version || !tool.title || !tool.description) throw new Error(`descriptor incompleto: ${tool.id}`);
    if (tool.ownerOnly !== true && tool.risk !== "read") throw new Error(`tool de escrita precisa ser owner-only: ${tool.id}`);
    this.tools.set(tool.id, { ...tool, requiredCapabilities: [...tool.requiredCapabilities] });
  }

  get(id: string): JarvisToolDescriptor | undefined {
    const found = this.tools.get(id);
    return found ? { ...found, requiredCapabilities: [...found.requiredCapabilities] } : undefined;
  }

  list(options: { allowedIds?: string[]; includeDisabled?: boolean } = {}): JarvisToolDescriptor[] {
    const allowed = options.allowedIds ? new Set(options.allowedIds) : undefined;
    return [...this.tools.values()]
      .filter((item) => (!allowed || allowed.has(item.id)) && (options.includeDisabled || item.availability === "enabled"))
      .map((item) => ({ ...item, requiredCapabilities: [...item.requiredCapabilities] }));
  }

  has(id: string): boolean { return this.tools.has(id); }

  /** Central policy check used by the Hub before an executor sees arguments. */
  validate(id: string, args: JsonObject): { ok: true; tool: JarvisToolDescriptor } | { ok: false; code: JarvisToolErrorCode; message: string } {
    const tool = this.tools.get(id);
    if (!tool) return { ok: false, code: "tool_not_found", message: "A capacidade solicitada não está instalada." };
    if (tool.availability === "disabled") return { ok: false, code: "tool_disabled", message: "A capacidade está desativada neste Hub." };
    if (!args || typeof args !== "object" || Array.isArray(args)) return { ok: false, code: "invalid_arguments", message: "Os argumentos da capacidade são inválidos." };
    const max = tool.maxInputChars || 8_000;
    if (JSON.stringify(args).length > max) return { ok: false, code: "invalid_arguments", message: "Os argumentos excedem o limite permitido." };
    const shapeError = schemaError(tool.inputSchema, args);
    if (shapeError) return { ok: false, code: "invalid_arguments", message: `Argumentos inválidos: ${shapeError}.` };
    return { ok: true, tool: { ...tool, requiredCapabilities: [...tool.requiredCapabilities] } };
  }

  risks(): Record<JarvisToolRisk, number> {
    const output: Record<JarvisToolRisk, number> = { read: 0, write: 0, external: 0, destructive: 0 };
    for (const tool of this.tools.values()) output[tool.risk] += 1;
    return output;
  }
}
