/**
 * Gmail pelo login do Google (OAuth de aplicativo de computador): cliente PURO, sem disco e sem
 * segredo próprio. Quem guarda o token e decide quem pode chamar é o Hub (apps/hub/src/mail.ts).
 *
 * Só dois acessos são pedidos: LER e ENVIAR. Não há marcar como lido, arquivar nem apagar — o escopo
 * de leitura do Google não permite alterar a caixa, então nem um defeito aqui conseguiria.
 */
import { createHash, randomBytes } from "node:crypto";

export const GMAIL_READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_SCOPES = [GMAIL_READ_SCOPE, GMAIL_SEND_SCOPE] as const;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const DEFAULT_TIMEOUT_MS = 20_000;
/** Uma mensagem com anexo volta inteira no `format=full`; acima disto o texto não vale a memória. */
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;

export type GmailErrorCode =
  | "GMAIL_AUTH_EXPIRED"
  | "GMAIL_FORBIDDEN"
  | "GMAIL_NOT_FOUND"
  | "GMAIL_RATE_LIMITED"
  | "GMAIL_HTTP_ERROR"
  | "GMAIL_NETWORK_ERROR"
  | "GMAIL_TIMEOUT"
  | "GMAIL_RESPONSE_TOO_LARGE"
  | "GMAIL_INVALID_RESPONSE"
  | "GMAIL_INVALID_INPUT";

export class GmailError extends Error {
  override readonly name = "GmailError";
  constructor(readonly code: GmailErrorCode, message: string, readonly status?: number) { super(message); }
}

type Fetch = typeof fetch;

async function request(url: string, init: RequestInit, opts: { fetch?: Fetch; timeoutMs?: number; signal?: AbortSignal }): Promise<any> {
  const doFetch = opts.fetch || fetch;
  const timeout = AbortSignal.timeout(opts.timeoutMs || DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response, text: string;
  try {
    res = await doFetch(url, { ...init, signal, redirect: "error" });
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_RESPONSE_BYTES) throw new GmailError("GMAIL_RESPONSE_TOO_LARGE", "a resposta do Gmail é grande demais");
    text = await readBounded(res);
  } catch (e: any) {
    if (e instanceof GmailError) throw e;
    if (timeout.aborted) throw new GmailError("GMAIL_TIMEOUT", "o Google não respondeu a tempo");
    throw new GmailError("GMAIL_NETWORK_ERROR", "não consegui falar com o Google: " + String(e?.cause?.code || e?.message || e).slice(0, 160));
  }
  let body: any = undefined;
  if (text) { try { body = JSON.parse(text); } catch { if (res.ok) throw new GmailError("GMAIL_INVALID_RESPONSE", "resposta ilegível do Google", res.status); } }
  if (res.ok) return body ?? {};
  const detail = String(body?.error_description || body?.error?.message || body?.error || "").slice(0, 200);
  if (body?.error === "invalid_grant" || res.status === 401) throw new GmailError("GMAIL_AUTH_EXPIRED", "o login do Google venceu ou foi revogado — conecte de novo", res.status);
  if (res.status === 403) throw new GmailError("GMAIL_FORBIDDEN", "o Google recusou: " + (detail || "sem permissão"), 403);
  if (res.status === 404) throw new GmailError("GMAIL_NOT_FOUND", "mensagem não encontrada", 404);
  if (res.status === 429) throw new GmailError("GMAIL_RATE_LIMITED", "o Google pediu para esperar um pouco", 429);
  throw new GmailError("GMAIL_HTTP_ERROR", `o Google respondeu ${res.status}${detail ? ": " + detail : ""}`, res.status);
}

