import test from "node:test";
import assert from "node:assert/strict";
import { describeFetchFailure, providerFetch } from "./providerFetch.js";

// O formato real do Node: TypeError("fetch failed") com o código do TLS/rede em `cause`.
const nodeFetchFailure = (code: string, message = code) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(message), { code }) });

test("certificado interceptado vira explicação de antivírus/proxy, com o código", () => {
  const text = describeFetchFailure(nodeFetchFailure("SELF_SIGNED_CERT_IN_CHAIN", "self-signed certificate in certificate chain"), "GPT-Live");
  assert.match(text, /^GPT-Live: certificado HTTPS recusado \(SELF_SIGNED_CERT_IN_CHAIN\)/);
  assert.match(text, /antivírus ou proxy/);
  assert.doesNotMatch(text, /fetch failed/);
});

test("código aninhado em mais de um nível de cause também é achado", () => {
  const deep = Object.assign(new TypeError("fetch failed"), { cause: new Error("wrapper", { cause: Object.assign(new Error("x"), { code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }) }) });
  assert.match(describeFetchFailure(deep, "Realtime"), /certificado HTTPS recusado \(UNABLE_TO_GET_ISSUER_CERT_LOCALLY\)/);
});

test("DNS, rede e timeout têm mensagens próprias", () => {
  assert.match(describeFetchFailure(nodeFetchFailure("ENOTFOUND"), "Realtime"), /resolver o endereço \(ENOTFOUND\)/);
  assert.match(describeFetchFailure(nodeFetchFailure("ECONNRESET"), "Realtime"), /falha de rede \(ECONNRESET\)/);
  const timeout = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
  assert.equal(describeFetchFailure(timeout, "OpenAI TTS"), "OpenAI TTS: sem resposta a tempo (timeout)");
});

test("causa desconhecida ainda mostra a mensagem da causa, não o genérico", () => {
  const text = describeFetchFailure(Object.assign(new TypeError("fetch failed"), { cause: new Error("algo estranho") }), "GPT-Live");
  assert.equal(text, "GPT-Live: falha de conexão: algo estranho");
});

test("providerFetch repassa a resposta HTTP (inclusive erro) e só traduz falha de transporte", async () => {
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("nope", { status: 401 })) as typeof fetch;
    const res = await providerFetch("GPT-Live", "https://example.invalid/x");
    assert.equal(res.status, 401);
    const original = nodeFetchFailure("SELF_SIGNED_CERT_IN_CHAIN");
    globalThis.fetch = (async () => { throw original; }) as typeof fetch;
    await assert.rejects(providerFetch("GPT-Live", "https://example.invalid/x"), (err: any) => {
      assert.match(err.message, /^GPT-Live: certificado HTTPS recusado/);
      assert.equal(err.cause, original, "a causa original fica preservada para diagnóstico");
      return true;
    });
  } finally {
    globalThis.fetch = previous;
  }
});
