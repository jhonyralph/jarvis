/**
 * OpenAI Realtime helpers.
 *
 * The Hub is the only process allowed to read OPENAI_API_KEY. The normal WebRTC
 * handshake is completed here and the client receives only the SDP answer; the
 * short-lived-token path remains available as a browser compatibility fallback.
 */

import { providerFetch } from "./providerFetch.js";

export const REALTIME_MODEL = process.env.JARVIS_REALTIME_MODEL || "gpt-realtime-2.1";
export const REALTIME_VOICE = process.env.JARVIS_REALTIME_VOICE || "marin";
export const REALTIME_INSTRUCTIONS = "Você é o Jarvis. Converse em português do Brasil, seja direto e útil. Para qualquer pedido, pergunta, consulta ou ação do usuário, use a ferramenta jarvis_request e aguarde o resultado. Não invente que uma tarefa foi executada; o resultado da ferramenta é a fonte de verdade.";

export type RealtimeClientSecret = {
  value: string;
  expires_at?: number;
  session?: unknown;
  model: string;
  voice: string;
};

const apiKey = (): string => process.env.OPENAI_API_KEY || process.env.JARVIS_OPENAI_API_KEY || "";

export function realtimeConfigured(): boolean {
  return !!apiKey();
}

export async function createRealtimeClientSecret(options?: { model?: string; voice?: string; instructions?: string }): Promise<RealtimeClientSecret> {
  const key = apiKey();
  if (!key) throw new Error("OPENAI_API_KEY não está configurada no Hub");
  const model = options?.model || REALTIME_MODEL;
  const voice = options?.voice || REALTIME_VOICE;
  const session: Record<string, unknown> = {
    type: "realtime",
    model,
    audio: { output: { voice } },
  };
  if (options?.instructions) session.instructions = options.instructions;
  const response = await providerFetch("Realtime", "https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "openai-safety-identifier": "jarvis-hub-owner",
    },
    body: JSON.stringify({ session }),
  });
  const raw = await response.text();
  let body: any = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { /* include only a bounded text error below */ }
  if (!response.ok) {
    const detail = typeof body?.error?.message === "string" ? body.error.message : raw.slice(0, 300);
    throw new Error(`Realtime não disponível (HTTP ${response.status})${detail ? `: ${detail}` : ""}`);
  }
  if (!body || typeof body.value !== "string" || !body.value) throw new Error("Resposta do Realtime não trouxe um client secret");
  return { value: body.value, expires_at: typeof body.expires_at === "number" ? body.expires_at : undefined, session: body.session, model, voice };
}

/**
 * Completes the WebRTC handshake on the Hub instead of from a browser/WebView.
 * This is the unified server-side flow documented by OpenAI: the long-lived
 * key stays here and the client receives only the SDP answer.
 */
export async function createRealtimeCall(sdp: string, options?: { model?: string; voice?: string; instructions?: string }): Promise<string> {
  const key = apiKey();
  if (!key) throw new Error("OPENAI_API_KEY não está configurada no Hub");
  if (typeof sdp !== "string" || !sdp.trim()) throw new Error("A oferta SDP do Realtime está vazia");
  if (sdp.length > 128 * 1024) throw new Error("A oferta SDP do Realtime é grande demais");
  const model = options?.model || REALTIME_MODEL;
  const voice = options?.voice || REALTIME_VOICE;
  const session: Record<string, unknown> = {
    type: "realtime",
    model,
    audio: { output: { voice } },
    instructions: options?.instructions || REALTIME_INSTRUCTIONS,
  };
  const form = new FormData();
  form.set("sdp", sdp);
  form.set("session", JSON.stringify(session));
  const response = await providerFetch("Realtime", "https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "openai-safety-identifier": "jarvis-hub-owner",
    },
    body: form,
  });
  const raw = await response.text();
  if (!response.ok) {
    let detail = raw.slice(0, 300);
    try {
      const body = raw ? JSON.parse(raw) : null;
      if (typeof body?.error?.message === "string") detail = body.error.message;
    } catch { /* include the bounded text response below */ }
    throw new Error(`Realtime não disponível (HTTP ${response.status})${detail ? `: ${detail}` : ""}`);
  }
  if (!raw.trim()) throw new Error("A resposta do Realtime não trouxe o SDP");
  return raw;
}
