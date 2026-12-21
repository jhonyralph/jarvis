/**
 * Jarvis auth — device pairing by invite (decision 4a–4e in docs/multi-runner.md).
 *
 * Access to the Hub normally == a shell on the target machine (full-access is the default),
 * so auth is mandatory for any non-loopback access. Model:
 *  - per-DEVICE tokens (high-entropy random); only a SHA-256 hash is stored.
 *  - first run is UNCLAIMED: a one-time claim code (also stored hashed, plaintext
 *    written to ~/.jarvis/claim-code.txt) lets the first device become OWNER.
 *  - owner mints INVITES (role + allowed runners + TTL); a new device redeems one
 *    and gets its own token. No passwords.
 *  - roles: owner (all runners) / member (per-runner allowlist).
 *  - runner<->hub uses separate per-runner tokens (infra, not users).
 *
 * Storage: ~/.jarvis/auth.json (hashes only). Escape hatch: JARVIS_AUTH=off.
 */
import { randomBytes, createHash, timingSafeEqual, scryptSync } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, appendFileSync, statSync, renameSync, openSync, readSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { redactExecutionText, writeJsonAtomic } from "@jarvis/core";
import { lastAuditHash, signAuditEntry, verifyAuditLines, type AuditChainReport } from "./auditChain.js";

const HOME = process.env.JARVIS_HOME || homedir();
const DIR = join(HOME, ".jarvis");
const AUTH_FILE = join(DIR, "auth.json");
const CLAIM_FILE = join(DIR, "claim-code.txt");
const AUDIT_FILE = join(DIR, "audit.log");
const AUDIT_KEY_FILE = join(DIR, "audit.key");

