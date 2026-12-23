/**
 * Guarda da leitura de arquivo pedida pela conversa (GPT-Live/Jarvis), 2026-12-20.
 *
 * O visualizador do dono já lê qualquer arquivo; aqui a leitura é pedida por um MODELO, que pode
 * ter sido induzido por conteúdo de sessão ou página a vazar um segredo para a conversa. Por isso:
 * - só dentro de pastas de projeto conhecidas daquela máquina (comparação textual, sem `..`);
 * - nunca arquivos de segredo (.env, chaves, credenciais, cofre do Jarvis), nem dentro de pastas
 *   de credenciais (.ssh, .aws, .gnupg, ~/.jarvis).
 * Puro e sem I/O: serve igual para a máquina local e para caminhos de outra máquina.
 *
 * Extensão do mesmo dia (decisão do dono): NESTE computador (o do Hub) a conversa pode listar, ler
 * e criar arquivos fora dos projetos — "salva na pasta anterior", "lista essa pasta". Ver
 * `guardLocalAccess`: vale o computador inteiro menos as zonas onde mora credencial ou sistema.
 */
import { posix, win32 } from "node:path";

export type FileGuardResult = { ok: true; path: string } | { ok: false; reason: string };

const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".azure", ".kube", ".docker", ".jarvis", ".config/gh"]);
const SECRET_NAME = [
  /^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg|ppk)$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/i, /^(credentials|secrets?)(\..*)?$/i, /^auth\.json$/i,
  /^hub\.env$/i, /service[-_]?account.*\.json$/i, /^(login data|cookies)$/i, /^known_hosts$/i,
];

const isWindowsLike = (value: string): boolean => /^[a-z]:[\\/]/i.test(value) || value.includes("\\");

