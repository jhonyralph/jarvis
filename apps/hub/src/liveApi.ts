/**
 * OpenAI GPT-Live helpers.
 *
 * This module is Hub-only. A browser or native device receives the WebRTC SDP
 * answer, never the project key or a ChatGPT credential.
 */

import { providerFetch } from "./providerFetch.js";

export const GPT_LIVE_MODEL = process.env.JARVIS_LIVE_MODEL || "gpt-live-1.1";
export const GPT_LIVE_VOICE = process.env.JARVIS_LIVE_VOICE || process.env.JARVIS_REALTIME_VOICE || "marin";
const providerIdleTimeout = Number(process.env.JARVIS_LIVE_PROVIDER_IDLE_TIMEOUT_S);
export const GPT_LIVE_PROVIDER_IDLE_TIMEOUT_S = Number.isFinite(providerIdleTimeout)
  ? Math.min(60, Math.max(5, Math.floor(providerIdleTimeout)))
  : 30;
export const GPT_LIVE_INSTRUCTIONS = "Você é o Jarvis, assistente pessoal do usuário. Converse em português do Brasil, de forma natural, clara e humana. Responda diretamente a cumprimentos e conversa casual. Delegue ao aplicativo qualquer pergunta factual atual, consulta ao contexto pessoal, pedido de execução, lembrete, agenda, arquivo ou ação. Use o resultado verificado do aplicativo para explicar o que aconteceu e nunca afirme que uma ação foi concluída sem confirmação.";

export type GPTLiveCallAnswer = {
  sessionId?: string;
  sdp: string;
  model: string;
  voice: string;
};

const apiKey = (): string => (process.env.OPENAI_API_KEY || process.env.JARVIS_OPENAI_API_KEY || "").trim();

const providerDetail = (value: unknown, key: string): string => String(value || "")
  .replaceAll(key, "[redacted]")
  .slice(0, 300);

export function gptLiveConfigured(): boolean {
  return !!apiKey();
}

/**
 * Starts a GPT-Live WebRTC session through the unified server-side endpoint.
 * The returned session id is opaque and the SDP is the only provider data sent
 * back to the client.
 */
export async function createGPTLiveCall(
  sdp: string,
  options?: { model?: string; voice?: string; instructions?: string },
): Promise<GPTLiveCallAnswer> {
  const key = apiKey();
  if (!key) throw new Error("OPENAI_API_KEY não está configurada no Hub");
  if (typeof sdp !== "string" || !sdp.trim()) throw new Error("A oferta SDP do GPT-Live está vazia");
  if (sdp.length > 128 * 1024) throw new Error("A oferta SDP do GPT-Live é grande demais");

  const model = options?.model || GPT_LIVE_MODEL;
  const voice = options?.voice || GPT_LIVE_VOICE;
  const session = {
    model,
    instructions: options?.instructions || GPT_LIVE_INSTRUCTIONS,
    // Provider standby reduces the metered inference work during silence while preserving the
    // WebRTC connection. The Hub has a separate hard idle watchdog for the long-idle case.
    idle_timeout_s: GPT_LIVE_PROVIDER_IDLE_TIMEOUT_S,
    wake_policy: { type: "speech" },
    audio: { output: { voice } },
    client: {
      data_channel: {
        allowed_client_events: ["session.thinking.append", "session.commentary.append", "session.close"],
      },
    },
    delegation: { type: "client", acknowledgement_delay_ms: 800 },
  };
  const response = await providerFetch("GPT-Live", "https://api.openai.com/v1/live/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ session, transport: { type: "webrtc", sdp } }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { /* bounded error below */ }
  if (!response.ok) {
    const detail = typeof body?.error?.message === "string" ? body.error.message : raw;
    throw new Error(`GPT-Live não disponível (HTTP ${response.status})${detail ? `: ${providerDetail(detail, key)}` : ""}`);
  }
  const answer = body?.transport?.sdp;
  if (typeof answer !== "string" || !answer.trim()) throw new Error("A resposta do GPT-Live não trouxe o SDP");
  return {
    sessionId: typeof body?.session?.id === "string" ? body.session.id : undefined,
    sdp: answer,
    model,
    voice,
  };
}
