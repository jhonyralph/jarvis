/**
 * Ponte MCP `jarvisassistant`: UMA porta para as ferramentas do dono que só existem na máquina do Hub
 * (e-mail hoje; leitura de tela depois), servida às IAs por turno.
 *
 * Mesmo desenho da ponte do browser — script stdio embutido como STRING, token que nasce e morre com o
 * turno, só loopback — com uma diferença: a lista de ferramentas vem do Hub, não do script. Assim uma
 * capacidade nova não vira mais um processo por turno, e uma capacidade desligada simplesmente não
 * aparece para a IA.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

export const ASSISTANT_MCP_SERVER = "jarvisassistant";
export interface AssistantToolsAccess { url: string; token: string }

export type AssistantToolContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
export interface AssistantToolResult { ok: boolean; content: AssistantToolContent[] }
export interface AssistantToolDef { name: string; description: string; inputSchema: Record<string, unknown> }
/** O turno que está chamando. `signal` aborta quando o turno termina ou a ponte cai. */
export interface AssistantTurn { sessionId: string; turnId: string; readOnly: boolean }
export interface AssistantToolProvider {
  /** Ferramentas oferecidas a ESTE turno agora (vazio = capacidade desligada). */
  tools(turn: AssistantTurn): AssistantToolDef[];
  call(name: string, args: Record<string, unknown>, ctx: { turn: AssistantTurn; signal: AbortSignal }): Promise<AssistantToolResult>;
}

export const toolText = (text: string, ok = true): AssistantToolResult => ({ ok, content: [{ type: "text", text }] });

export class AssistantToolService {
  private readonly turns = new Map<string, { turn: AssistantTurn; controller: AbortController }>();
  /** `beforeCall` roda antes de cada chamada; se lançar, a ferramenta é recusada com a frase do erro. */
  constructor(private readonly providers: AssistantToolProvider[] = [], private readonly beforeCall?: (turn: AssistantTurn) => void) {}

  register(provider: AssistantToolProvider): void { this.providers.push(provider); }

  /** Abre a ponte do turno; `undefined` quando não há nada a oferecer (não gasta processo nem contexto). */
  openTurn(turn: AssistantTurn): string | undefined {
    if (!this.list(turn).length) return undefined;
    const token = randomBytes(24).toString("base64url");
    this.turns.set(token, { turn, controller: new AbortController() });
    return token;
  }
  closeTurn(token: string | undefined): void {
    const open = token ? this.turns.get(token) : undefined;
    if (!open) return;
    this.turns.delete(token!);
    open.controller.abort();
  }
  hasToken(token: string): boolean { return this.turns.has(token); }

  private list(turn: AssistantTurn): AssistantToolDef[] { return this.providers.flatMap((p) => p.tools(turn)); }
  listTools(token: string): AssistantToolDef[] { const open = this.turns.get(token); return open ? this.list(open.turn) : []; }

