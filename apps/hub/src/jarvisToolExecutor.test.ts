import test from "node:test";
import assert from "node:assert/strict";
import { JarvisToolRegistry } from "@jarvis/core";
import type { JarvisToolCall } from "@jarvis/protocol";
import { JarvisToolExecutor } from "./jarvisToolExecutor.js";

const context = (confirmation?: { planId: string; requestId: string; actorId: string; conversationId: string; confirmedAt: number }) => ({ actorId: "owner", conversationId: "conversation", owner: true, capabilities: new Set(["project_catalog", "news", "session_dispatch"]), confirmation });
const call = (toolId: string, requestId = "request-1", arguments_: JarvisToolCall["arguments"] = { request: "demanda de teste" }): JarvisToolCall => ({ toolId, toolCallId: "call-1", requestId, arguments: arguments_ });

test("executor rejeita escrita sem confirmação e mantém idempotência", async () => {
  const registry = new JarvisToolRegistry();
  let calls = 0;
  const executor = new JarvisToolExecutor(registry, new Map([["jarvis_prepare_new_work", async () => { calls += 1; return { status: "completed", text: "preview", verified: true, data: {} }; }]]), () => 1_000);
  const first = await executor.execute(call("jarvis_prepare_new_work"), context());
  assert.equal(first.status, "completed");
  const duplicate = await executor.execute(call("jarvis_prepare_new_work"), context());
  assert.equal(duplicate.duplicate, true);
  assert.equal(calls, 1);
});

test("executor não aceita confirmação produzida apenas pelo modelo", async () => {
  const registry = new JarvisToolRegistry();
  const descriptor = registry.get("jarvis_prepare_session_message");
  assert.ok(descriptor);
  registry.register({ ...descriptor, id: "jarvis_write_test", title: "Teste", confirmation: "always", risk: "write" });
  const executor = new JarvisToolExecutor(registry, new Map([["jarvis_write_test", async () => ({ status: "completed", text: "não deveria", verified: true, data: {} })]]));
  const result = await executor.execute({ ...call("jarvis_write_test", "request-1", { sessionId: "session-1", message: "mensagem de teste" }), confirmed: true }, context());
  assert.equal(result.status, "rejected");
  assert.equal(result.error?.code, "confirmation_required");
});
