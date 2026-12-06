import type { NormalizedMessage } from "@clarion/shared";
import type { GmailMessage, GmailMessagePart } from "./gmail-client.js";

export const NORMALIZER_VERSION = 1;

function addressFromHeader(value: string): string | undefined {
  const candidate = (/<([^<>]+)>/.exec(value)?.[1] ?? value).trim();
  return /^[^\s<>@,;]+@[^\s<>@,;]+$/.test(candidate) ? candidate.toLowerCase() : undefined;
}

function recipientAddresses(value: string): string[] {
  // Keep commas inside quoted display names and angle brackets out of the separator list.
  const entries = value.match(/(?:"(?:[^"\\]|\\.)*"|<[^<>]*>|[^,"<])+/g);
  return (entries ?? []).flatMap((entry) => {
    const address = addressFromHeader(entry);
    return address ? [address] : [];
  });
}

function decodeBody(data?: string): string | undefined {
  if (!data || !/^[A-Za-z0-9_-]+={0,2}$/.test(data) || (data.includes("=") && data.length % 4 !== 0)) {
    return undefined;
  }

  const bytes = Buffer.from(data, "base64url");
  return bytes.toString("base64url") === data.replace(/=+$/, "") ? bytes.toString("utf8") : undefined;
}

const entities: Record<string, string> = {
  "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " ",
};

function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<\/?([a-z][\w:-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|<![^>]*>/gi, (_tag, name?: string) =>
      name && /^(?:address|article|blockquote|br|div|h[1-6]|hr|li|ol|p|pre|section|table|tr|ul)$/i.test(name)
        ? "\n"
        : "",
    )
    .replace(/&(?:amp|lt|gt|quot|nbsp);|&#39;/gi, (entity) => entities[entity.toLowerCase()]);
}

function cleanContent(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.replace(/[^\S\r\n]+/g, " ").trim();
    if (/^On\s+.+\s+wrote:$/i.test(line) || line.startsWith("-----Original Message-----")) {
      break;
    }
    if (!line.startsWith(">")) {
      lines.push(line);
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function readParts(payload?: GmailMessagePart) {
  let plain: string | undefined;
  let html: string | undefined;
  const attachments: NormalizedMessage["attachments"] = [];

  function visit(part: GmailMessagePart): void {
    const mimeType = part.mimeType?.split(";")[0].trim().toLowerCase();
    if (part.filename) {
      attachments.push({
        filename: part.filename,
        mimeType: mimeType || "application/octet-stream",
        sizeBytes: part.body?.size ?? null,
        attachmentId: part.body?.attachmentId ?? null,
      });
      return;
    }

    if (mimeType === "text/plain") {
      plain ??= decodeBody(part.body?.data);
    } else if (mimeType === "text/html") {
      html ??= decodeBody(part.body?.data);
    }
    part.parts?.forEach(visit);
  }

  if (payload) {
    visit(payload);
  }
  return { content: cleanContent(plain ?? htmlToText(html ?? "")), attachments };
}

export function normalizeGmailMessage(
  raw: GmailMessage,
  { connectedAccountId }: { connectedAccountId: string },
): NormalizedMessage {
  const timestamp = new Date(Number(raw.internalDate));
  if (!raw.internalDate?.trim() || !Number.isFinite(timestamp.getTime())) {
    throw new Error("Gmail message has a missing or invalid internalDate");
  }

  const headers = new Map(raw.payload?.headers?.map(({ name, value }) => [name.toLowerCase(), value]));
  const from = headers.get("from") ?? "";
  const recipients = [...new Set([
    ...recipientAddresses(headers.get("to") ?? ""),
    ...recipientAddresses(headers.get("cc") ?? ""),
  ])];

  return {
    source: "gmail",
    connectedAccountId,
    externalId: raw.id,
    conversationId: raw.threadId,
    sender: addressFromHeader(from) ?? from.trim(),
    recipients,
    subject: headers.get("subject")?.trim() ?? null,
    timestamp,
    ...readParts(raw.payload),
    metadata: { labelIds: raw.labelIds?.slice() ?? [], snippetLength: raw.snippet?.length ?? 0 },
  };
}
