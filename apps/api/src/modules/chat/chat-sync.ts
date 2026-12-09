import { createLogger } from "@clarion/shared";
import { AppError } from "../../errors/app-error.js";
import { insertAttachmentsForMessages } from "../messages/messages.repository.js";
import { createSyncRun, finishSyncRun, insertNewMessages } from "../sync/sync.repository.js";
import { readEnabledChatSpace } from "./chat-messages.js";
import { normalizeChatMessage } from "./chat-normalize.js";

export async function runChatSync(
  { userId, now, accountId, trigger = "manual" }: {
    userId: string; now: Date; accountId?: string; trigger?: "manual" | "scheduled";
  },
  fetchImpl: typeof fetch = globalThis.fetch,
) {
  const { prisma } = await import("@clarion/database");
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId, provider: "chat", status: "active", ...(accountId ? { id: accountId } : {}) },
    take: 2,
    select: { id: true, externalAccountId: true },
  });
  if (accounts.length !== 1) {
    throw new AppError("Exactly one active Chat account is required", 409, "CHAT_ACCOUNT_REQUIRED", true);
  }
  const [account] = accounts;
  const run = await createSyncRun({ userId, connectedAccountId: account.id, startedAt: now, trigger });
  let messagesFetched = 0;
  const logger = createLogger({ name: "api" });

  try {
    const { selection, messages } = await readEnabledChatSpace({ userId, accountId: account.id }, fetchImpl);
    messagesFetched = messages.length;
    const normalized = new Map(messages.map((message) => [message.name, normalizeChatMessage(message, {
      connectedAccountId: account.id, spaceSelectionId: selection.id,
    })]));
    const completed = await prisma.$transaction(async (transaction) => {
      const owned = await transaction.$queryRaw<{ id: string }[]>`
        SELECT id FROM connected_accounts
        WHERE id = ${account.id}::uuid AND user_id = ${userId}::uuid
          AND provider = 'chat' AND status = 'active'
        FOR UPDATE
      `;
      if (!owned.length) {
        throw new AppError("Connected Chat account is inactive", 409, "ACCOUNT_INACTIVE", true);
      }
      const enabled = await transaction.$queryRaw<{ id: string }[]>`
        SELECT id FROM chat_space_selections
        WHERE id = ${selection.id}::uuid AND connected_account_id = ${account.id}::uuid
          AND external_space_id = ${selection.externalSpaceId} AND enabled
        FOR SHARE
      `;
      if (!enabled.length) {
        throw new AppError("Chat space selection changed", 409, "CHAT_SPACE_SELECTION_CHANGED", true);
      }

      const identity = { userId, provider: "google_chat" as const, externalAccountId: account.externalAccountId };
      const source = await transaction.source.upsert({
        where: { userId_provider_externalAccountId: identity },
        create: { ...identity, lastSyncedAt: now },
        update: { status: "active", lastSyncedAt: now },
        select: { id: true },
      });
      await transaction.connectedAccount.update({ where: { id: account.id }, data: { sourceId: source.id } });
      const space = { sourceId: source.id, externalSpaceId: selection.externalSpaceId };
      const sourceSpace = await transaction.sourceSpace.upsert({
        where: { sourceId_externalSpaceId: space },
        create: { ...space, displayName: selection.displayName },
        update: { displayName: selection.displayName },
        select: { id: true },
      });
      const inserted = await insertNewMessages([...normalized.values()].map((message) => ({
        userId, sourceId: source.id, sourceSpaceId: sourceSpace.id,
        externalId: message.externalId, conversationId: message.conversationId, sender: message.sender,
        recipients: message.recipients, subject: message.subject, content: message.content,
        sentAt: message.timestamp, metadata: message.metadata, normalizerVersion: 1,
      })), transaction);
      await insertAttachmentsForMessages(inserted.flatMap(({ id, externalId }) =>
        (normalized.get(externalId)?.attachments ?? []).map(({ attachmentId, ...attachment }) => ({
          ...attachment, externalAttachmentId: attachmentId, messageId: id, userId,
        }))), transaction);

      return finishSyncRun({
        runId: run.id, status: "succeeded", finishedAt: new Date(), messagesFetched,
        messagesStored: inserted.length, errorCode: null,
      }, transaction);
    });
    const summary = {
      status: completed.status, messagesFetched: completed.messagesFetched, messagesStored: completed.messagesStored,
    };
    logger.info(summary, "Google Chat sync finished");
    return summary;
  } catch (error) {
    const safeError = error instanceof AppError ? error : new AppError("Google Chat sync failed", 500, "CHAT_SYNC_FAILED", false);
    const summary = { status: "failed" as const, messagesFetched, messagesStored: 0 };
    try {
      await finishSyncRun({ ...summary, runId: run.id, finishedAt: new Date(), errorCode: safeError.code });
    } catch {
      throw new AppError("Could not update the Google Chat sync run", 500, "CHAT_SYNC_RUN_UPDATE_FAILED", false);
    } finally {
      logger.warn(summary, "Google Chat sync finished");
    }
    throw safeError;
  }
}