// ---- audit (append-only attribution; see docs/multi-runner.md 4d) ----
// The log is append-only and best-effort (never blocks/throws). It rotates by size so a busy Hub
// can't grow it unbounded: at the cap the current file becomes audit.log.1 (exactly one previous
// generation kept) and a fresh audit.log starts. Size is checked every N appends, not per line.
const AUDIT_MAX = Math.max(0, Number(process.env.JARVIS_AUDIT_MAX_MB || 5)) * 1024 * 1024;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
function secureFile(path: string): void { try { if (existsSync(path)) chmodSync(path, PRIVATE_FILE_MODE); } catch { /* best effort */ } }
let auditSinceCheck = 0;
function rotateAuditIfBig(): void {
  if (!AUDIT_MAX || ++auditSinceCheck < 64) return;
  auditSinceCheck = 0;
  try {
    if (statSync(AUDIT_FILE).size <= AUDIT_MAX) return;
    try { rmSync(AUDIT_FILE + ".1", { force: true }); } catch { /* ignore */ } // renameSync won't overwrite on Windows
    renameSync(AUDIT_FILE, AUDIT_FILE + ".1");
  } catch { /* missing/busy — ignore */ }
}
// Corrente de assinaturas (auditChain.ts): cada linha assina a anterior com uma chave só desta
// máquina (audit.key, criada no primeiro uso). Sem chave, a linha sai sem assinatura, como antes.
let auditKey: Buffer | null | undefined;   // undefined = ainda não lida; null = indisponível
let auditPrev: string | undefined;         // assinatura da última linha gravada
function loadAuditKey(): Buffer | null {
  if (auditKey !== undefined) return auditKey;
  auditKey = null;
  try {
    if (!existsSync(AUDIT_KEY_FILE)) { try { writeFileSync(AUDIT_KEY_FILE, randomBytes(32).toString("hex"), { mode: PRIVATE_FILE_MODE, flag: "wx" }); } catch { /* criada por outro processo */ } }
    secureFile(AUDIT_KEY_FILE);
    const hex = readFileSync(AUDIT_KEY_FILE, "utf8").trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) auditKey = Buffer.from(hex, "hex");
  } catch { /* sem chave: o registro segue sem assinatura */ }
  return auditKey;
}
/** Últimos bytes de um arquivo (só o fim: o registro chega a 5 MB e isto roda no event loop). */
function fileTail(path: string, bytes = 65_536): string {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    if (!size) return "";
    const len = Math.min(size, bytes), buf = Buffer.alloc(len);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } catch { return ""; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ } }
}
function auditPrevHash(): string {
  if (auditPrev !== undefined) return auditPrev;
  const current = fileTail(AUDIT_FILE);
  // Arquivo atual vazio logo depois de uma rotação: a corrente continua da geração anterior.
  auditPrev = current.trim() ? lastAuditHash(current) : lastAuditHash(fileTail(AUDIT_FILE + ".1"));
  return auditPrev;
}
export function audit(event: string, info: { userId?: string | null; deviceId?: string | null; runnerId?: string | null; ip?: string; detail?: string } = {}): void {
  try {
    rotateAuditIfBig();
    // O detalhe às vezes traz o começo de uma mensagem do dono: segredos saem mascarados.
    const entry: Record<string, unknown> = { ts: Date.now(), event, ...info };
    if (typeof info.detail === "string") entry.detail = redactExecutionText(info.detail);
    const key = loadAuditKey();
    const signed = key ? signAuditEntry(entry, auditPrevHash(), key) : null;
    appendFileSync(AUDIT_FILE, (signed ? signed.line : JSON.stringify(entry)) + "\n", { mode: PRIVATE_FILE_MODE });
    if (signed) auditPrev = signed.h;
    secureFile(AUDIT_FILE);
  } catch { /* never block on audit */ }
}
/** Confere a corrente nas duas gerações do registro (sob demanda: lê até ~10 MB). */
export function verifyAudit(): AuditChainReport & { keyed: boolean } {
  const key = loadAuditKey();
  if (!key) return { ok: false, checked: 0, legacy: 0, keyed: false };
  const read = (f: string) => { try { return readFileSync(f, "utf8").split("\n"); } catch { return []; } };
  return { ...verifyAuditLines([...read(AUDIT_FILE + ".1"), ...read(AUDIT_FILE)], key), keyed: true };
}
export function readAudit(limit = 100): any[] {
  const read = (f: string) => { try { return readFileSync(f, "utf8").trim().split("\n").filter(Boolean); } catch { return []; } };
  // Span the rotated generation too, so a tail request right after a rotation isn't nearly empty.
  const lines = [...read(AUDIT_FILE + ".1"), ...read(AUDIT_FILE)];
  return lines.slice(-Math.max(1, Math.min(limit, 1000))).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
}
try { mkdirSync(DIR, { recursive: true, mode: PRIVATE_DIRECTORY_MODE }); chmodSync(DIR, PRIVATE_DIRECTORY_MODE); } catch { /* ignore */ }

export const AUTH_ENABLED = (process.env.JARVIS_AUTH || "on").toLowerCase() !== "off";
// Opt-in: auto-revoke a device token unused for this many days (0 = never expire).
const DEVICE_TTL_MS = Math.max(0, Number(process.env.JARVIS_DEVICE_TTL_DAYS || 0)) * 86400000;

export type Role = "owner" | "member";
export interface User { id: string; role: Role; name: string; createdAt: number; }
export interface Device { id: string; userId: string; label: string; tokenHash: string; createdAt: number; lastSeen: number; ip?: string; ua?: string; expiresAt?: number; }
export interface Invite { id: string; codeHash: string; label?: string; role: Role; runners: string[]; expiresAt: number; deviceTtlSec?: number; createdBy: string; createdAt: number; usedAt?: number; usedBy?: string; }
export interface RunnerToken { runnerId: string; label: string; tokenHash: string; createdAt: number; lastSeen: number; bound?: boolean; }
/** Dedicated credential for a machine-side voice listener. It cannot authenticate a browser or a Runner. */
export interface VoiceToken { id: string; label: string; tokenHash: string; createdAt: number; lastSeen: number; deviceId?: string; revokedAt?: number; }
export type VoiceTokenPublic = Omit<VoiceToken, "tokenHash">;
export interface VoiceTokenResult { token: string; tokenId: string; label: string; deviceId?: string; }
export interface VoiceTokenPrincipal { tokenId: string; label: string; deviceId?: string; }
interface AuthData {
  version: 1;
  claimed: boolean;
  pendingClaimHash?: string;
  users: User[];
  devices: Device[];
  invites: Invite[];
  runnerTokens: RunnerToken[];
  voiceTokens: VoiceToken[];
  grants: Record<string, string[]>; // userId -> allowed runnerIds (members only)
  passSalt?: string; // owner passphrase (2nd factor), scrypt
  passHash?: string;
}

