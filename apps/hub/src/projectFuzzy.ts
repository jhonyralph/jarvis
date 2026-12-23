/**
 * Nome de projeto aproximado (2026-12-20). A voz transcreve nomes de projeto mal ("Daily Altar AI
 * Framework" para orbita-ia-framework) e o catálogo só casava nome exato — o que não casava caía na
 * pasta da conversa atual e respondia sobre o projeto ERRADO sem avisar.
 *
 * Regra: só se usa um palpite quando ele é claramente melhor que o segundo; perto disso, quem chama
 * pergunta ao usuário com os candidatos. Puro e sem I/O.
 */

export interface ProjectNameCandidate { id: string; label: string; names: string[] }
export interface FuzzyProjectMatch { id: string; label: string; score: number }

const STOP = new Set(["o", "a", "os", "as", "do", "da", "dos", "das", "de", "no", "na", "projeto", "repo", "repositorio", "the", "of"]);

export function projectTokens(value: string): string[] {
  return value.toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/).filter((token) => token && !STOP.has(token));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

function tokensSimilar(a: string, b: string): boolean {
  if (a === b) return true;
  const shortest = Math.min(a.length, b.length);
  // "ai"/"ia", "ui"/"iu": a transcrição troca a ordem em siglas curtas.
  if (shortest <= 3) return a.length === b.length && [...a].sort().join("") === [...b].sort().join("");
  return levenshtein(a, b) <= Math.floor(shortest / 4);
}

function bigrams(value: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < value.length - 1; i++) out.push(value.slice(i, i + 2));
  return out;
}

function diceCompact(a: string, b: string): number {
  const x = bigrams(a), y = bigrams(b);
  if (!x.length || !y.length) return a === b && a ? 1 : 0;
  const pool = new Map<string, number>();
  for (const g of y) pool.set(g, (pool.get(g) || 0) + 1);
  let shared = 0;
  for (const g of x) { const n = pool.get(g) || 0; if (n > 0) { shared++; pool.set(g, n - 1); } }
  return (2 * shared) / (x.length + y.length);
}

/** 0..1 — metade semelhança de letras (bigramas do nome colado), metade palavras que batem. */
export function projectNameScore(query: string, name: string): number {
  const q = projectTokens(query), n = projectTokens(name);
  if (!q.length || !n.length) return 0;
  if (q.join("") === n.join("")) return 1;
  const used = new Set<number>();
  let matched = 0;
  for (const token of n) {
    const at = q.findIndex((candidate, index) => !used.has(index) && tokensSimilar(candidate, token));
    if (at >= 0) { used.add(at); matched++; }
  }
  const tokenDice = (2 * matched) / (q.length + n.length);
  return 0.5 * diceCompact(q.join(""), n.join("")) + 0.5 * tokenDice;
}

export function fuzzyProjectMatches(query: string, candidates: ProjectNameCandidate[], limit = 3): FuzzyProjectMatch[] {
  const scored = candidates.map((candidate) => ({
    id: candidate.id,
    label: candidate.label,
    score: Math.max(0, ...candidate.names.map((name) => projectNameScore(query, name))),
  }));
  return scored.filter((item) => item.score >= 0.35).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** O palpite só vale sozinho quando é bom e claramente melhor que o segundo; senão, pergunte. */
export function confidentProjectMatch(matches: FuzzyProjectMatch[]): FuzzyProjectMatch | undefined {
  const [best, second] = matches;
  if (!best || best.score < 0.55) return undefined;
  if (second && best.score - second.score < 0.15) return undefined;
  return best;
}
