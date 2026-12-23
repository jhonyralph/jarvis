import test from "node:test";
import assert from "node:assert/strict";
import { JarvisPluginMcpAdapter } from "./jarvis-plugin-mcp.js";
import { JarvisToolRegistry } from "./jarvis-tools.js";

test("adapter MCP só publica grants explícitos e bloqueia ação sem aprovação", async () => {
  const calls: string[] = [];
  const adapter = new JarvisPluginMcpAdapter("news-plugin", { callTool: async (name) => { calls.push(name); return { structuredContent: { ok: true } }; } }, [
    { name: "news_read", risk: "read", inputSchema: { type: "object" } },
    { name: "news_publish", risk: "consequential", inputSchema: { type: "object" } },
    { name: "hidden", risk: "read", inputSchema: { type: "object" }, enabled: false },
  ]);
  const registry = new JarvisToolRegistry();
  adapter.register(registry);
  assert.equal(adapter.descriptors().length, 2);
  const read = await adapter.execute("plugin_news_plugin_news_read", {});
  assert.equal(read.verified, true);
  await assert.rejects(() => adapter.execute("plugin_news_plugin_news_publish", {}), /confirmação/);
  assert.deepEqual(calls, ["news_read"]);
});

