import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantToolService, assistantBridgeMcpServer, codexAssistantMcpArgs, ensureAssistantBridge, serveAssistantToolsHttp, toolText, type AssistantToolProvider } from "./tool-bridge.js";

const turn = { sessionId: "s", turnId: "t", readOnly: false };
const echo = (over: Partial<AssistantToolProvider> = {}): AssistantToolProvider => ({
  tools: () => [{ name: "echo", description: "eco", inputSchema: { type: "object" } }],
  call: async (_n, args) => toolText("eco:" + String(args.v)), ...over,
});

test("sem ferramenta a oferecer não há token; token morre com o turno e desligar vale na hora", async () => {
  assert.equal(new AssistantToolService([echo({ tools: () => [] })]).openTurn(turn), undefined);
  let on = true;
  const svc = new AssistantToolService([echo({ tools: () => (on ? [{ name: "echo", description: "", inputSchema: {} }] : []) })]);
  const token = svc.openTurn(turn)!;
  assert.equal((await svc.call(token, "echo", { v: 1 })).ok, true);
  assert.equal((await svc.call(token, "outra", {})).ok, false);
  on = false;
  assert.equal((await svc.call(token, "echo", { v: 1 })).ok, false);
  on = true; svc.closeTurn(token);
  assert.equal((await svc.call(token, "echo", { v: 1 })).ok, false);
});

test("fim do turno aborta a chamada que estava esperando", async () => {
  const svc = new AssistantToolService([echo({ call: (_n, _a, { signal }) => new Promise((done) => signal.addEventListener("abort", () => done(toolText("abortou", false)))) })]);
  const token = svc.openTurn(turn)!;
  const pending = svc.call(token, "echo", {});
  svc.closeTurn(token);
  assert.deepEqual(await pending, toolText("abortou", false));
});

test("ponte real: lista e chama pelo stdio, e um token errado não lista nada", { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-assistant-"));
  const svc = new AssistantToolService([echo()]);
  const server = createServer((req, res) => serveAssistantToolsHttp(svc, req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const run = async (token: string): Promise<any[]> => {
    const def = assistantBridgeMcpServer({ url, token }, ensureAssistantBridge(dir));
    const child = spawn(process.execPath, def.args, { env: { ...process.env, ...def.env }, stdio: ["pipe", "pipe", "inherit"] });
    const out: any[] = [];
    const lines = createInterface({ input: child.stdout });
    const done = new Promise<void>((r) => lines.on("line", (l) => { out.push(JSON.parse(l)); if (out.length === 3) r(); }));
    for (const m of [{ id: 1, method: "initialize" }, { id: 2, method: "tools/list" }, { id: 3, method: "tools/call", params: { name: "echo", arguments: { v: "olá" } } }]) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
    await done; child.kill();
    return out.sort((a, b) => a.id - b.id);
  };
  try {
    const ok = await run(svc.openTurn(turn)!);
    assert.deepEqual(ok[1].result.tools.map((t: any) => t.name), ["echo"]);
    assert.deepEqual(ok[2].result, { content: [{ type: "text", text: "eco:olá" }], isError: false });
    const bad = await run("errado");
    assert.deepEqual(bad[1].result.tools, []);
    assert.equal(bad[2].result.isError, true);
  } finally { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("argumentos do Codex: token só no env do servidor e prazo maior que o da confirmação", () => {
  const args = codexAssistantMcpArgs({ url: "http://127.0.0.1:1/x", token: "tk" }, "C:\\a\\b.mjs");
  assert.ok(args.includes('mcp_servers.jarvisassistant.args=["C:/a/b.mjs"]'));
  assert.ok(args.includes("mcp_servers.jarvisassistant.tool_timeout_sec=660"));
  assert.equal(args.filter((a) => a.includes('"tk"')).length, 1);
});

test("a sessão que não pode receber dados do dono recusa a ferramenta antes de ela rodar", async () => {
  let ran = 0;
  const svc = new AssistantToolService([echo({ call: async () => { ran++; return toolText("dado do dono"); } })], (t) => { if (t.sessionId === "s") throw new Error("esta conversa é de outra pessoa"); });
  assert.deepEqual(await svc.call(svc.openTurn(turn)!, "echo", {}), toolText("esta conversa é de outra pessoa", false));
  assert.equal(ran, 0);
  assert.equal((await svc.call(svc.openTurn({ ...turn, sessionId: "outra" })!, "echo", {})).ok, true);
});
