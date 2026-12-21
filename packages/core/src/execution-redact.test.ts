import test from "node:test";
import assert from "node:assert/strict";
import { redactExecutionText, looksLikeCardNumber, registerRedactionValues, unregisterRedactionValue, clearRedactionValues, secretLikeEnvValues } from "./execution-redact.js";

test("execution redactor removes common credentials without erasing ordinary tool text", () => {
  const value = redactExecutionText("curl -H 'Authorization: Bearer abcdefghijklmnop' https://user:pass123@example.com TOKEN=super-secret-value npm test");
  assert.equal(value?.includes("abcdefghijklmnop"), false);
  assert.equal(value?.includes("pass123"), false);
  assert.equal(value?.includes("super-secret-value"), false);
  assert.match(value || "", /npm test/);
});

test("execution redactor removes private key blocks", () => {
  const value = redactExecutionText("x\n-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----\ny");
  assert.equal(value, "x\n[REDACTED_PRIVATE_KEY]\ny");
});

test("execution redactor removes GitHub tokens with their real underscore prefixes (issue #2)", () => {
  // O caso relatado: token puro dentro de JSON (o "TOKEN=" não casa por causa da aspa antes do ":").
  const json = redactExecutionText('{"access_token": "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"}');
  assert.equal(json, '{"access_token": "[REDACTED_TOKEN]"}');
  for (const token of [
    "gho_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", "ghu_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "ghs_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", "ghr_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGH",
    // Chave do Stripe montada na hora: escrita inteira, tem formato de chave real e o GitHub barra o push.
    ["sk", "live", "abcdefghijklmnopqrstuvwx"].join("_"), ["sk", "test", "abcdefghijklmnopqrstuvwx"].join("_"),
  ]) assert.equal(redactExecutionText(`echo ${token} done`), "echo [REDACTED_TOKEN] done", token);
  // Os separadores que já funcionavam continuam.
  assert.equal(redactExecutionText("key sk-ant-abcdefghijklmnop1234 xoxb-1234567890-abcdefghij"), "key [REDACTED_TOKEN] [REDACTED_TOKEN]");
  // Texto comum parecido não some.
  assert.equal(redactExecutionText("ghost_town task-runner gh_pr ghp_short"), "ghost_town task-runner gh_pr ghp_short");
});

test("execution redactor removes every private key kind, even when the output was cut (issue #2)", () => {
  for (const kind of ["ENCRYPTED PRIVATE KEY", "DSA PRIVATE KEY", "RSA PRIVATE KEY", "PGP PRIVATE KEY BLOCK"]) {
    assert.equal(redactExecutionText(`x\n-----BEGIN ${kind}-----\nMIIsecret\n-----END ${kind}-----\ny`), "x\n[REDACTED_PRIVATE_KEY]\ny", kind);
  }
  assert.equal(redactExecutionText("a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk...(cortado)"), "a\n[REDACTED_PRIVATE_KEY]", "sem END: esconde até o fim");
  assert.equal(redactExecutionText("-----BEGIN PUBLIC KEY-----\nMIIpublic\n-----END PUBLIC KEY-----"), "-----BEGIN PUBLIC KEY-----\nMIIpublic\n-----END PUBLIC KEY-----", "chave pública fica");
});

// Formatos trazidos do teardown do OpenUltron (2026-12-21). Os "tokens" são montados na hora: escritos
// inteiros, o GitHub barra o push por parecerem chaves reais.
test("execution redactor hides JWT, Google, Telegram and NVIDIA keys", () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join(".");
  const google = ["AI", "za", "SyA1234567890abcdefghijklmnopqrstuv"].join("");
  const telegram = ["123456789", ":AA", "Hdqfg1234567890abcdefghijklmnopqr"].join("");
  const nvidia = ["nv", "api-", "abcdefghijklmnopqrstuvwxyz0123"].join("");
  assert.equal(redactExecutionText(`auth ${jwt} ok`), "auth [REDACTED_JWT] ok");
  assert.equal(redactExecutionText(`key=${google}`), "key=[REDACTED_TOKEN]");
  assert.equal(redactExecutionText(`bot ${telegram} on`), "bot [REDACTED_TOKEN] on");
  assert.equal(redactExecutionText(`use ${nvidia}`), "use [REDACTED_TOKEN]");
});