async function readBounded(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => {}); throw new GmailError("GMAIL_RESPONSE_TOO_LARGE", "a resposta do Gmail é grande demais"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// ================================================================================ login (OAuth)

export interface GoogleClientConfig { clientId: string; clientSecret?: string }

/**
 * Aceita o que o dono tem em mãos: o JSON baixado do console do Google ou os dois campos soltos.
 * Cliente do tipo "web" é recusado com a explicação — ele não aceita o retorno para 127.0.0.1 e o
 * erro do Google (`redirect_uri_mismatch`) não diz isso.
 */
export function parseGoogleClient(input: { json?: string; clientId?: string; clientSecret?: string }): GoogleClientConfig {
  let clientId = String(input.clientId || "").trim(), clientSecret = String(input.clientSecret || "").trim();
  if (input.json && input.json.trim()) {
    let raw: any;
    try { raw = JSON.parse(input.json); } catch { throw new GmailError("GMAIL_INVALID_INPUT", "o arquivo do Google não é um JSON válido"); }
    if (raw?.web) throw new GmailError("GMAIL_INVALID_INPUT", "este cliente é do tipo Web — crie um do tipo \"App para computador\"");
    if (!raw?.installed?.client_id) throw new GmailError("GMAIL_INVALID_INPUT", "o JSON não tem um cliente do tipo \"App para computador\"");
    clientId = String(raw.installed.client_id).trim(); clientSecret = String(raw.installed.client_secret || "").trim();
  }
  if (!/^[\w.-]{10,200}\.apps\.googleusercontent\.com$/.test(clientId)) throw new GmailError("GMAIL_INVALID_INPUT", "o ID do cliente deve terminar em .apps.googleusercontent.com");
  if (clientSecret && !/^[\x21-\x7e]{8,200}$/.test(clientSecret)) throw new GmailError("GMAIL_INVALID_INPUT", "a chave secreta do cliente tem caracteres inválidos");
  return { clientId, clientSecret: clientSecret || undefined };
}

export interface Pkce { verifier: string; challenge: string }
export function createPkce(): Pkce {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function buildGoogleAuthUrl(p: { clientId: string; redirectUri: string; state: string; challenge: string; loginHint?: string }): string {
  const url = new URL(AUTH_URL);
  const q: Record<string, string> = {
    client_id: p.clientId, redirect_uri: p.redirectUri, response_type: "code", scope: GMAIL_SCOPES.join(" "),
    code_challenge: p.challenge, code_challenge_method: "S256", state: p.state, access_type: "offline", prompt: "consent",
  };
  if (p.loginHint) q.login_hint = p.loginHint;
  for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
  return url.href;
}

/** Lê o retorno do Google: a URL inteira colada pelo dono ou a que chegou no 127.0.0.1. */
export function parseGoogleRedirect(raw: string, expectedState: string): string {
  let url: URL;
  try { url = new URL(String(raw || "").trim()); } catch { throw new GmailError("GMAIL_INVALID_INPUT", "cole o endereço inteiro que apareceu no navegador (começa com http://127.0.0.1)"); }
  const denied = url.searchParams.get("error");
  if (url.searchParams.get("state") !== expectedState) throw new GmailError("GMAIL_INVALID_INPUT", "este endereço é de outro pedido de login — comece de novo");
  if (denied) throw new GmailError("GMAIL_FORBIDDEN", denied === "access_denied" ? "o acesso foi recusado na tela do Google" : `o Google recusou o login (${denied.slice(0, 60)})`);
  const code = url.searchParams.get("code");
  if (!code) throw new GmailError("GMAIL_INVALID_INPUT", "o endereço não tem o código do Google");
  return code;
}

export interface GoogleTokens { accessToken: string; expiresAt: number; refreshToken?: string; scopes: string[] }

function tokensFrom(body: any, now: number): GoogleTokens {
  const accessToken = String(body?.access_token || "");
  if (!accessToken) throw new GmailError("GMAIL_INVALID_RESPONSE", "o Google não devolveu o token de acesso");
  const ttl = Number(body.expires_in);
  return {
    accessToken,
    // 60 s de folga: um token que vence no meio da chamada vira erro sem motivo aparente.
    expiresAt: now + Math.max(60, Number.isFinite(ttl) ? ttl : 3600) * 1000 - 60_000,
    refreshToken: body.refresh_token ? String(body.refresh_token) : undefined,
    scopes: String(body.scope || "").split(/\s+/).filter(Boolean),
  };
}

const form = (fields: Record<string, string | undefined>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(Object.entries(fields).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== "")).toString(),
});

export interface GmailCallOptions { fetch?: Fetch; timeoutMs?: number; signal?: AbortSignal; now?: () => number }

