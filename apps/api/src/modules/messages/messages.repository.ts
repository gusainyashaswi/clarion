import type { ExtractedUrl } from "./url-extract.js";

export async function summarizeMessagesForUser(userId: string) {
  const { prisma } = await import("@clarion/database");
  const groups = await prisma.message.groupBy({
    by: ["processingStatus"],
    where: { userId },
    _count: { _all: true },
  });

  const summary = { pending: 0, processed: 0, failed: 0, total: 0 };
  for (const group of groups) {
    summary[group.processingStatus] = group._count._all;
    summary.total += group._count._all;
  }
  return summary;
}

type UrlStore = Pick<typeof import("@clarion/database").prisma, "$queryRaw" | "messageUrl">;

interface MessageUrlRow extends ExtractedUrl {
  messageId: string;
  userId: string;
}

export async function insertMessageUrls(rows: MessageUrlRow[], store?: UrlStore): Promise<number> {
  if (!rows.length) {
    return 0;
  }
  if (!store) {
    const { prisma } = await import("@clarion/database");
    return prisma.$transaction((transaction) => insertMessageUrls(rows, transaction));
  }

  const messageIds = [...new Set(rows.map(({ messageId }) => messageId))];
  const messages = await store.$queryRaw<{ id: string; user_id: string }[]>`
    SELECT id, user_id FROM messages
    WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(messageIds)}::jsonb))
    ORDER BY id
    FOR SHARE
  `;
  const owners = new Map(messages.map(({ id, user_id }) => [id, user_id]));
  if (rows.some(({ messageId, userId }) => owners.get(messageId) !== userId)) {
    throw new Error("URL user does not match the message owner");
  }

  const { count } = await store.messageUrl.createMany({ data: rows, skipDuplicates: true });
  return count;
}

type AttachmentStore = Pick<typeof import("@clarion/database").prisma, "$queryRaw" | "messageAttachment">;

interface MessageAttachmentRow {
  messageId: string;
  userId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number | null;
  externalAttachmentId: string | null;
}

export async function insertAttachmentsForMessages(rows: MessageAttachmentRow[], store?: AttachmentStore): Promise<number> {
  if (!rows.length) {
    return 0;
  }
  if (!store) {
    const { prisma } = await import("@clarion/database");
    return prisma.$transaction((transaction) => insertAttachmentsForMessages(rows, transaction));
  }

  const messageIds = [...new Set(rows.map(({ messageId }) => messageId))];
  // Serialize ownership checks and deduplication for concurrent writers of the same message.
  const messages = await store.$queryRaw<{ id: string; user_id: string }[]>`
    SELECT id, user_id FROM messages
    WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(messageIds)}::jsonb))
    ORDER BY id
    FOR NO KEY UPDATE
  `;
  const owners = new Map(messages.map(({ id, user_id }) => [id, user_id]));
  if (rows.some(({ messageId, userId }) => owners.get(messageId) !== userId)) {
    throw new Error("Attachment user does not match the message owner");
  }

  const existing = await store.messageAttachment.findMany({
    where: { messageId: { in: messageIds }, externalAttachmentId: { not: null } },
    select: { messageId: true, externalAttachmentId: true },
  });
  const seen = new Set(existing.map(({ messageId, externalAttachmentId }) => `${messageId}:${externalAttachmentId}`));
  const attachments: Omit<MessageAttachmentRow, "userId">[] = [];
  for (const { messageId, filename, mimeType, sizeBytes, externalAttachmentId } of rows) {
    if (!filename?.trim()) {
      continue;
    }
    if (externalAttachmentId !== null) {
      const key = `${messageId}:${externalAttachmentId}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
    }
    attachments.push({ messageId, filename, mimeType, sizeBytes, externalAttachmentId });
  }

  const { count } = await store.messageAttachment.createMany({ data: attachments });
  return count;
}
