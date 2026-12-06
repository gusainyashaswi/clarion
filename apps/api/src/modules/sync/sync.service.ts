import { createLogger, loadEnv } from "@clarion/shared";
import { AppError } from "../../errors/app-error.js";
import { findAccountForUser } from "../accounts/accounts.repository.js";
import { getFreshAccessToken } from "../accounts/accounts.service.js";
import { getMessage, listMessageIds, type GmailMessage } from "../gmail/gmail-client.js";
import { normalizeGmailMessage } from "../gmail/gmail-normalize.js";
import {
  completeInitialSync, createSyncRun, existingExternalIds, findActiveGmailAccountForUser,
  finishSyncRun, markSyncAccountError, type SyncMessageRow,
} from "./sync.repository.js";

const secondsPerDay = 86_400;
const pageSize = 500;

export class SyncRunError extends AppError {
  constructor(public readonly runId: string, error: AppError) {
    super(error.message, error.statusCode, error.code, error.expose);
  }
}

export async function runInitialSync(
  { userId, accountId, now }: { userId: string; accountId: string; now: Date },
  fetchImpl: typeof fetch = globalThis.fetch,
) {
  const account = await findActiveGmailAccountForUser(userId, accountId);
  if (!account?.source) {
    const owned = await findAccountForUser(userId, accountId);
    if (owned && owned.status !== "active") {
      throw new AppError("Connected account is inactive", 409, "ACCOUNT_INACTIVE", true);
    }
    throw new AppError("Connected account not found", 404, "ACCOUNT_NOT_FOUND", true);
  }
  if (account.syncCheckpoint?.initialSyncCompletedAt) {
    throw new AppError("Initial sync already completed", 409, "INITIAL_SYNC_ALREADY_DONE", true);
  }

  const sourceId = account.source.id;
  const run = await createSyncRun({ connectedAccountId: accountId, userId, trigger: "manual", startedAt: now });
  let messagesFetched = 0;
  try {
    const { accessToken } = await getFreshAccessToken(userId, accountId, now);
    const afterEpochSeconds = Math.floor(now.getTime() / 1000) -
      loadEnv().SYNC_INITIAL_WINDOW_DAYS * secondsPerDay;
    const rows: SyncMessageRow[] = [];
    const seenIds = new Set<string>();
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = await listMessageIds({ accessToken, afterEpochSeconds, pageToken, maxResults: pageSize }, fetchImpl);
      messagesFetched += page.ids.length;
      const freshIds = [...new Set(page.ids)].filter((id) => !seenIds.has(id));
      freshIds.forEach((id) => seenIds.add(id));
      const storedIds = freshIds.length ? await existingExternalIds(sourceId, freshIds) : new Set<string>();
      const newIds = freshIds.filter((id) => !storedIds.has(id));
      for (const [batchIndex, messageId] of newIds.entries()) {
        let raw: GmailMessage;
        try {
          raw = await getMessage({ accessToken, messageId }, fetchImpl);
        } catch (error) {
          createLogger({ name: "api" }).warn({
            event: "sync_message_fetch_failed", runId: run.id, batchIndex, batchSize: newIds.length,
          });
          throw error;
        }
        const message = normalizeGmailMessage(raw, { connectedAccountId: accountId });
        rows.push({
          userId: account.userId, sourceId, sourceSpaceId: null,
          externalId: message.externalId, conversationId: message.conversationId, sender: message.sender,
          recipients: message.recipients, subject: message.subject, content: message.content,
          sentAt: message.timestamp, metadata: message.metadata,
        });
      }
      pageToken = page.nextPageToken;
      if (pageToken) {
        if (seenPageTokens.has(pageToken)) {
          throw new AppError("Gmail pagination did not advance", 502, "GMAIL_REQUEST_FAILED", false);
        }
        seenPageTokens.add(pageToken);
      }
    } while (pageToken);

    return await completeInitialSync({ userId, accountId, sourceId, runId: run.id, now, messagesFetched, rows });
  } catch (error) {
    // Unexpected errors can contain provider content or database write arguments.
    const safeError = error instanceof AppError
      ? error
      : new AppError("Initial sync failed", 500, "SYNC_FAILED", false);
    await finishSyncRun({
      runId: run.id, status: "failed", finishedAt: new Date(),
      messagesFetched, messagesStored: 0, errorCode: safeError.code,
    });
    if (safeError.code === "GMAIL_UNAUTHORIZED") {
      await markSyncAccountError(userId, accountId);
    }
    throw new SyncRunError(run.id, safeError);
  }
}