export async function exchangeGoogleCode(client: GoogleClientConfig, p: { code: string; verifier: string; redirectUri: string }, opts: GmailCallOptions = {}): Promise<GoogleTokens> {
  const body = await request(TOKEN_URL, form({ client_id: client.clientId, client_secret: client.clientSecret, code: p.code, code_verifier: p.verifier, redirect_uri: p.redirectUri, grant_type: "authorization_code" }), opts);
  return tokensFrom(body, (opts.now || Date.now)());
}
export async function refreshGoogleToken(client: GoogleClientConfig, refreshToken: string, opts: GmailCallOptions = {}): Promise<GoogleTokens> {
  const body = await request(TOKEN_URL, form({ client_id: client.clientId, client_secret: client.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }), opts);
  return tokensFrom(body, (opts.now || Date.now)());
}
export async function revokeGoogleToken(token: string, opts: GmailCallOptions = {}): Promise<void> {
  await request(REVOKE_URL, form({ token }), opts);
}

// ================================================================================ destinatários

/** Domínios que a IA inventa quando não sabe o endereço: os reservados (RFC 2606) e os de modelo. */
const FAKE_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost|exemplo\.com(\.br)?|(seu)?dominio\.com(\.br)?|yourdomain\.com|domain\.com|suaempresa\.com(\.br)?|yourcompany\.com)$/i;
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+)$/;
const SELF = /^(eu|mim|para mim|eu mesm[oa]|me|myself|a mí|yo)$/i;

/** Endereço pronto para o cabeçalho. `self` resolve "para mim" aqui, sem a IA precisar saber o e-mail. */
export function resolveRecipient(raw: unknown, self: string): string {
  const value = String(raw ?? "").trim();
  if (SELF.test(value)) return self;
  const address = /<([^<>]+)>\s*$/.exec(value)?.[1]?.trim() ?? value;
  const m = ADDRESS.exec(address);
  if (!m || /\.\.|^\.|\.@/.test(address)) throw new GmailError("GMAIL_INVALID_INPUT", `endereço inválido: "${value.slice(0, 80)}"`);
  if (FAKE_DOMAIN.test(m[1])) throw new GmailError("GMAIL_INVALID_INPUT", `"${address.slice(0, 80)}" é um endereço de exemplo — pergunte ao dono o endereço certo`);
  return address;
}

export const MAIL_MAX_RECIPIENTS = 10;
export const MAIL_MAX_SUBJECT = 300;
export const MAIL_MAX_BODY = 20_000;

// Largura zero, bidi, tags, preenchedores e controles: não aparecem no cartão de confirmação, mas chegariam
// ao destinatário (ou carregariam dado escondido). Ligadores de emoji e de escrita são tratados à parte.
const UNSEEN = /[\u0000-\u0008\u000e-\u001f\u007f-\u0084\u0086-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0d\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;
/**
 * O texto que sai é o que o dono vê ao aprovar: sem caractere invisível e sem vazio longo o bastante
 * para empurrar um trecho para fora da vista.
 */
export function visibleText(raw: unknown): string {
  return String(raw ?? "")
    .replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, "\n").replace(UNSEEN, "")
    // Ligador depois de letra latina não junta nada; em sequência também não: só serviria para esconder dado.
    .replace(/(?<=[\u0000-\u024f])[\u200c\u200d\ufe0e\ufe0f]+/g, "").replace(/([\u200c\u200d\ufe0e\ufe0f]{2})[\u200c\u200d\ufe0e\ufe0f]+/g, "$1")
    .replace(/\u2800/g, " ").replace(/[^\S\n]{21,}/g, " ".repeat(20))
    .split("\n").map((line) => line.trimEnd()).join("\n").replace(/\n{4,}/g, "\n\n\n").trim();
}

export interface MailDraft { to: string[]; cc: string[]; subject: string; body: string; inReplyTo?: string; references?: string; threadId?: string }

