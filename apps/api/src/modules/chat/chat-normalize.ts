import type { NormalizedMessage } from "@clarion/shared";
import type { ChatMessage } from "./chat-messages.js";

const entities: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&nbsp;": " ", "&#39;": "'",
};

function plainText(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<\/?(?:br|p|div|li)\b[^>]*>/gi, "\n")
    .replace(/<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\s*\/?>/gi, "")
    .replace(/&(amp|lt|gt|quot|nbsp);|&#39;/gi, (entity) => entities[entity.toLowerCase()])
    .replace(/(^|[\s(])([*_~`])([^\n]+?)\2(?=$|[\s.,!?)])/g, "$1$3")
    .trim();
}

export function normalizeChatMessage(
  raw: ChatMessage,
  { connectedAccountId, spaceSelectionId }: { connectedAccountId: string; spaceSelectionId: string },
): Extract<NormalizedMessage, { source: "google_chat" }> {
  return {
    source: "google_chat",
    connectedAccountId,
    externalId: raw.name,
    conversationId: raw.thread?.name ?? raw.name,
    sender: raw.sender.email ?? raw.sender.name,
    recipients: [],
    subject: null,
    content: plainText(raw.text),
    timestamp: new Date(raw.createTime),
    attachments: raw.attachment.flatMap((attachment) =>
      attachment.contentName && attachment.contentType
        ? [{ filename: attachment.contentName, mimeType: attachment.contentType, sizeBytes: null, attachmentId: attachment.name ?? null }]
        : []),
    metadata: { spaceSelectionId, unresolvedSender: !raw.sender.email },
  };
}
