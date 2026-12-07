import { createLogger, loadEnv, type NormalizedMessage } from "@clarion/shared";
import { AppError } from "../../errors/app-error.js";
import { findAccountForUser } from "../accounts/accounts.repository.js";
import { getFreshAccessToken } from "../accounts/accounts.service.js";
import { getMessage, getProfileHistoryId, listHistoryMessageIds, listMessageIds, type GmailMessage } from "../gmail/gmail-client.js";
import { NORMALIZER_VERSION, normalizeGmailMessage } from "../gmail/gmail-normalize.js";
import { extractUrls, type ExtractedUrl } from "../messages/url-extract.js";
import {
  completeSync, createSyncRun, existingExternalIds, findActiveGmailAccountForUser,
  finishSyncRun, markSyncAccountError, readCheckpoint, type SyncMessageRow,
} from "./sync.repository.js";

const secondsPerDay = 86_400;
const pageSize = 500;

type SyncPath = "initial" | "incremental" | "fallback";

export class SyncRunError extends AppError {
  constructor(public readonly runId: string, public readonly path: SyncPath, error: AppError) {
    super(error.message, error.statusCode, error.code, error.expose);
  }
}

export async function runSync(
  { userId, accountId, now, trigger = "manual" }: { userId: string; accountId: string; now: Date; trigger?: "manual" | "scheduled" },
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
  const previousCheckpoint = await readCheckpoint(accountId);
  const startHistoryId = previousCheckpoint?.initialSyncCompletedAt ? previousCheckpoint.lastHistoryId : null;
  let path: SyncPath = startHistoryId ? "incremental" : "initial";

  const sourceId = account.source.id;
  const run = await createSyncRun({ connectedAccountId: accountId, userId, trigger, startedAt: now });
  let messagesFetched = 0;
  try {
    const { accessToken } = await getFreshAccessToken(userId, accountId, now);
    const rows: SyncMessageRow[] = [];
    const urlsByExternalId = new Map<string, ExtractedUrl[]>();
    const attachmentsByExternalId = new Map<string, NormalizedMessage["attachments"]>();
    const seenIds = new Set<string>();

    async function stageMessages(ids: string[]) {
      const freshIds = [...new Set(ids)].filter((id) => !seenIds.has(id));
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
        urlsByExternalId.set(message.externalId, extractUrls(message.content));
        attachmentsByExternalId.set(message.externalId, message.attachments);
        rows.push({
          userId, sourceId, sourceSpaceId: null,
          externalId: message.externalId, conversationId: message.conversationId, sender: message.sender,
          recipients: message.recipients, subject: message.subject, content: message.content,
          sentAt: message.timestamp, metadata: message.metadata, normalizerVersion: NORMALIZER_VERSION,
        });
      }
    }

    let lastHistoryId: string | undefined;
    if (startHistoryId) {
      const historyIds = new Set<string>();
      try {
        for await (const page of gmailPages((pageToken) =>
          listHistoryMessageIds({ accessToken, startHistoryId, pageToken }, fetchImpl))) {
          page.messageIds.forEach((id) => historyIds.add(id));
          messagesFetched = historyIds.size;
          lastHistoryId = page.historyId;
        }
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "GMAIL_HISTORY_EXPIRED") {
          throw error;
        }
        path = "fallback";
        messagesFetched = 0;
      }
      if (path === "incremental") {
        if (typeof lastHistoryId !== "string" || !lastHistoryId) {
          throw new AppError("Gmail history cursor missing", 502, "GMAIL_REQUEST_FAILED", false);
        }
        const ids = [...historyIds];
        for (let offset = 0; offset < ids.length; offset += pageSize) {
          await stageMessages(ids.slice(offset, offset + pageSize));
        }
      }
    }

    if (path !== "incremental") {
      lastHistoryId = await getProfileHistoryId({ accessToken }, fetchImpl);
      const afterEpochSeconds = Math.floor(now.getTime() / 1000) -
        loadEnv().SYNC_INITIAL_WINDOW_DAYS * secondsPerDay;
      for await (const page of gmailPages((pageToken) =>
        listMessageIds({ accessToken, afterEpochSeconds, pageToken, maxResults: pageSize }, fetchImpl))) {
        messagesFetched += page.ids.length;
        await stageMessages(page.ids);
      }
    }

    const completed = await completeSync({
      userId, accountId, sourceId, runId: run.id, messagesFetched, rows, urlsByExternalId, attachmentsByExternalId, previousCheckpoint,
      checkpoint: {
        connectedAccountId: accountId, lastHistoryId: lastHistoryId ?? null,
        lastSuccessfulSyncAt: now,
        initialSyncCompletedAt: previousCheckpoint?.initialSyncCompletedAt ?? now,
      },
    });
    return { run: completed, path };
  } catch (error) {
    // Unexpected errors can contain provider content or database write arguments.
    const safeError = error instanceof AppError
      ? error
      : new AppError("Gmail sync failed", 500, "SYNC_FAILED", false);
    await finishSyncRun({
      runId: run.id, status: "failed", finishedAt: new Date(),
      messagesFetched, messagesStored: 0, errorCode: safeError.code,
    });
    if (safeError.code === "GMAIL_UNAUTHORIZED") {
      await markSyncAccountError(userId, accountId);
    }
    throw new SyncRunError(run.id, path, safeError);
  }
}

async function* gmailPages<T extends { nextPageToken?: string }>(
  listPage: (pageToken?: string) => Promise<T>,
): AsyncGenerator<T> {
  const seenPageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    const page = await listPage(pageToken);
    yield page;
    pageToken = page.nextPageToken;
    if (pageToken) {
      if (seenPageTokens.has(pageToken)) {
        throw new AppError("Gmail pagination did not advance", 502, "GMAIL_REQUEST_FAILED", false);
      }
      seenPageTokens.add(pageToken);
    }
  } while (pageToken);
}