function fresh(): AuthData {
  return { version: 1, claimed: false, users: [], devices: [], invites: [], runnerTokens: [], voiceTokens: [], grants: {} };
}
function load(): AuthData {
  try {
    const d = JSON.parse(readFileSync(AUTH_FILE, "utf8")) as AuthData;
    // tolerate older/partial files
    return { ...fresh(), ...d, voiceTokens: Array.isArray(d.voiceTokens) ? d.voiceTokens : [], grants: d.grants || {} };
  } catch { return fresh(); }
}
function save(d: AuthData): void { writeJsonAtomic(AUTH_FILE, d, { pretty: true }); secureFile(AUTH_FILE); secureFile(`${AUTH_FILE}.bak`); }

let data = load();

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const newToken = () => randomBytes(32).toString("base64url"); // ~43 chars
const newCode = () => randomBytes(18).toString("base64url"); // ~24 chars, human-pasteable
const newId = () => randomBytes(8).toString("hex");
/** Rótulo humano: uma linha, sem espaço duplicado, limitado. É o mesmo saneamento para convite,
 *  dispositivo e máquina — três lugares divergirem no limite é como um nome vira meia palavra num
 *  lugar e um parágrafo no outro. Vazio devolve o fallback (nunca um rótulo em branco na tela). */
export function cleanLabel(value: unknown, fallback = ""): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text ? text.slice(0, 40) : fallback;
}
function hashEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---- claim (first-run owner bootstrap) ----
export function isClaimed(): boolean { return data.claimed; }

/** Ensure a one-time claim code exists while unclaimed; returns the plaintext (for the log/file). */
export function ensureClaimCode(): string | null {
  if (data.claimed) return null;
  if (data.pendingClaimHash && existsSync(CLAIM_FILE)) {
    try { return readFileSync(CLAIM_FILE, "utf8").trim(); } catch { /* regen below */ }
  }
  const code = newCode();
  data.pendingClaimHash = sha(code);
  save(data);
  try { writeFileSync(CLAIM_FILE, code + "\n", { mode: PRIVATE_FILE_MODE }); secureFile(CLAIM_FILE); } catch { /* ignore */ }
  return code;
}

export interface AuthResult { token: string; user: { id: string; role: Role; name: string }; deviceId: string; }

/** Redeem the claim code to create the OWNER + first device. One-time. */
export function claim(code: string, label: string, meta?: { ip?: string; ua?: string }): AuthResult {
  if (data.claimed) throw new Error("já reivindicado");
  if (!data.pendingClaimHash || !hashEq(sha(code), data.pendingClaimHash)) throw new Error("código de claim inválido");
  const user: User = { id: newId(), role: "owner", name: "Owner", createdAt: Date.now() };
  const res = issueDevice(user, label, meta);
  data.claimed = true;
  data.pendingClaimHash = undefined;
  data.users.push(user);
  save(data);
  try { rmSync(CLAIM_FILE, { force: true }); } catch { /* ignore */ }
  audit("claim", { userId: user.id, deviceId: res.deviceId, ip: meta?.ip, detail: `owner "${label}"` });
  return res;
}

