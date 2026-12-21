/**
 * Perguntas faladas pendentes ("continuar ou nova?", "onde continuar?", cartão de decisão aberto).
 *
 * Duas regras, as duas vindas do teardown do OpenUltron (docs/research/openultron-teardown.md, #3 e #5):
 * - PRAZO: uma pergunta que ninguém respondeu em 2 minutos deixa de valer. Antes ela ficava aberta
 *   para sempre, e um "nova" ou "continuar" dito muito depois, sobre outro assunto, era lido como a
 *   resposta.
 * - VOZ DO DONO: com voz cadastrada, só ela responde a uma pergunta aberta, mesmo com o portão geral
 *   de voz desligado. Um "sim" de outra pessoa na sala não aprova nada. Sem voz cadastrada, nada muda
 *   (ninguém é trancado do lado de fora).
 */

export const VOICE_QUESTION_TTL_MS = 120_000;

/** A pergunta feita em `askedAt` já venceu em `now`? Sem horário válido conta como vencida. */
export function voiceQuestionExpired(askedAt: number | undefined, now: number, ttlMs = VOICE_QUESTION_TTL_MS): boolean {
  if (typeof askedAt !== "number" || !Number.isFinite(askedAt)) return true;
  return now - askedAt > ttlMs;
}

export interface VoiceAnswerEvidence {
  /** Portão geral de voz ligado (ele já recusa voz desconhecida em qualquer fala). */
  gate: boolean;
  /** Há pelo menos uma voz cadastrada. */
  enrolled: boolean;
  /** A fala bateu com uma voz cadastrada. */
  known: boolean;
  /** Há uma pergunta aberta esperando resposta nesta sessão. */
  questionPending: boolean;
}

/** Esta fala deve ser recusada como resposta? Só quando o portão geral ainda não a recusou. */
export function voiceAnswerRefused(e: VoiceAnswerEvidence): boolean {
  return e.questionPending && e.enrolled && !e.known && !e.gate;
}
