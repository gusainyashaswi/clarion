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