// ---- invites (owner shares access) ----
export function mintInvite(byUserId: string, opts: { role?: Role; runners?: string[]; ttlSec?: number; label?: string }): { code: string; invite: Omit<Invite, "codeHash"> } {
  const code = newCode();
  // ttlSec is the granted-access duration: it's how long the invited DEVICE keeps access AND
  // (capped at 1y) the window to redeem the code. ttlSec 0 = never expires (permanent device).
  const ttl = opts.ttlSec ?? 3600;
  const YEAR = 365 * 24 * 3600;
  const inv: Invite = {
    id: newId(),
    codeHash: sha(code),
    // O nome é do DONO, não de quem resgata: é como ele reconhece o convite na lista de pendentes e,
    // depois, o aparelho na lista de dispositivos. Sem isso a lista era "member · expira em 6h" x5.
    label: cleanLabel(opts.label) || undefined,
    role: opts.role || "member",
    runners: opts.runners || [],
    expiresAt: Date.now() + (ttl > 0 ? Math.min(ttl, YEAR) : YEAR) * 1000,
    deviceTtlSec: ttl > 0 ? ttl : 0,
    createdBy: byUserId,
    createdAt: Date.now(),
  };
  data.invites.push(inv);
  save(data);
  audit("mint_invite", { userId: byUserId, detail: `${inv.label ? `"${inv.label}" · ` : ""}${inv.role} · ttl ${Math.round((inv.expiresAt - inv.createdAt) / 1000)}s` });
  const { codeHash, ...pub } = inv;
  return { code, invite: pub };
}

export function listInvites(): Array<Omit<Invite, "codeHash">> {
  const now = Date.now();
  return data.invites.filter((i) => !i.usedAt && i.expiresAt > now).map(({ codeHash, ...pub }) => pub);
}
export function revokeInvite(id: string): boolean {
  const before = data.invites.length;
  data.invites = data.invites.filter((i) => i.id !== id);
  if (data.invites.length !== before) { save(data); return true; }
  return false;
}

export function redeem(code: string, label: string, meta?: { ip?: string; ua?: string }): AuthResult {
  const h = sha(code);
  const inv = data.invites.find((i) => !i.usedAt && i.expiresAt > Date.now() && hashEq(i.codeHash, h));
  if (!inv) throw new Error("convite inválido ou expirado");
  // Quem resgata manda um palpite do próprio navegador ("Windows", "Android") — foi assim que esta
  // instalação ficou com quatro dispositivos chamados "Windows". Quando o dono nomeou o convite, o
  // nome DELE vence: é o único que distingue as pessoas. Renomear depois continua possível.
  const named = cleanLabel(inv.label) || cleanLabel(label) || "Convidado";
  const user: User = { id: newId(), role: inv.role, name: named, createdAt: Date.now() };
  const res = issueDevice(user, named, meta, inv.deviceTtlSec);
  if (inv.role === "member") data.grants[user.id] = [...(inv.runners || [])];
  inv.usedAt = Date.now();
  inv.usedBy = user.id;
  data.users.push(user);
  save(data);
  audit("redeem", { userId: user.id, deviceId: res.deviceId, ip: meta?.ip, detail: `${inv.role} "${named}"` });
  return res;
}

function issueDevice(user: User, label: string, meta?: { ip?: string; ua?: string }, deviceTtlSec?: number): AuthResult {
  const token = newToken();
  const dev: Device = {
    id: newId(), userId: user.id, label: label || "Dispositivo",
    tokenHash: sha(token), createdAt: Date.now(), lastSeen: Date.now(), ip: meta?.ip, ua: meta?.ua,
    expiresAt: deviceTtlSec && deviceTtlSec > 0 ? Date.now() + deviceTtlSec * 1000 : undefined,
  };
  data.devices.push(dev);
  // note: caller pushes user + saves (claim/redeem); here we mutate devices in place
  return { token, user: { id: user.id, role: user.role, name: user.name }, deviceId: dev.id };
}

