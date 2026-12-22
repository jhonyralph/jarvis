/**
 * Resumo da manhã (teardown do OpenUltron, item 11): clima, agenda, e-mail, notícias e o que ficou
 * esperando o dono. SEM IA: cada parte vem de uma fonte que o Jarvis já lê, então sai na hora, não
 * gasta plano e não tem o que inventar.
 *
 * Cada parte roda sozinha, com prazo próprio. Fonte que não existe some do texto; fonte que FALHOU é
 * dita ("Não consegui ver: e-mail"), para o silêncio nunca parecer "não tem nada".
 */
import { neutralizeUntrusted, type NewsReport, type OpenMeteoWeatherData } from "@jarvis/core";

export interface BriefEvent { title: string; startAt: number; endAt: number; allDay?: boolean; location?: string }
export interface BriefMail { rows: Array<{ from: string; subject: string }>; more: boolean; detail: boolean }
export interface BriefWork { questions: string[]; approvals: string[]; stopped: string[] }
/** `null` = a fonte não está configurada: a parte some. Exceção = falhou: a parte é avisada. */
export interface BriefSources {
  weather?: (signal: AbortSignal) => Promise<OpenMeteoWeatherData | null>;
  calendar?: (signal: AbortSignal) => Promise<BriefEvent[] | null>;
  mail?: (signal: AbortSignal) => Promise<BriefMail | null>;
  news?: (signal: AbortSignal) => Promise<{ date: string; reports: NewsReport[] } | null>;
  work?: (signal: AbortSignal) => Promise<BriefWork | null>;
}
export interface MorningBrief {
  /** Texto da tela (Markdown). */
  text: string;
  /** Texto falado: curto, sem símbolo nem lista. */
  spoken: string;
  parts: string[];
  failed: string[];
}

interface Part { lines: string[]; spoken: string }
const LABEL = { weather: "clima", calendar: "agenda", mail: "e-mail", news: "notícias", work: "pendências" } as const;
type PartName = keyof typeof LABEL;
const TITLE: Record<PartName, string> = { weather: "Clima", calendar: "Agenda de hoje", mail: "E-mail", news: "Notícias", work: "Esperando você" };
export const BRIEF_PART_TIMEOUT_MS = 10_000;
const LIST_MAX = 5;