export function normalizeDraft(input: { to?: unknown; cc?: unknown; subject?: unknown; body?: unknown }, self: string): MailDraft {
  const list = (v: unknown): string[] => {
    const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : [];
    return [...new Set(items.map((i) => String(i ?? "").trim()).filter(Boolean).map((i) => resolveRecipient(i, self)))];
  };
  const to = list(input.to), cc = list(input.cc).filter((a) => !to.includes(a));
  if (!to.length) throw new GmailError("GMAIL_INVALID_INPUT", "falta o destinatário");
  if (to.length + cc.length > MAIL_MAX_RECIPIENTS) throw new GmailError("GMAIL_INVALID_INPUT", `no máximo ${MAIL_MAX_RECIPIENTS} destinatários por mensagem`);
  // Quebra de linha no assunto abriria um cabeçalho novo (injeção de Bcc).
  const subject = visibleText(input.subject).replace(/\s+/g, " ");
  const body = visibleText(input.body);
  if (!subject) throw new GmailError("GMAIL_INVALID_INPUT", "falta o assunto");
  if (subject.length > MAIL_MAX_SUBJECT) throw new GmailError("GMAIL_INVALID_INPUT", `assunto grande demais (máx. ${MAIL_MAX_SUBJECT})`);
  if (!body) throw new GmailError("GMAIL_INVALID_INPUT", "a mensagem está vazia");
  if (body.length > MAIL_MAX_BODY) throw new GmailError("GMAIL_INVALID_INPUT", `mensagem grande demais (máx. ${MAIL_MAX_BODY} caracteres)`);
  return { to, cc, subject, body };
}

function encodeHeader(value: string): string {
  // "=?…?=" escrito à mão seria decodificado na chegada: o destinatário leria outro assunto que não o aprovado.
  if (/^[\x20-\x7e]*$/.test(value) && !value.includes("=?")) return value;
  // RFC 2047: cada bloco ≤ 75 caracteres e nunca partindo um caractere no meio.
  const words: string[] = [];
  let chunk = "";
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 42) { words.push(chunk); chunk = ""; }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, "utf8").toString("base64")}?=`).join("\r\n ");
}

/** Mensagem RFC 2822 em base64url, o formato do `raw` da API. Só texto puro. */
export function buildRawMessage(draft: MailDraft, from: string): string {
  const header = (v: string): string => v.replace(/[\r\n]+/g, " ").trim();
  const lines = [
    `From: ${header(from)}`,
    `To: ${draft.to.map(header).join(", ")}`,
    ...(draft.cc.length ? [`Cc: ${draft.cc.map(header).join(", ")}`] : []),
    `Subject: ${encodeHeader(draft.subject)}`,
    ...(draft.inReplyTo ? [`In-Reply-To: ${header(draft.inReplyTo)}`, `References: ${header([draft.references, draft.inReplyTo].filter(Boolean).join(" "))}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(draft.body.replace(/\n/g, "\r\n"), "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n"),
  ];
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

// ================================================================================ leitura

export interface MailSummary { id: string; threadId: string; from: string; to: string; subject: string; date: number; snippet: string; unread: boolean }
export interface MailAttachment { name: string; type: string; size: number }
export interface MailMessage extends MailSummary { cc: string; replyTo?: string; messageId?: string; references?: string; text: string; attachments: MailAttachment[] }