// ---- session auth (every WS connection) ----
export interface Principal { user: User; device: Device; }
export function authenticate(token: string, meta?: { ip?: string; ua?: string }): Principal | null {
  const h = sha(token);
  const device = data.devices.find((d) => hashEq(d.tokenHash, h));
  if (!device) return null;
  // hard access-window expiry (set from the invite's "validade")
  if (device.expiresAt && Date.now() > device.expiresAt) {
    data.devices = data.devices.filter((d) => d.id !== device.id); save(data);
    audit("device_expired", { deviceId: device.id, ip: meta?.ip, detail: "validade do acesso expirou" });
    return null;
  }
  if (DEVICE_TTL_MS && Date.now() - device.lastSeen > DEVICE_TTL_MS) {
    data.devices = data.devices.filter((d) => d.id !== device.id); save(data);
    audit("device_expired", { deviceId: device.id, ip: meta?.ip, detail: `ocioso > ${process.env.JARVIS_DEVICE_TTL_DAYS}d` });
    return null;
  }
  const user = data.users.find((u) => u.id === device.userId);
  if (!user) return null;
  device.lastSeen = Date.now();
  if (meta?.ip) device.ip = meta.ip;
  if (meta?.ua) device.ua = meta.ua;
  save(data);
  return { user, device };
}

// ---- devices management ----
/** `runners` is what the device may actually USE: "*" for an owner, the explicit allowlist for a
 *  member. Without it the owner UI could show a role but not the access behind it — which is how a
 *  member could sit there authenticated with an empty allowlist and no way for anyone to see why
 *  every machine answered "sem acesso a esta máquina". */
export function listDevices(): Array<Omit<Device, "tokenHash"> & { role: Role; userName: string; runners: "*" | string[] }> {
  return data.devices.map((d) => {
    const u = data.users.find((x) => x.id === d.userId);
    const { tokenHash, ...pub } = d;
    return { ...pub, role: u?.role || "member", userName: u?.name || "?", runners: allowedRunners(d.userId) };
  });
}
export function pruneExpiredDevices(now = Date.now()): Array<{ id: string; userId: string }> {
  const expired = data.devices.filter((device) => (device.expiresAt !== undefined && now > device.expiresAt)
    || (DEVICE_TTL_MS > 0 && now - device.lastSeen > DEVICE_TTL_MS));
  if (!expired.length) return [];
  const ids = new Set(expired.map((device) => device.id));
  data.devices = data.devices.filter((device) => !ids.has(device.id));
  save(data);
  for (const device of expired) audit("device_expired", { deviceId: device.id, detail: device.expiresAt !== undefined && now > device.expiresAt ? "validade do acesso expirou" : `ocioso > ${process.env.JARVIS_DEVICE_TTL_DAYS}d` });
  return expired.map(({ id, userId }) => ({ id, userId }));
}
/** Change a device's role (owner/member). Refuses to demote the last owner. */
/** `runners` only applies when demoting to member: it is the one moment the caller can choose the
 *  machine allowlist in the same action. Omitted ⇒ keep whatever the user already had (never widen
 *  silently); a first-time member therefore lands on an empty list, which every admin surface now
 *  renders explicitly instead of leaving the person locked out with no visible reason. */
export function setDeviceRole(deviceId: string, role: Role, runners?: string[]): boolean {
  const dev = data.devices.find((d) => d.id === deviceId);
  if (!dev) return false;
  const user = data.users.find((u) => u.id === dev.userId);
  if (!user) return false;
  if (user.role === "owner" && role !== "owner") {
    if (data.users.filter((u) => u.role === "owner").length <= 1) return false; // keep at least one owner
  }
  user.role = role;
  if (role === "member") {
    if (runners) data.grants[user.id] = [...new Set(runners.filter((r): r is string => typeof r === "string" && !!r))];
    else if (!data.grants[user.id]) data.grants[user.id] = [];
  }
  save(data);
  audit("set_role", { deviceId, detail: `${dev.label} -> ${role}${role === "member" ? ` (máquinas: ${data.grants[user.id]?.length ? data.grants[user.id].join(",") : "nenhuma"})` : ""}` });
  return true;
}