/** Normaliza para comparar: barras "/", sem "." e sem barra final; Windows sem diferença de caixa. */
export function normalizeGuardPath(value: string): { key: string; display: string } | undefined {
  const raw = value.trim();
  if (!raw) return undefined;
  const windows = isWindowsLike(raw);
  const parts: string[] = [];
  const unified = raw.replace(/\\/g, "/");
  const prefix = /^[a-z]:\//i.test(unified) ? unified.slice(0, 3) : unified.startsWith("/") ? "/" : "";
  for (const part of unified.slice(prefix.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") return undefined; // nada de subir pasta: o pedido vem de um modelo
    parts.push(part);
  }
  if (!prefix) return undefined; // relativo precisa ser resolvido antes, contra a pasta do projeto
  const display = prefix + parts.join("/");
  return { key: windows ? display.toLocaleLowerCase() : display, display: windows ? display.replace(/\//g, "\\") : display };
}

/** Junta caminho relativo à base (sem resolver `..`). */
export function joinGuardPath(base: string, relative: string): string {
  if (/^[a-z]:[\\/]/i.test(relative) || relative.startsWith("/") || relative.startsWith("\\")) return relative;
  const sep = isWindowsLike(base) ? "\\" : "/";
  return base.replace(/[\\/]+$/, "") + sep + relative.replace(/^[\\/]+/, "");
}

export function secretReason(path: string): string | undefined {
  const key = path.replace(/\\/g, "/").toLocaleLowerCase();
  const parts = key.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    if (SECRET_DIRS.has(parts[i]) || SECRET_DIRS.has(`${parts[i]}/${parts[i + 1]}`)) return `fica numa pasta de credenciais (${parts[i]})`;
  }
  const name = parts[parts.length - 1] || "";
  if (SECRET_NAME.some((re) => re.test(name))) return "é um arquivo de segredo/credencial";
  return undefined;
}

/** Raiz de disco ou a home inteira não conta como "pasta de projeto" (ex.: uma sessão aberta em
 *  C:\Users\fulano liberaria a máquina toda). */
function broadRoot(key: string): boolean {
  return /^[a-z]:\/?$/.test(key) || /^[a-z]:\/users(\/[^/]+)?$/.test(key) || /^\/(home(\/[^/]+)?|root|users(\/[^/]+)?|Users(\/[^/]+)?)?$/.test(key);
}

/** Decide se a conversa pode ler `path` (absoluto ou relativo a `base`) dado o conjunto de pastas liberadas. */
export function guardConversationFileRead(path: string, roots: string[], base?: string): FileGuardResult {
  const wanted = base ? joinGuardPath(base, path) : path;
  const target = normalizeGuardPath(wanted);
  if (!target) return { ok: false, reason: "caminho inválido (precisa ser absoluto ou relativo à pasta do projeto, sem '..')" };
  const secret = secretReason(target.display);
  if (secret) return { ok: false, reason: `não leio esse arquivo: ${secret}` };
  const inside = roots.some((root) => {
    const r = normalizeGuardPath(root);
    if (!r || broadRoot(r.key)) return false;
    return target.key === r.key || target.key.startsWith(r.key.endsWith("/") ? r.key : r.key + "/");
  });
  if (!inside) return { ok: false, reason: "o arquivo está fora das pastas de projeto conhecidas dessa máquina" };
  return { ok: true, path: target.display };
}

export type LocalAccessMode = "read" | "list" | "write";

/** Só texto que a pessoa abre e lê: nada de script, configuração ou executável criado por voz. */
const WRITE_EXT = /\.(md|markdown|txt)$/i;
/** Pastas do sistema operacional e de programas instalados. */
const SYSTEM_ZONE = [
  /^[a-z]:\/(windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information|recovery)(\/|$)/,
  /^\/(etc|bin|sbin|usr|lib|lib64|boot|dev|proc|sys|var|opt|private|system|library|applications|snap)(\/|$)/,
];
/** Configuração de programas por usuário: perfis de navegador, tokens de CLIs, sessões de apps. */
const APP_CONFIG_ZONE = [
  /^[a-z]:\/users\/[^/]+\/appdata(\/|$)/,
  /^\/(home\/[^/]+|root)\/\.(config|local|cache|mozilla|pki)(\/|$)/,
  /^\/users\/[^/]+\/(library|\.config|\.local|\.cache)(\/|$)/,
];

/**
 * Caminho absoluto NESTE computador: relativo vale contra `base` (aqui `..` é permitido — "a pasta
 * anterior" —, porque o resultado é conferido depois de resolvido) e `~` vira a pasta do usuário.
 * Rede (\\servidor, //servidor) fica de fora.
 */
export function resolveLocalPath(raw: string, base?: string, home?: string): string | undefined {
  let value = raw.trim().replace(/^["']+|["']+$/g, "");
  if (!value || /^(\\\\|\/\/)/.test(value)) return undefined;
  if (home && /^~(?=$|[\\/])/.test(value)) value = home + value.slice(1);
  const windows = isWindowsLike(value) || (!!base && isWindowsLike(base)) || (!!home && isWindowsLike(home));
  const p = windows ? win32 : posix;
  let resolved: string;
  if (windows ? /^[a-z]:[\\/]/i.test(value) : value.startsWith("/")) resolved = p.resolve(value);
  else if (base && (windows ? /^[a-z]:[\\/]/i.test(base) : base.startsWith("/"))) resolved = p.resolve(base, value);
  else return undefined;
  if (windows && !/^[a-z]:\\/i.test(resolved)) return undefined;
  const root = p.parse(resolved).root;
  return resolved.length > root.length ? resolved.replace(/[\\/]+$/, "") : resolved;
}

/**
 * Decide se a conversa pode ler/listar/escrever `raw` NESTE computador. Fora: pastas de sistema, de
 * configuração de programas e de credenciais, arquivos de segredo; para escrever, só .md/.txt, nunca
 * dentro de .git nem solto na raiz do disco.
 */
export function guardLocalAccess(raw: string, mode: LocalAccessMode, opts: { base?: string; home?: string } = {}): FileGuardResult {
  const resolved = resolveLocalPath(raw, opts.base, opts.home);
  if (!resolved) return { ok: false, reason: "caminho inválido: diga o caminho completo ou relativo a uma pasta conhecida" };
  const key = resolved.replace(/\\/g, "/").toLocaleLowerCase();
  if (SYSTEM_ZONE.some((re) => re.test(key))) return { ok: false, reason: "é uma pasta do sistema" };
  if (APP_CONFIG_ZONE.some((re) => re.test(key))) return { ok: false, reason: "é uma pasta de configuração de programas, onde ficam credenciais" };
  // Pasta listada: o próprio nome também pode ser de credencial (.ssh).
  const secret = secretReason(mode === "list" ? `${resolved}/x` : resolved);
  if (secret) return { ok: false, reason: mode === "write" ? `não escrevo aí: ${secret}` : `não leio isso: ${secret}` };
  if (mode === "write") {
    if (!WRITE_EXT.test(resolved)) return { ok: false, reason: "só crio arquivos .md ou .txt" };
    if (/(^|\/)\.git(\/|$)/.test(key)) return { ok: false, reason: "não escrevo dentro do .git" };
    if (/^[a-z]:\/[^/]+$/.test(key) || /^\/[^/]+$/.test(key)) return { ok: false, reason: "não escrevo solto na raiz do disco" };
  }
  return { ok: true, path: resolved };
}

/** Nome de arquivo que esconde da listagem (o nome de um segredo já é informação demais). */
export function hiddenFromListing(name: string): boolean {
  return !!secretReason(name);
}
