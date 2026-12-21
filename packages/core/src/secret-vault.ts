/**
 * Cofre LOCAL de segredos: cola o token na configuração e pronto — sem caçar arquivo .env.
 *
 * A decisão de desenho: o `secretRef` (nome de env var) continua sendo o ÚNICO contrato de quem
 * consome segredo (conexões de tarefa, fontes pessoais…). O cofre só muda de onde o valor vem:
 * o Hub carrega este arquivo para `process.env` no boot e a UI grava aqui na hora — a env var
 * "existe" imediatamente, sem restart. Ambiente EXPLÍCITO sempre vence o cofre: quem define a
 * variável de verdade (serviço, shell, .env próprio) não é atropelado pelo arquivo.
 *
 * Postura de segurança, dita sem eufemismo: o valor fica em texto plano em
 * `~/.jarvis/hub/secrets.json` (fora de qualquer repositório), com chmod 0600 best-effort — a
 * mesma prática do gh (`hosts.yml`), aws e npm CLIs. Keychain do SO continua no plano como
 * evolução (C5). `names()`/`has()` nunca expõem valores; a leitura existe só para injetar no env.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeJsonAtomic } from "./persist.js";
import { registerRedactionValues, secretLikeEnvValues, unregisterRedactionValue } from "./execution-redact.js";

const JARVIS_HOME = process.env.JARVIS_HOME || homedir();
const NAME_RE = /^[A-Z][A-Z0-9_]{2,80}$/;
const VALUE_CAP = 4_000;

/** Nome de env var derivado de um id legível ("github:github-acme" → JARVIS_SECRET_GITHUB_GITHUB_ACME). */
export function secretNameFor(id: string, suffix = ""): string {
  const base = String(id ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "SEGREDO";
  return `JARVIS_SECRET_${base}${suffix ? `_${suffix}` : ""}`;
}

interface VaultFile { version: 1; secrets: Record<string, { value: string; updatedAt: number }> }

export class SecretVault {
  private readonly file: string;
  private readonly now: () => number;
  private data: VaultFile = { version: 1, secrets: {} };

  constructor(opts: { dir?: string; now?: () => number } = {}) {
    const dir = opts.dir || join(JARVIS_HOME, ".jarvis", "hub");
    this.file = join(dir, "secrets.json");
    this.now = opts.now || (() => Date.now());
    mkdirSync(dir, { recursive: true });
    if (existsSync(this.file)) {
      try {
        const raw = JSON.parse(readFileSync(this.file, "utf8"));
        if (raw?.version === 1 && raw.secrets && typeof raw.secrets === "object") this.data = { version: 1, secrets: raw.secrets };
      } catch { /* cofre ilegível: recomeça vazio — re-colar é barato, vazar não seria */ }
    }
  }

  private persist(): void {
    writeJsonAtomic(this.file, this.data, { pretty: true });
    try { chmodSync(this.file, 0o600); } catch { /* Windows: ACL do perfil do usuário já restringe */ }
  }

  names(): string[] { return Object.keys(this.data.secrets).sort(); }
  has(name: string): boolean { return Object.prototype.hasOwnProperty.call(this.data.secrets, String(name || "")); }

  set(name: string, value: string): void {
    const key = String(name || "").trim();
    if (!NAME_RE.test(key)) throw new Error("nome inválido: use MAIÚSCULAS, dígitos e _ (3–80 caracteres, começa com letra)");
    const v = String(value ?? "");
    if (!v.trim()) throw new Error("o segredo não pode ser vazio");
    if (v.length > VALUE_CAP) throw new Error(`segredo grande demais (máx. ${VALUE_CAP} caracteres)`);
    if (/[\r\n]/.test(v)) throw new Error("o segredo não pode ter quebra de linha");
    const previous = this.data.secrets[key]?.value;
    this.data.secrets[key] = { value: v, updatedAt: this.now() };
    this.persist();
    // O valor passa a ser escondido em diário/UI/auditoria na hora; o antigo deixa de ser segredo.
    if (previous && previous !== v) unregisterRedactionValue(previous);
    registerRedactionValues([v]);
  }

  remove(name: string): boolean {
    const key = String(name || "");
    if (!this.has(key)) return false;
    unregisterRedactionValue(this.data.secrets[key]?.value);
    delete this.data.secrets[key];
    this.persist();
    return true;
  }

  /**
   * Injeta no env do processo os segredos que ainda NÃO existem lá. Ambiente explícito vence o
   * cofre — e `set()` de um nome já injetado por esta carga ATUALIZA o env na hora (rotação sem
   * restart), porque o dono daquele valor é o cofre.
   */
  loadIntoEnv(env: NodeJS.ProcessEnv): { loaded: string[]; skipped: string[] } {
    const loaded: string[] = [], skipped: string[] = [];
    for (const [name, row] of Object.entries(this.data.secrets)) {
      if (env[name] !== undefined && env[name] !== "") skipped.push(name);
      else { env[name] = row.value; loaded.push(name); }
    }
    // Tudo o que é segredo neste processo (cofre + env com nome de segredo) some de diário/UI/auditoria.
    registerRedactionValues(Object.values(this.data.secrets).map((row) => row.value));
    registerRedactionValues(secretLikeEnvValues(env));
    return { loaded: loaded.sort(), skipped: skipped.sort() };
  }
}

/*
 * Segredos do cofre NÃO descem para processos filhos. O Hub injeta o cofre no PRÓPRIO `process.env`
 * (é o contrato `secretRef` das conexões e fontes pessoais, consumido DENTRO do Hub), mas o Hub também
 * é a máquina local: sobe Claude/Codex, jobs ```jarvis-run```, terminal e comandos `!` — e um filho
 * sem `env` explícito herda tudo. Um `env` dentro de qualquer sessão local mostrava os
 * `JARVIS_SECRET_*` (achado do teardown do OpenBot, 2026-12-10).
 *
 * Só some o que o COFRE colocou no env (o Hub registra aqui o que injetou). Variável definida de
 * verdade no ambiente (serviço, shell, .env) não é do cofre e continua descendo como sempre desceu.
 * Consumidor que precisa do segredo num filho recebe-o EXPLICITAMENTE (ex.: `secretEnv` do cliente
 * MCP pessoal), nunca por herança.
 */
const hiddenFromChildren = new Set<string>();
const envKey = (name: string): string => (process.platform === "win32" ? name.toUpperCase() : name);

/** Marca um nome injetado pelo cofre: ele não desce para processos filhos. */
export function hideEnvFromChildren(name: string): void {
  const key = String(name || "").trim();
  if (key) hiddenFromChildren.add(envKey(key));
}
/** O nome deixou de ser do cofre (removido, ou o ambiente externo passou a defini-lo). */
export function unhideEnvFromChildren(name: string): void {
  hiddenFromChildren.delete(envKey(String(name || "").trim()));
}
/** Nomes escondidos hoje (só nomes — nunca valores). Para diagnóstico e testes. */
export function hiddenChildEnvNames(): string[] { return [...hiddenFromChildren].sort(); }

/**
 * O ambiente que um processo filho deve receber: cópia de `base` sem os nomes do cofre. Devolve
 * `undefined` quando não há nada a esconder — o `spawn` então herda o ambiente exatamente como antes
 * (sem cópia, sem mudança de comportamento para quem não usa o cofre).
 */
export function childProcessEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv | undefined {
  if (!hiddenFromChildren.size) return undefined;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || hiddenFromChildren.has(envKey(key))) continue;
    env[key] = value;
  }
  return env;
}
