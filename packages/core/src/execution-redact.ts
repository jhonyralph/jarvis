/** Best-effort secret scrubbing for the secondary execution journal/UI.
 * The canonical chat/transcript remains provider-owned; this prevents common credentials from
 * being duplicated into the global work graph, diagnostics and tool details. */
const RULES: RegExp[] = [
  /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  // Cada provedor tem o SEU separador: GitHub usa "_" (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_),
  // Stripe "sk_live_"/"sk_test_", OpenAI/Anthropic "sk-", Slack "xoxb-". A regra antiga exigia "-" em
  // todos, e token do GitHub fora de um "TOKEN=" passava inteiro (issue #2).
  /\b(?:sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  // Qualquer tipo de chave privada (ENCRYPTED, DSA, PGP… — não só RSA/EC/OPENSSH). Sem o END (saída
  // cortada no meio da chave), esconde até o fim do texto: melhor sumir o resto que vazar a chave.
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|[\s\S]*$)/g,
  /\b((?:[A-Z][A-Z0-9_]*_)?(?:TOKEN|API_KEY|SECRET|PASSWORD|PASSWD|CREDENTIALS?)\s*[:=]\s*)['"]?[^\s'";,]{6,}['"]?/gi,
  /(https?:\/\/[^\s/:@]+:)[^\s/@]+(@)/gi,
];

// Formatos que o OpenUltron também esconde (teardown 2026-12-21, `ultron_safety.py`): JWT, chave do
// Google (AIza…), token de bot do Telegram, chave da NVIDIA. Prefixos fixos → quase sem falso positivo.
const MORE_TOKENS: RegExp[] = [
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g,
  /\bnvapi-[A-Za-z0-9_-]{20,}/g,
];
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
// "senha: hunter22", "password=abc123", "\"password\": \"x...\"". Só com ":" ou "=" — "password is
// required" (mensagem de erro comum em saída de ferramenta) não é segredo.
const LABELED_PASSWORD = /\b(senha|password|passcode|passwd|pwd)(["']?\s*[:=]\s*)(["']?)([^\s"',;]{4,})/gi;
// Código de uso único / PIN / CVV: o rótulo, até 25 caracteres sem dígito, e 3–8 dígitos. "código"
// sozinho NÃO conta (em pt-BR é "code" de programação: "código 200"); precisa do complemento.
const ONE_TIME_CODE = /\b(otp|pin|cvv|cvc|2fa|one[- ]time (?:code|password)|verification code|security code|c[óo]digo (?:de )?(?:verifica[çc][ãa]o|seguran[çc]a|acesso|confirma[çc][ãa]o))\b([^\d\n]{0,25}?)(\d{3,8})\b/gi;
const CARD_CANDIDATE = /\b(?:\d[ -]?){12,18}\d\b/g;

/** Número de cartão plausível: prefixo/tamanho de bandeira conhecida + dígito verificador (Luhn). */
export function looksLikeCardNumber(raw: string): boolean {
  const d = raw.replace(/[ -]/g, "");
  if (!/^\d{13,19}$/.test(d)) return false;
  const len = d.length, two = Number(d.slice(0, 2)), four = Number(d.slice(0, 4));
  const brandOk =
    (d[0] === "4" && (len === 13 || len === 16 || len === 19)) || // Visa
    (two >= 51 && two <= 55 && len === 16) || (four >= 2221 && four <= 2720 && len === 16) || // Mastercard
    ((two === 34 || two === 37) && len === 15) || // Amex
    ((two === 36 || two === 38 || two === 30) && len === 14) || // Diners
    (d[0] === "6" && len >= 16 && len <= 19) || // Discover, Elo, Hipercard
    (d[0] === "5" && len === 16); // Elo/Hipercard com prefixo 5
  if (!brandOk) return false;
  let sum = 0, alt = false;
  for (let i = len - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

// Valores EXATOS de segredos conhecidos (cofre + variáveis do ambiente com nome de segredo). Pega o
// que nenhum padrão pega: senha sem rótulo, token de formato desconhecido, valor colado numa frase.
const MIN_KNOWN_LENGTH = 8;
const knownSecrets = new Set<string>();
let knownPattern: RegExp | null = null;
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function rebuildKnown(): void {
  const values = [...knownSecrets].sort((a, b) => b.length - a.length); // o mais longo primeiro
  knownPattern = values.length ? new RegExp(values.map(escapeRe).join("|"), "g") : null;
}
/** Passa a esconder estes valores onde aparecerem (≥ 8 caracteres; mais curtos dariam falso positivo). */
export function registerRedactionValues(values: Iterable<string | undefined>): void {
  let changed = false;
  for (const raw of values) {
    const v = String(raw ?? "").trim();
    if (v.length < MIN_KNOWN_LENGTH || knownSecrets.has(v)) continue;
    knownSecrets.add(v); changed = true;
  }
  if (changed) rebuildKnown();
}
export function unregisterRedactionValue(value: string | undefined): void {
  if (knownSecrets.delete(String(value ?? "").trim())) rebuildKnown();
}
/** Só para testes: esquece todos os valores registrados. */
export function clearRedactionValues(): void { knownSecrets.clear(); knownPattern = null; }

const SECRET_ENV_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_ICS)/i;
const NOT_SECRET_ENV_NAME = /(PUBLIC|_URL$|_HOST$|_PORT$|_PATH$|_DIR$|_FILE$|_MODE$|_TTL|_MS$|_DAYS$)/i;
/** Valores do ambiente cujo NOME diz que é segredo (OPENAI_API_KEY, *_TOKEN, *_ICS…). Número puro e liga/desliga ficam de fora. */
export function secretLikeEnvValues(env: NodeJS.ProcessEnv): string[] {
  const out: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value || !SECRET_ENV_NAME.test(name) || NOT_SECRET_ENV_NAME.test(name)) continue;
    const v = value.trim();
    if (v.length < MIN_KNOWN_LENGTH || /^\d+$/.test(v) || /^(on|off|true|false)$/i.test(v)) continue;
    out.push(v);
  }
  return out;
}

export function redactExecutionText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let out = value;
  out = out.replace(RULES[3], "[REDACTED_PRIVATE_KEY]");
  if (knownPattern) out = out.replace(knownPattern, "[REDACTED_SECRET]");
  out = out.replace(RULES[0], "$1[REDACTED]");
  out = out.replace(RULES[1], "[REDACTED_TOKEN]");
  out = out.replace(RULES[2], "[REDACTED_AWS_KEY]");
  for (const rule of MORE_TOKENS) out = out.replace(rule, "[REDACTED_TOKEN]");
  out = out.replace(JWT, "[REDACTED_JWT]");
  out = out.replace(RULES[4], "$1[REDACTED]");
  out = out.replace(RULES[5], "$1[REDACTED]$2");
  out = out.replace(LABELED_PASSWORD, "$1$2$3[REDACTED]");
  out = out.replace(ONE_TIME_CODE, "$1$2[REDACTED_CODE]");
  out = out.replace(CARD_CANDIDATE, (m) => (looksLikeCardNumber(m) ? "[REDACTED_CARD]" : m));
  return out;
}
