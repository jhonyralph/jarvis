/**
 * O que a fala diz no lugar de tabela, código, imagem e link — no idioma em que se fala (VOZ-00 RN-H6).
 *
 * Morava em voice-practice.ts junto do modo prática de idioma. O modo prática foi removido em
 * 2026-12-03 a pedido do dono (ele usa outras ferramentas para treinar inglês); os marcadores ficam
 * porque a fala ainda pode sair em outro idioma (ex.: `synthesize(..., { lang })`).
 */
import type { ListenLanguage } from "./voice-policy.js";

export interface SpeechMarkers { table: string; codeBlock: string; inlineCode: string; image: string; imageNamed: (alt: string) => string; link: string }

const MARKERS: Partial<Record<ListenLanguage, SpeechMarkers>> = {
  pt: { table: "(tabela no chat)", codeBlock: "(trecho de código no chat)", inlineCode: "código no chat", image: "imagem no chat", imageNamed: (a) => `imagem ${a}, no chat`, link: "link" },
  en: { table: "(table in the chat)", codeBlock: "(code in the chat)", inlineCode: "code in the chat", image: "image in the chat", imageNamed: (a) => `image ${a}, in the chat`, link: "link" },
  es: { table: "(tabla en el chat)", codeBlock: "(código en el chat)", inlineCode: "código en el chat", image: "imagen en el chat", imageNamed: (a) => `imagen ${a}, en el chat`, link: "enlace" },
};

/** Marcadores do idioma; idiomas sem tradução própria usam os do inglês. */
export function speechMarkers(lang: ListenLanguage = "pt"): SpeechMarkers {
  return MARKERS[lang] || MARKERS.en!;
}
