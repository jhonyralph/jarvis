/**
 * Comandos INSTANTÂNEOS do computador por voz (teardown do OpenUltron, item 10): hora, volume, mídia,
 * travar e abrir programa — sem IA, na hora e sem custo.
 *
 * Mesma regra dos comandos da fila de fala: só vale quando a fala INTEIRA é o comando. "Abre o Spotify
 * e baixa o volume" ou "aumenta o volume do vídeo no app" têm mais do que isto sabe fazer, então
 * seguem para a IA inteiras, em vez de executar metade.
 */
import { normalizeSpoken, spokenNumber } from "./speechCommands.js";

export type PcCommand =
  | { action: "volume_set"; value: number }
  | { action: "volume_up" | "volume_down"; value: number }
  | { action: "mute" | "unmute" | "media_play_pause" | "media_next" | "media_previous" | "lock" }
  | { action: "open_app"; app: string };
/** `greeting`: só "bom dia" — vira resumo uma vez por manhã; fora disso é conversa e vai para a IA. */
export type InstantCommand = { kind: "time" } | { kind: "date" } | { kind: "brief"; greeting: boolean } | { kind: "pc"; command: PcCommand; namesPc: boolean };

const PC = "(?:computador|pc|note|notebook|maquina|windows)";
/** "no computador" no fim: dito do celular, é o que tira a dúvida sobre QUAL aparelho. */
const ON_PC = new RegExp(`^(.*?)(?: (?:n|d)?[oae] (?:meu |minha )?${PC})$`);
const POLITE = /^(?:por favor )?(.*?)(?: (?:por favor|ai|para mim|pra mim))?$/;
const STEP = 10;

const FIXED: ReadonlyArray<[RegExp, PcCommand]> = [
  [/^(?:aumenta|aumente|sobe|suba) (?:um pouco )?o (?:volume|som)(?: um pouco)?$/, { action: "volume_up", value: STEP }],
  [/^(?:abaixa|abaixe|baixa|baixe|diminui|diminua) (?:um pouco )?o (?:volume|som)(?: um pouco)?$/, { action: "volume_down", value: STEP }],
  [/^(?:volume (?:no )?maximo|(?:poe|coloca|bota) (?:o )?(?:volume|som) no maximo)$/, { action: "volume_set", value: 100 }],
  [/^(?:muta|mute|silencia|silencie|tira|tire|corta|corte|desliga|desligue) o (?:som|volume|audio)$/, { action: "mute" }],
  [/^(?:desmuta|desmute|volta|volte|liga|ligue|devolve) o (?:som|volume|audio)$/, { action: "unmute" }],
  [/^(?:pausa|pause|para|pare|continua|continue|retoma|retome|da play n|de play n|toca|toque) ?(?:a|o) (?:musica|video|midia|som|player)$/, { action: "media_play_pause" }],
  [/^(?:proxima (?:musica|faixa)|(?:pula|pule|passa|passe) (?:a |essa |esta )?(?:musica|faixa))$/, { action: "media_next" }],
  [/^(?:musica|faixa) anterior$|^volta(?:r)? (?:a |uma )(?:musica|faixa)$/, { action: "media_previous" }],
];
const LOCK = new RegExp(`^(?:trava|trave|travar|bloqueia|bloqueie|bloquear) (?:a tela|o (?:meu )?${PC}|a tela d[oae] ${PC})$`);
const SET_VOLUME = /^(?:(?:poe|ponha|coloca|coloque|bota|bote|deixa|deixe|muda|mude) )?(?:o )?(?:volume|som) (?:em|para|pra|no|a) ([a-z0-9 ]{1,30}?)(?: por ?cento)?$/;
const OPEN = /^(?:abre|abra|abrir|inicia|inicie|executa|execute) (?:o |a |os |as )?(?:programa |aplicativo |app )?([a-z0-9][a-z0-9 .+-]{1,40})$/;
/** O que "abre X" quase sempre quer dizer que NÃO é um programa instalado. */
const NOT_APP = /\b(sessao|conversa|chat|arquivo|pasta|projeto|tarefa|site|link|pagina|aba|configurac|painel|tela|terminal d|repositorio|pr|issue|email|e mail|mensagem|agenda|noticias)\b|\b(e|depois|entao|com|para|pra|que|onde|do|da|no|na)\b/;
const TIME = /^(?:que horas? (?:sao|e)(?: agora)?|(?:me )?(?:diz|diga|fala) as horas|as horas)$/;
const DATE = /^(?:que dia (?:e|eh) hoje|que dia (?:da semana )?e hoje|qual (?:e )?a data (?:de hoje|hoje)|hoje e que dia|em que dia estamos)$/;

const BRIEF = /^(?:(?:me )?(?:da|de|faz|faca|manda|mande|mostra|mostre|le|leia|quero|qual e) )?(?:o |um )?(?:meu )?(?:resumo|briefing) (?:da manha|matinal|do (?:meu )?dia|de hoje)$/;
const GREETING = /^(?:oi |ola |ei )?(?:jarvis )?bom dia(?: jarvis)?$/;

export function parseInstantCommand(text: string): InstantCommand | null {
  const raw = normalizeSpoken(text);
  if (!raw || raw.split(" ").length > 10) return null;
  const t = POLITE.exec(raw)?.[1]?.trim() || raw;
  if (TIME.test(t)) return { kind: "time" };
  if (DATE.test(t)) return { kind: "date" };
  if (BRIEF.test(t)) return { kind: "brief", greeting: false };
  if (GREETING.test(t)) return { kind: "brief", greeting: true };
  if (LOCK.test(t)) return { kind: "pc", command: { action: "lock" }, namesPc: new RegExp(PC).test(t) };
  const suffix = ON_PC.exec(t);
  const body = suffix ? suffix[1].trim() : t, namesPc = !!suffix;
  for (const [pattern, command] of FIXED) if (pattern.test(body)) return { kind: "pc", command, namesPc };
  const volume = SET_VOLUME.exec(body);
  if (volume) {
    const value = spokenNumber(volume[1]);
    return value !== undefined && value >= 0 && value <= 100 ? { kind: "pc", command: { action: "volume_set", value }, namesPc } : null;
  }
  const open = OPEN.exec(body);
  if (open && !NOT_APP.test(open[1])) return { kind: "pc", command: { action: "open_app", app: open[1].trim() }, namesPc };
  return null;
}

/** Hora/data faladas pelo relógio do Hub. */
export function sayNow(kind: "time" | "date", now = new Date()): string {
  if (kind === "date") return `Hoje é ${now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}.`;
  const h = now.getHours(), m = now.getMinutes();
  const minutes = m ? ` e ${m} ${m === 1 ? "minuto" : "minutos"}` : " em ponto";
  return h === 1 ? `É 1 hora${minutes}.` : `São ${h} horas${minutes}.`;
}

/** Falar "próxima música" por cima da música estraga o que o dono pediu: só o que é resposta é falado. */
export function pcCommandSpeaks(command: PcCommand, ok: boolean): boolean {
  return !ok || command.action === "open_app";
}
