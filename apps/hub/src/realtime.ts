/**
 * OpenAI Realtime helpers.
 *
 * The Hub is the only process allowed to read OPENAI_API_KEY. Clients receive
 * a short-lived client secret and connect directly to the Realtime WebRTC
 * endpoint; the long-lived key never leaves this process.
 */

export const REALTIME_MODEL = process.env.JARVIS_REALTIME_MODEL || "gpt-realtime-2.1";
export const REALTIME_VOICE = process.env.JARVIS_REALTIME_VOICE || "marin";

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
  const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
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