function decodeWords(value: string): string {
  return value.replace(/(=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=)\s+(?==\?)/g, "$1").replace(/=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g, (whole, charset, enc, data) => {
    try {
      const bytes = enc.toUpperCase() === "B" ? Buffer.from(data, "base64")
        : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_: string, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
      return new TextDecoder(charset).decode(bytes);
    } catch { return whole; }
  });
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTML → texto legível. O que a página esconde do leitor (display:none, corpo 0) também não passa. */
export function htmlToText(html: string): string {
  return String(html || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|head|title|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(\w+)\b[^>]*style\s*=\s*("[^"]*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0|opacity\s*:\s*0(?![.\d]))[^"]*"|'[^']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0|opacity\s*:\s*0(?![.\d]))[^']*')[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|ul|ol|blockquote)\s*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec, hex, name) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? whole;
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    })
    .replace(/[ \t\u00a0]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function headerOf(part: any, name: string): string {
  const hit = (Array.isArray(part?.headers) ? part.headers : []).find((h: any) => String(h?.name || "").toLowerCase() === name);
  return hit ? decodeWords(String(hit.value || "")).replace(/\s+/g, " ").trim() : "";
}

function partText(part: any): string {
  const data = part?.body?.data;
  if (typeof data !== "string" || !data) return "";
  const bytes = Buffer.from(data, "base64url");
  const charset = /charset\s*=\s*"?([\w.:-]+)/i.exec(headerOf(part, "content-type"))?.[1] || "utf-8";
  try { return new TextDecoder(charset).decode(bytes); } catch { return bytes.toString("utf8"); }
}

function collect(part: any, out: { plain: string[]; html: string[]; attachments: MailAttachment[] }, depth = 0): void {
  if (!part || depth > 12) return;
  const type = String(part.mimeType || "").toLowerCase();
  if (part.filename) { out.attachments.push({ name: decodeWords(String(part.filename)).slice(0, 200), type, size: Number(part.body?.size) || 0 }); return; }
  if (type === "text/plain") out.plain.push(partText(part));
  else if (type === "text/html") out.html.push(partText(part));
  for (const child of Array.isArray(part.parts) ? part.parts : []) collect(child, out, depth + 1);
}

function summaryOf(raw: any): MailSummary {
  if (!raw || typeof raw.id !== "string") throw new GmailError("GMAIL_INVALID_RESPONSE", "mensagem ilegível do Gmail");
  const p = raw.payload;
  return {
    id: raw.id, threadId: String(raw.threadId || ""), from: headerOf(p, "from"), to: headerOf(p, "to"),
    subject: headerOf(p, "subject") || "(sem assunto)", date: Number(raw.internalDate) || 0,
    snippet: htmlToText(String(raw.snippet || "")), unread: Array.isArray(raw.labelIds) && raw.labelIds.includes("UNREAD"),
  };
}

export function decodeGmailMessage(raw: any): MailMessage {
  const out = { plain: [] as string[], html: [] as string[], attachments: [] as MailAttachment[] };
  collect(raw?.payload, out);
  const plain = out.plain.join("\n").replace(/\r\n?/g, "\n").trim();
  return {
    ...summaryOf(raw), cc: headerOf(raw.payload, "cc"), replyTo: headerOf(raw.payload, "reply-to") || undefined,
    messageId: headerOf(raw.payload, "message-id") || undefined, references: headerOf(raw.payload, "references") || undefined,
    text: plain || htmlToText(out.html.join("\n")), attachments: out.attachments,
  };
}

const MESSAGE_ID = /^[A-Za-z0-9_-]{6,64}$/;

export class GmailClient {
  constructor(private readonly opts: { accessToken: () => Promise<string>; fetch?: Fetch; timeoutMs?: number }) {}

  private async call(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<any> {
    const token = await this.opts.accessToken();
    return request(API + path, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } }, { fetch: this.opts.fetch, timeoutMs: this.opts.timeoutMs, signal });
  }

  async profile(signal?: AbortSignal): Promise<{ email: string }> {
    const email = String((await this.call("/profile", {}, signal))?.emailAddress || "");
    if (!email) throw new GmailError("GMAIL_INVALID_RESPONSE", "o Google não informou o endereço da conta");
    return { email };
  }

  /** Busca com a sintaxe do próprio Gmail (`from:`, `is:unread`, `newer_than:2d`…). */
  async search(query: string, max = 10, signal?: AbortSignal): Promise<MailSummary[]> {
    const q = new URLSearchParams({ maxResults: String(Math.min(25, Math.max(1, Math.trunc(max) || 10))) });
    if (query.trim()) q.set("q", query.trim().slice(0, 500));
    const list = await this.call(`/messages?${q}`, {}, signal);
    const ids: string[] = (Array.isArray(list?.messages) ? list.messages : []).map((m: any) => String(m?.id || "")).filter((id: string) => MESSAGE_ID.test(id));
    const meta = ["From", "To", "Subject"].map((h) => `metadataHeaders=${h}`).join("&");
    return Promise.all(ids.map(async (id) => summaryOf(await this.call(`/messages/${id}?format=metadata&${meta}`, {}, signal))));
  }

  async read(id: string, signal?: AbortSignal): Promise<MailMessage> {
    if (!MESSAGE_ID.test(id)) throw new GmailError("GMAIL_INVALID_INPUT", "id de mensagem inválido");
    return decodeGmailMessage(await this.call(`/messages/${id}?format=full`, {}, signal));
  }

  async send(draft: MailDraft, from: string, signal?: AbortSignal): Promise<{ id: string }> {
    const body = await this.call("/messages/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ raw: buildRawMessage(draft, from), ...(draft.threadId ? { threadId: draft.threadId } : {}) }) }, signal);
    return { id: String(body?.id || "") };
  }
}