/** Renomeia um dispositivo já pareado — a saída para os que já nasceram com o palpite do navegador.
 *
 *  Renomeia junto o USUÁRIO quando ele tem só este dispositivo (o caso de todo resgate: um convite
 *  cria um usuário e um aparelho). Sem isso a ficha mostraria o nome novo e, do lado, o velho —
 *  duas verdades para a mesma pessoa. Com dois ou mais aparelhos, o nome da pessoa fica intocado:
 *  aí "o aparelho" e "a pessoa" são coisas diferentes de verdade. */
export function renameDevice(deviceId: string, label: string): boolean {
  const dev = data.devices.find((d) => d.id === deviceId);
  const clean = cleanLabel(label);
  if (!dev || !clean) return false;
  const before = dev.label;
  dev.label = clean;
  const user = data.users.find((u) => u.id === dev.userId);
  if (user && data.devices.filter((d) => d.userId === user.id).length === 1) user.name = clean;
  save(data);
  audit("rename_device", { deviceId, userId: dev.userId, detail: `"${before}" -> "${clean}"` });
  return true;
}

export function revokeDevice(deviceId: string): boolean {
  const dev = data.devices.find((d) => d.id === deviceId);
  const before = data.devices.length;
  data.devices = data.devices.filter((d) => d.id !== deviceId);
  if (data.devices.length !== before) { save(data); audit("revoke_device", { deviceId, detail: dev?.label }); return true; }
  return false;
}
export function revokeAllExcept(deviceId: string): number {
  const before = data.devices.length;
  data.devices = data.devices.filter((d) => d.id === deviceId);
  save(data);
  return before - data.devices.length;
}

// ---- authorization (per-runner) ----
/** Accepts a raw userId OR an identity (see identityOf): background work carries the identity, and
 *  it must resolve to the same runners the device login would get. */
export function allowedRunners(userId: string): "*" | string[] {
  if (userId === OWNER_IDENTITY) return "*";
  const id = userId.startsWith("u:") ? userId.slice(2) : userId;
  const u = data.users.find((x) => x.id === id);
  if (u?.role === "owner") return "*";
  return data.grants[id] || [];
}
export function canAccessRunner(userId: string, runnerId: string): boolean {
  const a = allowedRunners(userId);
  return a === "*" || a.includes(runnerId);
}
export function setGrants(userId: string, runners: string[]): void {
  data.grants[userId] = [...new Set(runners.filter((r): r is string => typeof r === "string" && !!r))];
  save(data);
}

/** Set a MEMBER's machine allowlist addressing the DEVICE (what every admin surface actually holds).
 *  Returns false for an unknown device and for an owner — an owner already has "*", so silently
 *  writing a narrower list would create a grant that only takes effect on a later demotion. */
export function setDeviceGrants(deviceId: string, runners: string[]): boolean {
  const dev = data.devices.find((d) => d.id === deviceId);
  if (!dev) return false;
  const user = data.users.find((u) => u.id === dev.userId);
  if (!user || user.role === "owner") return false;
  setGrants(user.id, runners);
  audit("set_grants", { deviceId, userId: user.id, detail: `${dev.label} -> ${runners.length ? runners.join(",") : "(nenhuma máquina)"}` });
  return true;
}

/** Papel ATUAL de um dispositivo (undefined = revogado, expirado ou inexistente). Barato (varre a lista
 *  em memória, sem gravar nada): é o que o proxy da IDE (BRW-IDE-00 F4) consulta a CADA requisição para
 *  que revogar ou rebaixar um aparelho corte o VS Code aberto nele na hora. */
export function deviceRole(deviceId: string | null | undefined): Role | undefined {
  if (!deviceId) return undefined;
  const dev = data.devices.find((d) => d.id === deviceId);
  if (!dev || (dev.expiresAt && Date.now() > dev.expiresAt)) return undefined;
  return data.users.find((u) => u.id === dev.userId)?.role;
}

/** The userId behind a device — admin surfaces address devices, grants are stored per user. */
export function userIdOfDevice(deviceId: string): string | undefined {
  return data.devices.find((d) => d.id === deviceId)?.userId;
}

