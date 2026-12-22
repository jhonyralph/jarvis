/**
 * `fetch` para provedores externos (OpenAI) com erro de rede LEGÍVEL.
 *
 * O `fetch` do Node falha com um genérico "fetch failed" e esconde a causa em `error.cause`
 * (às vezes aninhada). Em 2026-12-20 o GPT-Live mostrava só "fetch failed" porque o antivírus
 * (Kaspersky) interceptava o HTTPS com o certificado dele — o Windows confia nele, o Node não —
 * e nada na mensagem apontava para isso. Aqui a causa vira texto acionável.
 */

const CERT_CODES = new Set([
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_UNTRUSTED",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const NET_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET"]);

/** Primeiro `code` encontrado na cadeia error → cause → cause… (limitada, sem laço infinito). */
function causeCode(error: unknown): string {
  let current: any = error;
  for (let depth = 0; current && depth < 5; depth++) {
    if (typeof current.code === "string" && current.code) return current.code;
    current = current.cause;
  }
  return "";
}

/** Explica uma falha de transporte (sem resposta HTTP) ao falar com `provider`. */
export function describeFetchFailure(error: unknown, provider: string): string {
  const err = error as any;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return `${provider}: sem resposta a tempo (timeout)`;
  const code = causeCode(error);
  if (CERT_CODES.has(code)) {
    return `${provider}: certificado HTTPS recusado (${code}) — um antivírus ou proxy está interceptando a conexão; libere o domínio do provedor na verificação de conexões criptografadas do antivírus`;
  }
  if (DNS_CODES.has(code)) return `${provider}: não foi possível resolver o endereço (${code}) — verifique a internet/DNS do computador do Hub`;
  if (NET_CODES.has(code)) return `${provider}: falha de rede (${code}) — verifique a conexão do computador do Hub`;
  const detail = String(err?.cause?.message || err?.message || error || "falha desconhecida").slice(0, 200);
  return `${provider}: falha de conexão${code ? ` (${code})` : ""}: ${detail}`;
}

/** `fetch` que, numa falha de transporte, lança um Error com a causa legível (HTTP != 2xx segue com o chamador). */
export async function providerFetch(provider: string, input: string | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (error) {
    throw new Error(describeFetchFailure(error, provider), { cause: error });
  }
}