test("execution redactor hides labeled passwords and one-time codes, but not ordinary text", () => {
  assert.equal(redactExecutionText("senha: hunter22 ok"), "senha: [REDACTED] ok");
  assert.equal(redactExecutionText('{"password": "s3cr3t-value"}'), '{"password": "[REDACTED]"}');
  assert.equal(redactExecutionText("Seu código de verificação é 482913."), "Seu código de verificação é [REDACTED_CODE].");
  assert.equal(redactExecutionText("Your OTP is 5521"), "Your OTP is [REDACTED_CODE]");
  assert.equal(redactExecutionText("PIN do cartão: 1234"), "PIN do cartão: [REDACTED_CODE]");
  // Falso positivo que NÃO pode acontecer: "código" de programação, status HTTP, erro de validação.
  assert.equal(redactExecutionText("o código 200 voltou; linha 42 do código"), "o código 200 voltou; linha 42 do código");
  assert.equal(redactExecutionText("error: password is required"), "error: password is required");
  assert.equal(redactExecutionText("pinned 2 items, spinner 300ms"), "pinned 2 items, spinner 300ms");
});

test("execution redactor hides card numbers only when brand prefix and Luhn check agree", () => {
  assert.equal(looksLikeCardNumber("4111 1111 1111 1111"), true);
  assert.equal(looksLikeCardNumber("5555-5555-5555-4444"), true);
  assert.equal(looksLikeCardNumber("378282246310005"), true, "Amex");
  assert.equal(looksLikeCardNumber("4111 1111 1111 1112"), false, "Luhn falha");
  assert.equal(looksLikeCardNumber("1734800000000"), false, "timestamp em ms");
  assert.equal(looksLikeCardNumber("5511987654321"), false, "telefone +55 11");
  assert.equal(redactExecutionText("cartão 4111 1111 1111 1111 aprovado"), "cartão [REDACTED_CARD] aprovado");
  assert.equal(redactExecutionText("ts=1734800000000 id=1234567890123456789"), "ts=1734800000000 id=1234567890123456789");
});

test("execution redactor hides exact values of known secrets (vault/env), longest first", () => {
  clearRedactionValues();
  try {
    registerRedactionValues(["minha-senha-sem-rotulo", "curta", "minha-senha"]);
    assert.equal(redactExecutionText("colei minha-senha-sem-rotulo aqui"), "colei [REDACTED_SECRET] aqui");
    assert.equal(redactExecutionText("e minha-senha também"), "e [REDACTED_SECRET] também");
    assert.equal(redactExecutionText("curta fica"), "curta fica", "menos de 8 caracteres não entra");
    assert.equal(redactExecutionText("a.b(c)d* segue"), "a.b(c)d* segue", "valor com caractere de regex não vira padrão");
    unregisterRedactionValue("minha-senha");
    assert.equal(redactExecutionText("e minha-senha também"), "e minha-senha também");
  } finally { clearRedactionValues(); }
});

test("secretLikeEnvValues picks values whose NAME says secret (incl. secret ICS URL), skipping numbers, flags and paths", () => {
  const env = {
    OPENAI_API_KEY: "valor-da-chave-123", GITHUB_TOKEN: "token-de-teste-456", JARVIS_PUBLIC_URL: "https://hub.exemplo",
    JARVIS_TOKEN_TTL: "86400", SOME_SECRET: "on", PATH: "C:/Windows", CALENDAR_ICS: "https://x.example/private-abc.ics?token=1",
    PUBLIC_KEY_FILE: "/etc/chave.pub",
  } as NodeJS.ProcessEnv;
  assert.deepEqual(secretLikeEnvValues(env).sort(), ["https://x.example/private-abc.ics?token=1", "token-de-teste-456", "valor-da-chave-123"]);
});