// ---- identity (the human behind the principals) ----
/** Personal isolation exists to keep an INVITED person out of someone else's transcript — never to
 *  keep the owner out of their own work. The Hub mints one user per paired DEVICE, so the same human
 *  on the desktop and on the phone used to be two strangers: the moment a session consumed personal
 *  context on one device it disappeared from the other, with no way back. Anything scoped to "whose
 *  work is this" (personal session bindings, execution ownership, semantic memory) is therefore
 *  scoped to the IDENTITY, not to the device login:
 *   - every `owner` device resolves to OWNER_IDENTITY — one person, all their machines;
 *   - a caller with no principal resolves there too: with auth on, only loopback wake/CLI traffic
 *     gets that far, and reaching the Hub locally already implies a shell on the owner's machine;
 *   - each `member` keeps its own bucket (`u:<userId>`), so invited people stay isolated;
 *   - an unknown or revoked user also keeps its own bucket — leftovers must never widen access.
 *  Idempotent on purpose: these values are persisted and read back, so identityOf(identityOf(x))
 *  must equal identityOf(x). Push/audit/attribution keep using the RAW userId — those answer
 *  "which device", a different question from "which person". */
export const OWNER_IDENTITY = "owner";
export function identityOf(userId?: string | null): string {
  const id = (userId || "").trim();
  if (!id || id === "local" || id === OWNER_IDENTITY) return OWNER_IDENTITY;
  if (id.startsWith("u:")) return id; // already an identity
  if (!AUTH_ENABLED) return OWNER_IDENTITY;
  return data.users.find((u) => u.id === id)?.role === "owner" ? OWNER_IDENTITY : `u:${id}`;
}
export function sameIdentity(left?: string | null, right?: string | null): boolean {
  return identityOf(left) === identityOf(right);
}

// ---- runner<->hub tokens (infra) ----
export function mintRunnerToken(runnerId: string, label: string): string {
  const token = newToken();
  data.runnerTokens = data.runnerTokens.filter((r) => r.runnerId !== runnerId); // one active token per runnerId
  data.runnerTokens.push({ runnerId, label, tokenHash: sha(token), createdAt: Date.now(), lastSeen: 0 });
  save(data);
  return token;
}
export function authenticateRunner(token: string): RunnerToken | null {
  const h = sha(token);
  const rt = data.runnerTokens.find((r) => hashEq(r.tokenHash, h));
  if (!rt) return null;
  rt.lastSeen = Date.now();
  save(data);
  return rt;
}
export function listRunnerTokens(): Array<Omit<RunnerToken, "tokenHash">> {
  return data.runnerTokens.map(({ tokenHash, ...pub }) => pub);
}
/** TOFU binding of a runner token to the REAL id the runner declares at register. A freshly minted
 *  token carries a placeholder id; on first use it adopts the runner's id and is PINNED to it. After
 *  that the token may never present a different id, and no token may claim an id that already belongs
 *  to another token — this is what stops a leaked / low-trust runner token from impersonating or
 *  evicting another machine (it used to rebind unconditionally, dropping the legit token). Returns
 *  false when the claim must be REFUSED — the caller must reject the register. */
export function claimRunnerId(token: string, runnerId: string, label?: string): boolean {
  const rt = data.runnerTokens.find((r) => hashEq(r.tokenHash, sha(token)));
  if (!rt) return false;
  // The id already belongs to a DIFFERENT token → refuse (impersonation / id takeover).
  if (data.runnerTokens.some((r) => r !== rt && r.runnerId === runnerId)) return false;
  if (rt.runnerId === runnerId) {
    // Same machine reconnecting: pin it (also migrates legacy tokens that predate `bound`) + refresh label.
    let changed = false;
    if (!rt.bound) { rt.bound = true; changed = true; }
    if (label && rt.label !== label) { rt.label = label; changed = true; }
    if (changed) save(data);
    return true;
  }
  // A token already pinned to one id may not jump to another.
  if (rt.bound) return false;
  // First use of a fresh token: adopt the runner's real id and pin it.
  rt.runnerId = runnerId;
  rt.bound = true;
  if (label) rt.label = label;
  save(data);
  return true;
}
export function revokeRunnerToken(runnerId: string): boolean {
  const before = data.runnerTokens.length;
  data.runnerTokens = data.runnerTokens.filter((r) => r.runnerId !== runnerId);
  if (data.runnerTokens.length !== before) { save(data); return true; }
  return false;
}

