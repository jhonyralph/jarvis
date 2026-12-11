import { extname } from "node:path";

export interface TurnAttachment {
  name: string;
  content: string;
  image?: boolean;
  binary?: boolean;
  mime?: string;
  size?: number;
  /** No ORIGINAL convertido pelo markitdown (Hub): nome do anexo Markdown gerado a partir dele. */
  convertedTo?: string;
  /** No Markdown gerado pelo markitdown: nome do documento de origem. */
  derivedFrom?: string;
}
export interface BuiltAttachments {
  agentText: string;
  showText: string;
  images?: string[];
  files?: Array<{ name: string; content?: string; path?: string; size?: number; binary?: boolean; mime?: string }>;
}

export interface AttachmentBuildOptions {
  persistMax?: number;
  inlineMax?: number;
  /** Persist an image and return the path the agent can read. */
  saveImage(name: string, bytes: Buffer): string | undefined;
  /** Persist a non-image file and return the path the agent can read. */
  saveFile?(name: string, bytes: Buffer): string | undefined;
  /** Return what the chat client can render. Hub uses /pasted; remote runners use a data URL. */
  previewImage?(name: string, bytes: Buffer, savedPath: string): string | undefined;
}

const MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml",
};

export function imageDataUrl(name: string, bytes: Buffer): string {
  const mime = MIME[extname(name).toLowerCase()] || "application/octet-stream";
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

export function buildTurnAttachments(attachments: TurnAttachment[], text: string, options: AttachmentBuildOptions): BuiltAttachments {
  if (!attachments.length) return { agentText: text, showText: text };
  const persistMax = options.persistMax ?? 256 * 1024;
  const inlineMax = options.inlineMax ?? 64 * 1024;
  const parts: string[] = [], imagePaths: string[] = [], images: string[] = [];
  const files: Array<{ name: string; content?: string; path?: string; size?: number; binary?: boolean; mime?: string }> = [];
  for (const attachment of attachments) {
    const name = String(attachment.name || (attachment.image ? "image" : "file"));
    if (attachment.image) {
      try {
        const bytes = Buffer.from(attachment.content, "base64");
        const saved = options.saveImage(name, bytes);
        if (!saved) continue;
        imagePaths.push(saved);
        const preview = options.previewImage?.(name, bytes, saved);
        if (preview) images.push(preview);
      } catch { /* invalid image attachment: omit without breaking the text turn */ }
      continue;
    }
    if (attachment.binary) {
      try {
        const bytes = Buffer.from(attachment.content, "base64");
        const saved = options.saveFile?.(name, bytes);
        if (saved) {
          parts.push([
            `--- arquivo anexado: ${name} ---`,
            `Salvo em: ${saved}`,
            `Tipo: ${attachment.mime || "application/octet-stream"} - tamanho: ${bytes.length} bytes`,
            // Com a versão Markdown junto, ler o binário de novo só gasta tokens (PDF vira imagem por página).
            attachment.convertedTo
              ? `O texto deste documento ja foi extraido em Markdown (markitdown) no anexo "${attachment.convertedTo}" abaixo: use essa versao. Abra este original so se precisar de imagem, grafico, layout ou algo que faltou no Markdown.`
              : "Use ferramentas de leitura/terminal para extrair ou analisar este arquivo; nao ha conteudo binario inline no prompt.",
          ].join("\n"));
          files.push({ name, path: saved, size: bytes.length, binary: true, mime: attachment.mime });
        } else {
          parts.push(`--- arquivo anexado: ${name} ---\nArquivo binario recebido (${bytes.length} bytes), mas este ambiente nao persistiu o anexo.`);
          files.push({ name, size: bytes.length, binary: true, mime: attachment.mime });
        }
      } catch {
        parts.push(`--- arquivo anexado: ${name} ---\nArquivo binario invalido; nao foi possivel decodificar o anexo.`);
        files.push({ name, binary: true, mime: attachment.mime });
      }
      continue;
    }
    const content = String(attachment.content ?? "");
    const bytes = Buffer.byteLength(content, "utf8");
    const label = attachment.derivedFrom ? `${name} (Markdown extraido de "${attachment.derivedFrom}" pelo markitdown)` : name;
    // O Markdown derivado é reproduzível a partir do original salvo: não vai inteiro para o histórico
    // da sessão (o store já sofreu com mensagens gigantes inline).
    const keep = (value: string): string | undefined => (!attachment.derivedFrom && bytes <= persistMax ? value : undefined);
    if (bytes > inlineMax && options.saveFile) {
      const saved = options.saveFile(name, Buffer.from(content, "utf8"));
      if (saved) {
        parts.push([
          `--- arquivo anexado: ${label} ---`,
          `Salvo em: ${saved}`,
          `Texto grande (${bytes} bytes). Leia o arquivo sob demanda em vez de carregar tudo no prompt.`,
        ].join("\n"));
        files.push({ name, path: saved, size: bytes, content: keep(content) });
        continue;
      }
    }
    parts.push(`--- arquivo anexado: ${label} ---\n${content}`);
    files.push({ name, content: keep(content), size: bytes });
  }
  if (imagePaths.length) parts.push(`Imagens anexadas - use a ferramenta de leitura para ve-las:\n${imagePaths.join("\n")}`);
  return {
    agentText: parts.length ? `${parts.join("\n\n")}\n\n${text}` : text,
    showText: text,
    images: images.length ? images : undefined,
    files: files.length ? files : undefined,
  };
}
