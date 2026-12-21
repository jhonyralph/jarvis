/**
 * Filtro de eco no Hub (teardown do OpenUltron, #6).
 *
 * O microfone que fica aberto enquanto o Jarvis fala pode captar a própria voz dele e mandar de
 * volta como se fosse um pedido do dono. O app já pede cancelamento de eco ao navegador e o listener
 * do PC não escuta enquanto fala; isto é a camada de trás, no Hub, que vale para qualquer aparelho.
 *
 * Regra (de propósito estreita, para nunca engolir uma fala de verdade):
 * - só olha falas com pelo menos `minWords` palavras (comandos curtos como "sim", "parar" passam);
 * - a fala é eco quando ao menos `minCoverage` das palavras dela fazem parte de trechos de
 *   `minRun` palavras seguidas, na mesma ordem, de algo que o Jarvis tocou;
 * - só vale o que tocou há pouco: do início da fala até o fim previsto dela mais `tailMs`.
 *
 * Puro (sem relógio próprio): quem chama passa o horário. Testes em voiceEcho.test.ts.
 */

export type VoiceEchoMode = "enforce" | "shadow" | "off";

export function parseVoiceEchoMode(raw: string | undefined): VoiceEchoMode {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "off" || v === "0" || v === "false") return "off";
  if (v === "shadow" || v === "log" || v === "report") return "shadow";
  return "enforce";
}

export interface VoiceEchoOptions {
  minWords?: number;
  minRun?: number;
  minCoverage?: number;
  tailMs?: number;
  maxEntries?: number;
}

export interface VoiceEchoVerdict {
  echo: boolean;
  /** Fração das palavras da fala que repetem o que o Jarvis tocou (0..1). */
  coverage: number;
  words: number;
}

interface Spoken { words: string[]; from: number; until: number }

/** Minúsculas, sem acento e sem pontuação, em palavras. */
export function echoWords(text: string): string[] {
  return String(text || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** Quantas palavras de `heard` caem em trechos de `minRun`+ palavras seguidas que existem em `spoken`. */
export function echoCoverage(heard: string[], spoken: string[], minRun: number): number {
  if (!heard.length || !spoken.length) return 0;
  const covered = new Array<boolean>(heard.length).fill(false);
  for (let i = 0; i < heard.length; i++) {
    for (let j = 0; j < spoken.length; j++) {
      let k = 0;
      while (i + k < heard.length && j + k < spoken.length && heard[i + k] === spoken[j + k]) k++;
      if (k >= minRun) for (let m = i; m < i + k; m++) covered[m] = true;
    }
  }
  return covered.filter(Boolean).length / heard.length;
}

export class VoiceEcho {
  private recent: Spoken[] = [];
  private readonly minWords: number;
  private readonly minRun: number;
  private readonly minCoverage: number;
  private readonly tailMs: number;
  private readonly maxEntries: number;

  constructor(opts: VoiceEchoOptions = {}) {
    this.minWords = opts.minWords ?? 6;
    this.minRun = opts.minRun ?? 4;
    this.minCoverage = opts.minCoverage ?? 0.9;
    this.tailMs = opts.tailMs ?? 10_000;
    this.maxEntries = opts.maxEntries ?? 24;
  }

  /** O Jarvis começou a tocar `text` em `at`, com duração prevista `durationMs`. */
  spoke(text: string, at: number, durationMs = 0): void {
    const words = echoWords(text);
    if (words.length < this.minRun) return;
    const dur = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
    this.recent.push({ words, from: at, until: at + dur + this.tailMs });
    if (this.recent.length > this.maxEntries) this.recent.splice(0, this.recent.length - this.maxEntries);
  }

  /** A fala `heard`, chegada em `at`, é o Jarvis ouvindo a si mesmo? */
  check(heard: string, at: number): VoiceEchoVerdict {
    this.recent = this.recent.filter((s) => s.until >= at);
    const words = echoWords(heard);
    if (words.length < this.minWords) return { echo: false, coverage: 0, words: words.length };
    let best = 0;
    for (const s of this.recent) {
      if (at < s.from) continue;
      best = Math.max(best, echoCoverage(words, s.words, this.minRun));
      if (best >= 1) break;
    }
    return { echo: best >= this.minCoverage, coverage: Math.round(best * 100) / 100, words: words.length };
  }
}