// ---- machine-side voice listener tokens ----
function validVoiceDeviceId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
}

/** Mint a least-privilege token for `wake_listener.py`. The plaintext is returned once only. */
export function mintVoiceToken(label: string, deviceId?: string): VoiceTokenResult {
  const clean = cleanLabel(label, "Listener de voz");
  if (deviceId !== undefined && !validVoiceDeviceId(deviceId)) throw new Error("deviceId de voz inválido");
  const token = newToken();
  const record: VoiceToken = { id: newId(), label: clean, tokenHash: sha(token), createdAt: Date.now(), lastSeen: 0, ...(deviceId ? { deviceId } : {}) };
  data.voiceTokens.push(record);
  save(data);
  audit("voice_token_minted", { detail: `${record.id} "${record.label}"${record.deviceId ? ` · ${record.deviceId}` : " · aguardando vínculo"}` });
  return { token, tokenId: record.id, label: record.label, deviceId: record.deviceId };
}

/** Authenticate a dedicated listener token without creating a general device principal. */
export function authenticateVoiceToken(token: string, meta?: { ip?: string }): VoiceTokenPrincipal | null {
  if (typeof token !== "string" || !token) return null;
  const record = data.voiceTokens.find((item) => hashEq(item.tokenHash, sha(token)) && !item.revokedAt);
  if (!record) return null;
  record.lastSeen = Date.now();
  save(data);
  return { tokenId: record.id, label: record.label, deviceId: record.deviceId };
}

/** Bind an unbound token to one stable listener identity. A bound token can never move silently. */
export function bindVoiceToken(tokenId: string, deviceId: string): VoiceTokenPrincipal | null {
  if (!validVoiceDeviceId(deviceId)) return null;
  const record = data.voiceTokens.find((item) => item.id === tokenId && !item.revokedAt);
  if (!record) return null;
  if (record.deviceId && record.deviceId !== deviceId) return null;
  if (!record.deviceId) {
    record.deviceId = deviceId;
    save(data);
    audit("voice_token_bound", { detail: `${record.id} -> ${deviceId}` });
  }
  return { tokenId: record.id, label: record.label, deviceId: record.deviceId };
}

export function listVoiceTokens(): VoiceTokenPublic[] {
  return data.voiceTokens.map(({ tokenHash, ...publicToken }) => publicToken);
}

export function revokeVoiceToken(tokenId: string): boolean {
  const record = data.voiceTokens.find((item) => item.id === tokenId && !item.revokedAt);
  if (!record) return false;
  record.revokedAt = Date.now();
  save(data);
  audit("voice_token_revoked", { detail: `${record.id} "${record.label}"` });
  return true;
}

// ---- owner passphrase (optional 2nd factor) ----
export function hasPassphrase(): boolean { return !!(data.passHash && data.passSalt); }
export function setPassphrase(pass: string): void {
  if (!pass || pass.length < 8) throw new Error("senha muito curta (mín. 8)");
  const salt = randomBytes(16).toString("hex");
  data.passSalt = salt;
  data.passHash = scryptSync(pass, salt, 64).toString("hex");
  save(data);
  audit("passphrase_set", {});
}
export function clearPassphrase(): void { delete data.passSalt; delete data.passHash; save(data); audit("passphrase_clear", {}); }
export function verifyPassphrase(pass: string): boolean {
  if (!hasPassphrase()) return true; // no 2nd factor configured
  if (typeof pass !== "string" || !pass) return false;
  const h = scryptSync(pass, data.passSalt!, 64).toString("hex");
  return hashEq(h, data.passHash!);
}

/** Force a reload from disk (tests). */
export function _reload(): void { data = load(); }
