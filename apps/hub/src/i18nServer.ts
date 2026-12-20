/**
 * Tradução do lado do Hub — para o que NÃO passa pela tela: notificações push (web e celular).
 *
 * A tela traduz sozinha (apps/hub/web/i18n.js). Já uma notificação é montada aqui e mostrada pelo
 * sistema do aparelho, então o Hub precisa saber o idioma de cada aparelho: o cliente avisa com
 * `{t:"set_lang"}` ao conectar e ao trocar de idioma, e o Hub guarda por aparelho. O motor e o
 * catálogo são os mesmos da tela — uma fonte só de tradução.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { readJson, writeJsonAtomic } from "@jarvis/core";

const require = createRequire(import.meta.url);
type Compiled = unknown;
type Engine = { compile: (c: Record<string, [string, string]>) => Compiled; translate: (t: string, lang: string, c: Compiled) => string };
// i18n.js é script de navegador num pacote "type":"module": sob o tsx vira CommonJS e exporta por
// module.exports; num node puro ele carrega como ESM e se pendura em globalThis.JarvisI18n. Aceita os
// dois para o push não quebrar se o Hub um dia rodar sem o tsx.
const loaded = require("../web/i18n.js") as Partial<Engine> | undefined;
const engine: Engine = loaded && typeof loaded.compile === "function" ? (loaded as Engine) : (globalThis as unknown as { JarvisI18n: Engine }).JarvisI18n;

export type UiLang = "pt" | "en" | "es";
export const isUiLang = (v: unknown): v is UiLang => v === "pt" || v === "en" || v === "es";

/** Catálogo compilado, recarregado quando o arquivo muda (sem precisar reiniciar o Hub). */
export class ServerTranslator {
  private compiled: Compiled | null = null;
  private mtime = 0;
  constructor(private readonly catalogFile: string) {}

  private load(): Compiled | null {
    try {
      const m = statSync(this.catalogFile).mtimeMs;
      if (this.compiled && m === this.mtime) return this.compiled;
      const raw = readFileSync(this.catalogFile, "utf8");
      // O objeto começa depois da atribuição — o comentário do topo pode ter "{" (exemplo do formato).
      const start = raw.indexOf("{", raw.indexOf("JARVIS_I18N_CATALOG"));
      this.compiled = engine.compile(JSON.parse(raw.slice(start, raw.lastIndexOf("}") + 1)));
      this.mtime = m;
    } catch { /* sem catálogo, o texto sai como está */ }
    return this.compiled;
  }

  /** Traduz linha por linha (notificação agrupada junta várias). Português ou sem catálogo: igual. */
  translate(text: string, lang: UiLang | undefined): string {
    if (!text || !lang || lang === "pt") return text;
    const c = this.load();
    if (!c) return text;
    // Linha a linha e, dentro da linha, por " | " — o push agrupado junta eventos assim
    // ("Falha: X | Decisão: Y") e cada pedaço só casa com o catálogo sozinho.
    return text.split("\n").map((line) => line.split(" | ").map((part) => engine.translate(part, lang, c)).join(" | ")).join("\n");
  }
}

/** Idioma escolhido em cada aparelho (chave = aparelho; "local" quando a autenticação está desligada). */
export class DeviceLangStore {
  private langs: Record<string, UiLang> = {};
  private readonly file: string;
  constructor(jarvisDir: string) {
    this.file = join(jarvisDir, "device-langs.json");
    if (existsSync(this.file)) {
      const raw = readJson<Record<string, unknown>>(this.file, {});
      for (const [k, v] of Object.entries(raw || {})) if (isUiLang(v)) this.langs[k] = v;
    }
  }
  get(deviceId: string | undefined): UiLang | undefined { return this.langs[deviceId || "local"]; }
  set(deviceId: string | undefined, lang: unknown): boolean {
    if (!isUiLang(lang)) return false;
    const key = deviceId || "local";
    if (this.langs[key] === lang) return false;
    this.langs[key] = lang;
    try { writeJsonAtomic(this.file, this.langs, { pretty: true }); } catch { /* best effort: vale em memória */ }
    return true;
  }
}
