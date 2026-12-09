import type { NormalizedMessage } from "@clarion/shared";
import { AppError } from "../../errors/app-error.js";
import { insertAttachmentsForMessages, insertMessageUrls } from "../messages/messages.repository.js";
import { PROCESSING_VERSION, type ExtractedUrl } from "../messages/url-extract.js";

type Client = typeof import("@clarion/database").prisma;
type SyncStore = Pick<Client, "message" | "syncRun" | "syncCheckpoint" | "$queryRaw">;

export interface SyncMessageRow extends Pick<NormalizedMessage,
  "externalId" | "conversationId" | "sender" | "recipients" | "subject" | "content" | "metadata"> {
  userId: string;
  sourceId: string;
  sourceSpaceId: string | null;
  sentAt: Date;
  normalizerVersion: number;
}

const runFields = {
  id: true, status: true, trigger: true, startedAt: true, finishedAt: true,
  messagesFetched: true, messagesStored: true,
} as const;

export async function findActiveGmailAccountForUser(userId: string, accountId: string) {
  const { prisma } = await import("@clarion/database");
  return prisma.connectedAccount.findUnique({
    where: {
      id: accountId, userId, status: "active", provider: "gmail",
      source: { is: { userId, provider: "gmail", status: "active" } },
    },
    select: {
      id: true, userId: true, source: { select: { id: true } },
    },
  });
}

export async function createSyncRun(data: {
  connectedAccountId: string; userId: string; trigger: "manual" | "scheduled"; startedAt: Date;
}) {
  const { prisma } = await import("@clarion/database");
  return prisma.syncRun.create({ data: { ...data, status: "running" }, select: { id: true } });
}

interface FinishRun {
  runId: string;
  status: "succeeded" | "failed";
  finishedAt: Date;
  messagesFetched: number;
  messagesStored: number;
  errorCode: string | null;
}

export async function finishSyncRun({ runId, ...data }: FinishRun, store?: SyncStore) {
  const database = store ?? (await import("@clarion/database")).prisma;
  return database.syncRun.update({ where: { id: runId }, data, select: runFields });
}

export async function existingExternalIds(sourceId: string, externalIds: string[]): Promise<Set<string>> {
  const { prisma } = await import("@clarion/database");
  const rows = await prisma.message.findMany({
    where: { sourceId, externalId: { in: externalIds } },
    select: { externalId: true },
  });
  return new Set(rows.map(({ externalId }) => externalId));
}

export async function insertMessagesIfAbsent(rows: SyncMessageRow[], store?: SyncStore): Promise<number> {
  if (!store) {
    const { prisma } = await import("@clarion/database");
    return prisma.$transaction((transaction) => insertMessagesIfAbsent(rows, transaction));
  }

  return (await insertNewMessages(rows, store)).length;
}

export async function insertNewMessages(rows: (SyncMessageRow & {
  processingStatus?: "processed"; processedAt?: Date; processingVersion?: number;
})[], store: SyncStore) {
  if (!rows.length) {
    return [];
  }

  const sourceIds = [...new Set(rows.map(({ sourceId }) => sourceId))];
  // Hold source ownership stable until the insert transaction commits.
  const sources = await store.$queryRaw<{ id: string; user_id: string }[]>`
    SELECT id, user_id FROM sources
    WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(sourceIds)}::jsonb))
    ORDER BY id
    FOR SHARE
  `;
  const owners = new Map(sources.map(({ id, user_id }) => [id, user_id]));
  if (rows.some(({ sourceId, userId }) => owners.get(sourceId) !== userId)) {
    throw new Error("Message user does not match the source owner");
  }

  return store.message.createManyAndReturn({
    data: rows,
    skipDuplicates: true,
    select: { id: true, externalId: true, userId: true },
  });
}

interface SyncCheckpoint {
  connectedAccountId: string;
  lastHistoryId: string | null;
  lastSuccessfulSyncAt: Date;
  initialSyncCompletedAt: Date;
}

export async function upsertSyncCheckpoint({ connectedAccountId, ...data }: SyncCheckpoint, store?: SyncStore) {
  const database = store ?? (await import("@clarion/database")).prisma;
  await database.syncCheckpoint.upsert({
    where: { connectedAccountId }, create: { connectedAccountId, ...data }, update: data,
    select: { id: true },
  });
}

export async function readCheckpoint(connectedAccountId: string, store?: SyncStore) {
  const database = store ?? (await import("@clarion/database")).prisma;
  return database.syncCheckpoint.findUnique({
    where: { connectedAccountId },
    select: { id: true, lastHistoryId: true, initialSyncCompletedAt: true, lastSuccessfulSyncAt: true, updatedAt: true },
  });
}

export async function completeSync(input: {
  userId: string; accountId: string; sourceId: string; runId: string;
  previousCheckpoint: Awaited<ReturnType<typeof readCheckpoint>>;
  checkpoint: SyncCheckpoint; messagesFetched: number;
  rows: SyncMessageRow[];
  urlsByExternalId: ReadonlyMap<string, ExtractedUrl[]>;
  attachmentsByExternalId: ReadonlyMap<string, NormalizedMessage["attachments"]>;
}) {
  const { prisma } = await import("@clarion/database");
  const {
    userId, accountId, sourceId, runId, previousCheckpoint, checkpoint, messagesFetched,
    rows, urlsByExternalId, attachmentsByExternalId,
  } = input;
  return prisma.$transaction(async (transaction) => {
    const inserted = await insertNewMessages(rows.map((row) => ({
      ...row, processingStatus: "processed", processedAt: checkpoint.lastSuccessfulSyncAt,
      processingVersion: PROCESSING_VERSION,
    })), transaction);
    await insertMessageUrls(inserted.flatMap(({ id, externalId, userId }) =>
      (urlsByExternalId.get(externalId) ?? []).map((url) => ({ ...url, messageId: id, userId }))), transaction);
    await insertAttachmentsForMessages(inserted.flatMap(({ id, externalId, userId }) =>
      (attachmentsByExternalId.get(externalId) ?? []).map(({ attachmentId, ...metadata }) => ({
        ...metadata, externalAttachmentId: attachmentId, messageId: id, userId,
      }))), transaction);
    // Serialize checkpoint publication and recheck the account after provider I/O.
    const accounts = await transaction.$queryRaw<{ id: string }[]>`
      SELECT id FROM connected_accounts
      WHERE id = ${accountId}::uuid AND user_id = ${userId}::uuid
        AND source_id = ${sourceId}::uuid AND status = 'active'
      FOR UPDATE
    `;
    if (!accounts.length) {
      throw new AppError("Connected account is inactive", 409, "ACCOUNT_INACTIVE", true);
    }
    const current = await readCheckpoint(accountId, transaction);
    if (current?.id !== previousCheckpoint?.id ||
        current?.lastHistoryId !== previousCheckpoint?.lastHistoryId ||
        current?.updatedAt.getTime() !== previousCheckpoint?.updatedAt.getTime()) {
      throw new AppError("Sync checkpoint changed during this run", 409, "SYNC_CHECKPOINT_CHANGED", true);
    }

    await upsertSyncCheckpoint(checkpoint, transaction);
    return finishSyncRun({
      runId, status: "succeeded", finishedAt: new Date(), messagesFetched,
      messagesStored: inserted.length, errorCode: null,
    }, transaction);
  });
}

export async function markSyncAccountError(userId: string, accountId: string): Promise<void> {
  const { prisma } = await import("@clarion/database");
  await prisma.connectedAccount.updateMany({
    where: { id: accountId, userId, status: "active" },
    data: { status: "error" },
  });
}