  async call(token: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<AssistantToolResult> {
    const open = this.turns.get(token);
    if (!open) return toolText("o turno desta ponte já terminou", false);
    // Só o que está sendo oferecido AGORA: desligar a capacidade no meio do turno vale na hora.
    const provider = this.providers.find((p) => p.tools(open.turn).some((t) => t.name === name));
    if (!provider) return toolText(`ferramenta indisponível: ${name.slice(0, 60)}`, false);
    try {
      this.beforeCall?.(open.turn);
      return await provider.call(name, args, { turn: open.turn, signal: signal ? AbortSignal.any([open.controller.signal, signal]) : open.controller.signal });
    } catch (e: any) { return toolText(String(e?.message ?? e).slice(0, 400), false); }
  }
}

const isLoopback = (ra: string): boolean => ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";

/** Atende a ponte: POST com `Authorization: Bearer <token do turno>` e `{op:"list"}` ou `{op:"call",tool,args}`. */
export function serveAssistantToolsHttp(svc: AssistantToolService, req: IncomingMessage, res: ServerResponse, extraHeaders: Record<string, string> = {}): void {
  const reply = (status: number, body: unknown): void => {
    try { res.writeHead(status, { ...extraHeaders, "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); } catch { /* a ponte já se foi */ }
  };
  if (req.method !== "POST") { reply(405, { ok: false, error: "método" }); return; }
  let body = "", tooBig = false;
  req.setEncoding("utf8");
  req.on("data", (chunk) => { body += chunk; if (body.length > 128 * 1024) { tooBig = true; req.destroy(); } });
  req.on("error", () => reply(400, { ok: false, error: "requisição inválida" }));
  req.on("end", () => {
    if (tooBig) { reply(413, { ok: false, error: "pedido grande demais" }); return; }
    if (!isLoopback(req.socket.remoteAddress || "")) { reply(401, { ok: false, error: "só loopback" }); return; }
    const auth = String(req.headers["authorization"] || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token || !svc.hasToken(token)) { reply(401, { ok: false, error: "o turno desta ponte já terminou (token inválido ou expirado)" }); return; }
    let d: any; try { d = JSON.parse(body || "{}"); } catch { reply(400, { ok: false, error: "JSON inválido" }); return; }
    if (d?.op === "list") { reply(200, { ok: true, tools: svc.listTools(token) }); return; }
    // A IA desistiu (turno cancelado, processo morto): quem espera confirmação precisa saber, senão um
    // "Aprovar" tardio executaria algo que ninguém mais está esperando.
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableEnded) gone.abort(); });
    const args = d?.args && typeof d.args === "object" && !Array.isArray(d.args) ? d.args : {};
    void svc.call(token, String(d?.tool || ""), args, gone.signal).then((r) => reply(200, r));
  });
}

/** Espera pela confirmação do dono dentro de uma chamada: a ponte e o Codex precisam aguentar mais. */
export const ASSISTANT_CONFIRM_TTL_MS = 10 * 60_000;
const BRIDGE_TIMEOUT_MS = ASSISTANT_CONFIRM_TTL_MS + 60_000;

// `node:http` e não `fetch`: o fetch do Node desiste sozinho aos 5 min sem cabeçalho de resposta, e a
// confirmação do dono pode levar 10.
export const ASSISTANT_BRIDGE_SCRIPT = `import { createInterface } from "node:readline";
import { request } from "node:http";
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const URL_ = process.env.JARVIS_ASSISTANT_URL;
const TOKEN = process.env.JARVIS_ASSISTANT_TOKEN;
function callJarvis(payload) {
  if (!URL_ || !TOKEN) return Promise.resolve({ ok: false, error: "ponte do Jarvis não configurada" });
  return new Promise((done) => {
    const body = JSON.stringify(payload);
    const req = request(URL_, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), "authorization": "Bearer " + TOKEN }, timeout: ${BRIDGE_TIMEOUT_MS} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { try { done(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { done({ ok: false, error: "Jarvis respondeu HTTP " + res.statusCode }); } });
      res.on("error", (e) => done({ ok: false, error: "ponte do Jarvis: " + e.message }));
    });
    req.on("timeout", () => req.destroy(new Error("sem resposta a tempo")));
    req.on("error", (e) => done({ ok: false, error: "ponte do Jarvis: " + e.message }));
    req.end(body);
  });
}
createInterface({ input: process.stdin }).on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  const { id, method, params } = m;
  if (method === "initialize") send({ jsonrpc: "2.0", id, result: { protocolVersion: (params && params.protocolVersion) || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "${ASSISTANT_MCP_SERVER}", version: "0.1.0" } } });
  else if (method === "notifications/initialized") { /* sem resposta */ }
  else if (method === "tools/list") callJarvis({ op: "list" }).then((r) => send({ jsonrpc: "2.0", id, result: { tools: (r && r.tools) || [] } }));
  else if (method === "tools/call") callJarvis({ op: "call", tool: String((params && params.name) || ""), args: (params && params.arguments) || {} }).then((r) => {
    const content = r && Array.isArray(r.content) && r.content.length ? r.content : [{ type: "text", text: String((r && r.error) || "falhou") }];
    send({ jsonrpc: "2.0", id, result: { content, isError: !(r && r.ok) } });
  });
  else if (method === "ping") send({ jsonrpc: "2.0", id, result: {} });
  else if (id !== undefined && id !== null) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
});
`;

/** Escreve a ponte (idempotente — upgrade regrava) e devolve o caminho. Best-effort como as outras. */
export function ensureAssistantBridge(dir = join(homedir(), ".jarvis")): string {
  const path = join(dir, "assistant-bridge.mjs");
  try {
    mkdirSync(dir, { recursive: true });
    let current = "";
    try { current = readFileSync(path, "utf8"); } catch { /* ainda não escrita */ }
    if (current !== ASSISTANT_BRIDGE_SCRIPT) writeFileSync(path, ASSISTANT_BRIDGE_SCRIPT);
  } catch { /* quem chama falha fechado na camada MCP */ }
  return path;
}

/** Entrada `mcpServers.jarvisassistant` do mcp-config do Claude Code. */
export function assistantBridgeMcpServer(access: AssistantToolsAccess, bridgePath = ensureAssistantBridge()): { command: string; args: string[]; env: Record<string, string> } {
  return { command: "node", args: [bridgePath.replace(/\\/g, "/")], env: { JARVIS_ASSISTANT_URL: access.url, JARVIS_ASSISTANT_TOKEN: access.token } };
}
export const CLAUDE_ASSISTANT_ALLOWED_TOOLS = "mcp__" + ASSISTANT_MCP_SERVER;

/** Codex: o mesmo servidor por `-c mcp_servers.*` (ver codexBrowserMcpArgs). Quem pede confirmação é o Hub. */
export function codexAssistantMcpArgs(access: AssistantToolsAccess, bridgePath = ensureAssistantBridge()): string[] {
  const s = ASSISTANT_MCP_SERVER, q = (v: string): string => JSON.stringify(v);
  return [
    "-c", `mcp_servers.${s}.command=${q("node")}`,
    "-c", `mcp_servers.${s}.args=[${q(bridgePath.replace(/\\/g, "/"))}]`,
    "-c", `mcp_servers.${s}.env.JARVIS_ASSISTANT_URL=${q(access.url)}`,
    "-c", `mcp_servers.${s}.env.JARVIS_ASSISTANT_TOKEN=${q(access.token)}`,
    "-c", `mcp_servers.${s}.tool_timeout_sec=${Math.ceil(BRIDGE_TIMEOUT_MS / 1000)}`,
    "-c", `mcp_servers.${s}.default_tools_approval_mode=${q("approve")}`,
  ];
}