/** Título de convite, assunto e manchete são de terceiros: uma linha, curta, sem ordem para IA nem Markdown. */
function clean(value: unknown, max = 120): string {
  const text = neutralizeUntrusted(String(value ?? "")).text.replace(/[\r\n\t]+/g, " ").replace(/[*_`#<>[\]|\\]/g, "").replace(/\s{2,}/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
/** Remetente sem o endereço: "Ana Souza <ana@x>" → "Ana Souza". */
const sender = (from: string): string => clean(from.replace(/<[^>]*>/g, "").replace(/"/g, "") || from, 60);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const clock = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const spokenClock = (ms: number): string => { const d = new Date(ms), m = d.getMinutes(), h = d.getHours(); return `${h} ${h === 1 ? "hora" : "horas"}${m ? ` e ${m}` : ""}`; };
const at = (ms: number): string => `${new Date(ms).getHours() === 1 ? "à" : "às"} ${spokenClock(ms)}`;

export function dateKey(d: Date): string { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
export function endOfDay(now: Date): number { const d = new Date(now); d.setHours(23, 59, 59, 999); return d.getTime(); }

function sky(code: number | null): string {
  if (code === null) return "";
  if (code === 0) return "céu limpo";
  if (code <= 2) return "poucas nuvens";
  if (code === 3) return "nublado";
  if (code === 45 || code === 48) return "neblina";
  if (code >= 51 && code <= 57) return "garoa";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "chuva";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "neve";
  return code >= 95 ? "tempestade" : "";
}

function weatherPart(data: OpenMeteoWeatherData, now: Date): Part {
  const until = endOfDay(now), from = now.getTime() - 60 * 60_000;
  const hours = data.hourly.filter((h) => h.validAt >= from && h.validAt <= until);
  const nowC = data.current.temperatureC, temps = [...hours.map((h) => h.temperatureC), nowC].filter((t): t is number => t !== null);
  if (!temps.length) throw new Error("previsão sem temperatura");
  const max = Math.round(Math.max(...temps)), min = Math.round(Math.min(...temps));
  const rain = hours.filter((h) => h.precipitationProbabilityPercent !== null)
    .sort((a, b) => b.precipitationProbabilityPercent! - a.precipitationProbabilityPercent! || a.validAt - b.validAt)[0];
  const rainPct = Math.round(rain?.precipitationProbabilityPercent ?? 0), wet = rainPct >= 30;
  const wind = Math.round(Math.max(0, ...hours.map((h) => h.windSpeedKmh ?? 0)));
  const condition = sky(data.current.weatherCode);
  const line = [
    nowC === null ? "" : `Agora ${Math.round(nowC)} °C${condition ? `, ${condition}` : ""}`,
    `mínima ${min} °C e máxima ${max} °C até o fim do dia`,
    wet ? `chuva: ${rainPct}% por volta das ${clock(rain!.validAt)}` : "sem previsão de chuva",
    ...(wind >= 40 ? [`vento de até ${wind} km/h`] : []),
  ].filter(Boolean).join(" · ");
  const spoken = `${nowC === null ? "Hoje" : `Agora faz ${plural(Math.round(nowC), "grau", "graus")}`}, com máxima de ${max}${wet ? ` e ${rainPct} por cento de chance de chuva perto ${new Date(rain!.validAt).getHours() === 1 ? "da" : "das"} ${spokenClock(rain!.validAt)}` : " e sem chuva"}.`;
  return { lines: [line], spoken };
}

function calendarPart(events: BriefEvent[], now: Date): Part {
  const until = endOfDay(now);
  const today = events.filter((e) => e.endAt > now.getTime() && e.startAt <= until)
    .sort((a, b) => Number(!!b.allDay) - Number(!!a.allDay) || a.startAt - b.startAt);
  if (!today.length) return { lines: ["Nada marcado."], spoken: "Sua agenda está livre." };
  const lines = today.slice(0, LIST_MAX).map((e) => `${e.allDay ? "dia todo" : clock(e.startAt)} · ${clean(e.title) || "Ocupado"}${e.location ? ` (${clean(e.location, 60)})` : ""}`);
  if (today.length > LIST_MAX) lines.push(`e mais ${today.length - LIST_MAX}`);
  const timed = today.find((e) => !e.allDay && e.startAt >= now.getTime());
  const lead = `Você tem ${plural(today.length, "compromisso", "compromissos")} hoje`;
  return { lines, spoken: timed ? `${lead}; o próximo é ${clean(timed.title, 60) || "um horário ocupado"}, ${at(timed.startAt)}.` : `${lead}.` };
}

function mailPart(mail: BriefMail): Part {
  const n = mail.rows.length;
  if (!n) return { lines: ["Nada novo nos últimos dois dias."], spoken: "Nenhum e-mail novo." };
  const count = mail.more ? `${n} ou mais não lidos` : `${plural(n, "não lido", "não lidos")}`;
  // Dono desligou o e-mail para as IAs: este texto fica no histórico, que uma IA pode ler depois. Só a contagem.
  const lines = mail.detail ? [`${count}:`, ...mail.rows.slice(0, LIST_MAX).map((m) => `${sender(m.from)} · ${clean(m.subject) || "(sem assunto)"}`)] : [count];
  return { lines, spoken: `Há ${mail.more ? `${n} ou mais e-mails não lidos` : plural(n, "e-mail não lido", "e-mails não lidos")}.` };
}

function newsPart(input: { date: string; reports: NewsReport[] }, now: Date): Part | null {
  const topics = input.reports.filter((r) => r.items.length);
  if (!topics.length) return null;
  const old = input.date !== dateKey(now);
  const lines = topics.slice(0, LIST_MAX).map((r) => `${clean(r.topicName, 40)}: ${clean(r.items[0].headline)}${r.items.length > 1 ? ` (+${r.items.length - 1})` : ""}`);
  if (old) lines.unshift("Do relatório de ontem:");
  return { lines, spoken: `Nas notícias${old ? " de ontem" : ""}: ${clean(topics[0].items[0].headline, 90).replace(/[.…]+$/, "")}.` };
}

function workPart(work: BriefWork): Part | null {
  const lines = [
    ...work.questions.slice(0, LIST_MAX).map((s) => `Pergunta sem resposta em “${clean(s, 80)}”`),
    ...work.approvals.slice(0, LIST_MAX).map((s) => `Aprovação pendente: ${clean(s, 80)}`),
    ...work.stopped.slice(0, LIST_MAX).map((s) => `Rotina desligada por falhas: ${clean(s, 80)}`),
  ];
  if (!lines.length) return null;
  const said = [
    work.questions.length ? plural(work.questions.length, "pergunta", "perguntas") : "",
    work.approvals.length ? plural(work.approvals.length, "aprovação", "aprovações") : "",
    work.stopped.length ? plural(work.stopped.length, "rotina parada", "rotinas paradas") : "",
  ].filter(Boolean);
  return { lines, spoken: `Esperando você: ${said.length > 1 ? `${said.slice(0, -1).join(", ")} e ${said[said.length - 1]}` : said[0]}.` };
}

async function timed<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([run(ctrl.signal), new Promise<never>((_, reject) => { timer = setTimeout(() => { ctrl.abort(); reject(new Error("demorou demais")); }, timeoutMs); })]);
  } finally { clearTimeout(timer); }
}

export async function buildMorningBrief(sources: BriefSources, options: { now?: Date; timeoutMs?: number; onError?: (part: string, error: unknown) => void } = {}): Promise<MorningBrief> {
  const now = options.now || new Date(), timeoutMs = options.timeoutMs ?? BRIEF_PART_TIMEOUT_MS;
  const run = async <T>(name: PartName, source: ((signal: AbortSignal) => Promise<T | null>) | undefined, render: (value: T) => Part | null): Promise<{ name: PartName; part?: Part | null; failed?: true }> => {
    if (!source) return { name };
    try { const value = await timed(async (signal) => source(signal), timeoutMs); return { name, part: value === null ? null : render(value) }; }
    catch (error) { options.onError?.(LABEL[name], error); return { name, failed: true }; }
  };
  const results = await Promise.all([
    run("weather", sources.weather, (v) => weatherPart(v, now)),
    run("calendar", sources.calendar, (v) => calendarPart(v, now)),
    run("mail", sources.mail, mailPart),
    run("work", sources.work, workPart),
    run("news", sources.news, (v) => newsPart(v, now)),
  ]);
  const hour = now.getHours(), hello = hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite";
  const day = now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  const ready = results.filter((r): r is { name: PartName; part: Part } => !!r.part), failed = results.filter((r) => r.failed).map((r) => LABEL[r.name]);
  const blocks = ready.map(({ name, part }) => `**${TITLE[name]}**\n${part.lines.map((l) => `- ${l}`).join("\n")}`);
  if (failed.length) blocks.push(`Não consegui ver: ${failed.join(", ")}.`);
  if (!ready.length && !failed.length) blocks.push("Ainda não há nada para mostrar: ligue a localização e a agenda no assistente pessoal, o Gmail em Ajustes → Fontes, ou o radar de notícias.");
  return {
    text: [`${hello}! Hoje é ${day}.`, ...blocks].join("\n\n"),
    spoken: [`${hello}.`, ...ready.map((r) => r.part.spoken), ...(failed.length ? [`Não consegui ver: ${failed.join(", ")}.`] : []), ...(!ready.length && !failed.length ? ["Ainda não há fontes ligadas para o resumo."] : [])].join(" "),
    parts: ready.map((r) => r.name), failed,
  };
}
