import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";
import { upsertGoogleAccount } from "../src/modules/accounts/accounts.repository.js";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import { generateSessionToken, hashSessionToken } from "../src/modules/auth/session-token.js";
import type { GmailMessagePart } from "../src/modules/gmail/gmail-client.js";
import { NORMALIZER_VERSION } from "../src/modules/gmail/gmail-normalize.js";
import { PROCESSING_VERSION } from "../src/modules/messages/url-extract.js";
import { insertMessageUrls } from "../src/modules/messages/messages.repository.js";
import { insertMessagesIfAbsent, type SyncMessageRow } from "../src/modules/sync/sync.repository.js";

const { logLines } = vi.hoisted(() => ({ logLines: [] as string[] }));
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return {
    ...shared,
    createLogger: (options?: Parameters<typeof shared.createLogger>[0]) =>
      shared.createLogger(options, { write: (line) => logLines.push(line) }),
  };
});

const localFetch = globalThis.fetch;
const providerFetch = vi.fn<typeof fetch>();
const emails: string[] = [];
const accessToken = "fixture-sync-access-token";
const refreshToken = "fixture-sync-refresh-token";
const content = "Private fixture body";
const sender = "fixture-sender@example.test";
const sentAt = new Date("2026-12-06T02:00:00Z");
const devGoogleBase = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const tokenEndpoint = "https://oauth2.googleapis.com/token";

beforeEach(() => {
  logLines.length = 0;
  providerFetch.mockReset();
  providerFetch.mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", providerFetch);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.user.deleteMany({ where: { email: { in: emails.splice(0) } } });
});

afterAll(() => prisma.$disconnect());

async function fixture() {
  const email = `initial-sync-${randomUUID()}@example.test`;
  emails.push(email);
  const { id: userId } = await prisma.user.create({ data: { email } });
  const token = generateSessionToken();
  await prisma.session.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  const { id: accountId } = await upsertGoogleAccount({
    userId, externalAccountId: randomUUID(), email,
    grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    encryptedRefreshToken: encryptToken(refreshToken, Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64")),
  });
  const account = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  if (!account.sourceId) {
    throw new Error("Expected a fixture source");
  }
  return { userId, accountId, sourceId: account.sourceId, cookie: `clarion_session=${token}` };
}

function rawMessage(id: string, bodyText = content, parts: GmailMessagePart[] = []) {
  return {
    id, threadId: `thread-${id}`, internalDate: String(sentAt.getTime()), labelIds: ["INBOX"], snippet: "fixture snippet",
    payload: {
      mimeType: "text/plain",
      headers: [{ name: "From", value: sender }, { name: "To", value: "recipient@example.test" }],
      body: { data: Buffer.from(bodyText).toString("base64url") },
      parts,
    },
  };
}

function denyRefresh() {
  providerFetch.mockImplementation(async (url) => {
    expect(String(url)).toBe(tokenEndpoint);
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  });
}

const profileId = "private-profile-cursor";
const finalHistoryId = "private-final-cursor";

function mockMailbox({
  ids = ["first", "second"], nextPageIds = [], failureId, failureReason, unauthorized = false, historyPages = [[]], historyExpired = false, bodyText = content, parts = [],
}: { ids?: string[]; nextPageIds?: string[]; failureId?: string; failureReason?: string; unauthorized?: boolean; historyPages?: string[][]; historyExpired?: boolean; bodyText?: string; parts?: GmailMessagePart[] } = {}) {
  const fetchedIds: string[] = [];
  const pages: URL[] = [];
  const historyQueries: URLSearchParams[] = [];
  const calls: string[] = [];
  providerFetch.mockImplementation(async (input, init) => {
    if (String(input) === tokenEndpoint) {
      const params = init?.body as URLSearchParams;
      expect(params.get("refresh_token") === refreshToken).toBe(true);
      return Response.json({ access_token: accessToken, expires_in: 3600 });
    }

    const url = new URL(String(input));
    expect(url.origin).toBe("https://gmail.googleapis.com");
    expect(new Headers(init?.headers).get("authorization") === `Bearer ${accessToken}`).toBe(true);
    const resource = url.pathname.split("/").at(-1) ?? "";
    calls.push(resource);
    if (resource === "profile") {
      return Response.json({ historyId: profileId });
    }
    if (resource === "history") {
      historyQueries.push(url.searchParams);
      expect(url.searchParams.get("historyTypes")).toBe("messageAdded");
      if (unauthorized || historyExpired) {
        return new Response(null, { status: unauthorized ? 401 : 404 });
      }
      const index = Number(url.searchParams.get("pageToken") ?? 0);
      const last = index === historyPages.length - 1;
      return Response.json({
        history: historyPages[index].map((id) => ({
          messages: [{ id: "ignored-generic-id" }],
          messagesAdded: [{ message: { id } }],
        })),
        historyId: last ? finalHistoryId : undefined,
        nextPageToken: last ? undefined : String(index + 1),
      });
    }
    if (url.origin + url.pathname === devGoogleBase) {
      pages.push(url);
      if (unauthorized) {
        return new Response(accessToken, { status: 401 });
      }
      const secondPage = url.searchParams.get("pageToken") === "next";
      const items = secondPage ? nextPageIds : ids;
      return Response.json({
        messages: items.map((id) => ({ id })),
        nextPageToken: !secondPage && nextPageIds.length ? "next" : undefined,
      });
    }
    expect(url.origin + url.pathname).toMatch(/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\//);
    const id = url.pathname.split("/").at(-1) ?? "";
    fetchedIds.push(id);
    expect(url.searchParams.get("format")).toBe("full");
    if (id !== failureId) {
      return Response.json(rawMessage(id, bodyText, parts));
    }
    const privateMessage = `${content} ${sender} ${accessToken}`;
    return failureReason
      ? Response.json({ error: { errors: [{ reason: failureReason }], message: privateMessage } }, { status: 403 })
      : new Response(privateMessage, { status: 400 });
  });
  return { fetchedIds, pages, calls, historyQueries };
}

async function sync(accountId: string, cookie?: string) {
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }
    const response = await localFetch(`http://127.0.0.1:${address.port}/api/v1/sync/${accountId}`, {
      method: "POST", headers: cookie ? { cookie } : undefined,
    });
    const raw = await response.text();
    return { status: response.status, body: JSON.parse(raw), raw };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function runCount(connectedAccountId: string) {
  return prisma.syncRun.count({ where: { connectedAccountId } });
}

function messageRow(userId: string, sourceId: string, externalId: string): SyncMessageRow {
  return {
    userId, sourceId, sourceSpaceId: null, externalId, conversationId: "fixture-thread",
    sender, recipients: [], subject: null, content, sentAt, normalizerVersion: NORMALIZER_VERSION, metadata: { labelIds: [], snippetLength: 0 },
  };
}

test("runs a manual sync across pages and returns the actual counts", async () => {
  const account = await fixture();
  vi.stubEnv("SYNC_INITIAL_WINDOW_DAYS", "45");
  const { fetchedIds, pages, calls } = mockMailbox({ ids: ["first", "first"], nextPageIds: ["first", "second"] });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(result.body).toEqual({ run: {
    id: expect.any(String), status: "succeeded", trigger: "manual", startedAt: expect.any(String),
    finishedAt: expect.any(String), messagesFetched: 4, messagesStored: 2,
  } });
  expect(calls.slice(0, 2)).toEqual(["profile", "messages"]);
  expect(fetchedIds).toEqual(["first", "second"]);
  const stored = await prisma.message.findMany({
    where: { sourceId: account.sourceId },
    select: { normalizerVersion: true, processingStatus: true, processedAt: true, processingVersion: true },
  });
  expect(stored).toEqual(Array.from({ length: 2 }, () => ({
    normalizerVersion: NORMALIZER_VERSION, processingStatus: "processed",
    processedAt: new Date(result.body.run.startedAt), processingVersion: PROCESSING_VERSION,
  })));
  expect(pages.map((page) => page.searchParams.get("pageToken"))).toEqual([null, "next"]);
  expect(pages[0].searchParams.get("q")).toBe(
    `after:${Math.floor(Date.parse(result.body.run.startedAt) / 1000) - 45 * 86_400}`,
  );
});

test("stores normalized messages under the account's user and source", async () => {
  const account = await fixture();
  mockMailbox({ ids: ["first"] });
  expect((await sync(account.accountId, account.cookie)).status).toBe(200);
  const message = await prisma.message.findFirstOrThrow({
    where: { sourceId: account.sourceId }, include: { attachments: true },
  });
  expect(message).toMatchObject({
    userId: account.userId, sourceId: account.sourceId, sourceSpaceId: null, content, sentAt,
    metadata: { labelIds: ["INBOX"], snippetLength: "fixture snippet".length }, attachments: [],
  });
});

test("skips IDs that are already stored for the source", async () => {
  const account = await fixture();
  const existing = await prisma.message.create({ data: messageRow(account.userId, account.sourceId, "first") });
  const { fetchedIds } = mockMailbox();
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(result.body.run).toMatchObject({ messagesFetched: 2, messagesStored: 1 });
  expect(fetchedIds).toEqual(["second"]);
  const rows = await prisma.message.findMany({ where: { sourceId: account.sourceId }, select: { id: true, externalId: true } });
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual({ id: existing.id, externalId: "first" });
});

test("a second POST uses the pre-list cursor and picks up mail delivered during the first run", async () => {
  const account = await fixture();
  const { calls, historyQueries, fetchedIds } = mockMailbox({
    ids: [], historyPages: [["private-new-mail", "private-other-mail"]],
  });
  expect((await sync(account.accountId, account.cookie)).status).toBe(200);
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(result.body.run).toMatchObject({ status: "succeeded", messagesFetched: 2, messagesStored: 2 });
  expect(result.body.run).not.toHaveProperty("path");
  expect(calls).toEqual(["profile", "messages", "history", "private-new-mail", "private-other-mail"]);
  expect(fetchedIds).toEqual(["private-new-mail", "private-other-mail"]);
  expect(historyQueries[0].get("startHistoryId")).toBe(profileId);
  expect(await runCount(account.accountId)).toBe(2);
  expect(await checkpointFor(account.accountId)).toMatchObject({ lastHistoryId: finalHistoryId });
  expect(logLines.map((line) => JSON.parse(line))).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "incremental", messagesStored: 2 }),
  ]));
  for (const sensitive of [profileId, finalHistoryId, ...fetchedIds, content, sender, accessToken, refreshToken]) {
    expect(logLines.join("").includes(sensitive)).toBe(false);
  }
});

test("sets the first checkpoint timestamps to the successful run start", async () => {
  const account = await fixture();
  expect(await prisma.syncCheckpoint.findUnique({ where: { connectedAccountId: account.accountId } })).toBeNull();
  mockMailbox();
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  const checkpoint = await prisma.syncCheckpoint.findUniqueOrThrow({ where: { connectedAccountId: account.accountId } });
  const startedAt = new Date(result.body.run.startedAt);
  expect(checkpoint).toMatchObject({
    initialSyncCompletedAt: startedAt, lastSuccessfulSyncAt: startedAt, lastHistoryId: profileId,
  });
});

test("a failure after the first fetched message leaves no rows or checkpoint", async () => {
  const account = await fixture();
  const { fetchedIds } = mockMailbox({ failureId: "second" });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(502);
  expect(result.body.error.code).toBe("GMAIL_REQUEST_FAILED");
  expect(fetchedIds).toEqual(["first", "second"]);
  expect(await prisma.message.count({ where: { sourceId: account.sourceId } })).toBe(0);
  expect(await prisma.syncCheckpoint.findUnique({ where: { connectedAccountId: account.accountId } })).toBeNull();
  expect(await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } }))
    .toMatchObject({ status: "failed", errorCode: "GMAIL_REQUEST_FAILED", messagesFetched: 2, messagesStored: 0 });
});

test("records a failed run when refreshing the access token fails", async () => {
  const account = await fixture();
  denyRefresh();
  expect((await sync(account.accountId, account.cookie)).status).toBe(502);
  expect(await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } }))
    .toMatchObject({ status: "failed", errorCode: "OAUTH_REFRESH_FAILED", messagesFetched: 0, messagesStored: 0 });
  expect(await prisma.syncCheckpoint.findUnique({ where: { connectedAccountId: account.accountId } })).toBeNull();
});

test("records Gmail 401 and marks the account as errored", async () => {
  const account = await fixture();
  mockMailbox({ unauthorized: true });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(401);
  expect(result.body.error.code).toBe("GMAIL_UNAUTHORIZED");
  expect(await prisma.connectedAccount.findUnique({ where: { id: account.accountId } }))
    .toMatchObject({ status: "error" });
  expect(await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } }))
    .toMatchObject({ status: "failed", errorCode: "GMAIL_UNAUTHORIZED", messagesStored: 0 });
  expect(await prisma.syncCheckpoint.findUnique({ where: { connectedAccountId: account.accountId } })).toBeNull();
});

test("rejects a mixed batch with a foreign owner and inserts nothing", async () => {
  const account = await fixture();
  const other = await fixture();
  await expect(insertMessagesIfAbsent([
    messageRow(account.userId, account.sourceId, "valid"),
    messageRow(other.userId, account.sourceId, "foreign"),
  ])).rejects.toThrow("Message user does not match the source owner");
  expect(await prisma.message.count({ where: { sourceId: account.sourceId } })).toBe(0);
});

test("rejects a disconnected account without a run", async () => {
  const account = await fixture();
  await prisma.connectedAccount.update({ where: { id: account.accountId }, data: { status: "disconnected" } });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(409);
  expect(result.body.error.code).toBe("ACCOUNT_INACTIVE");
  expect(await runCount(account.accountId)).toBe(0);
  expect(providerFetch).not.toHaveBeenCalled();
});

test("hides another user's account and creates no run", async () => {
  const account = await fixture();
  const other = await fixture();
  const result = await sync(account.accountId, other.cookie);
  expect(result.status).toBe(404);
  expect(result.body.error.code).toBe("ACCOUNT_NOT_FOUND");
  expect(await runCount(account.accountId)).toBe(0);
  expect(providerFetch).not.toHaveBeenCalled();
});

test("rejects malformed account IDs", async () => {
  const account = await fixture();
  const result = await sync("invalid-uuid", account.cookie);
  expect(result.status).toBe(400);
  expect(result.body.error.code).toBe("VALIDATION_ERROR");
});

test("omits message content and sender addresses from run records and responses", async () => {
  const account = await fixture();
  mockMailbox({ ids: ["first"] });
  const result = await sync(account.accountId, account.cookie);
  const run = await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } });
  expect(run).not.toHaveProperty("content");
  expect(result.body.run).not.toHaveProperty("content");
  expect(result.body.run).not.toHaveProperty("errorCode");
  expect(result.raw.includes(sender)).toBe(false);
  expect(result.raw.includes(content)).toBe(false);
});

test("logs safe run diagnostics for provider failures", async () => {
  const account = await fixture();
  mockMailbox({ failureId: "second" });
  expect((await sync(account.accountId, account.cookie)).status).toBe(502);
  const run = await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } });
  const warnings = logLines.map((line) => JSON.parse(line)).filter(({ level, event }) => level === 40 && event === undefined);
  expect(warnings).toEqual([expect.objectContaining({
    runId: run.id, errorCode: "GMAIL_REQUEST_FAILED", path: "initial", msg: "Gmail sync failed",
  })]);
  expect(warnings[0]).not.toHaveProperty("err");
  for (const sensitive of [content, sender, accessToken, refreshToken]) {
    expect(logLines.join("").includes(sensitive)).toBe(false);
  }
});

test("keeps Gmail diagnostics out of the response and logs the failed fetch position", async () => {
  const account = await fixture();
  const messageId = "private-message-fixture";
  const reason = "userRateLimitExceeded";
  mockMailbox({ ids: ["first", messageId], failureId: messageId, failureReason: reason });

  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(502);
  expect(result.body).toEqual({ error: { code: "GMAIL_REQUEST_FAILED", message: "Internal server error" } });
  expect(result.raw.includes("403")).toBe(false);
  expect(result.raw.includes(reason)).toBe(false);
  const run = await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } });
  const warnings = logLines.map((line) => JSON.parse(line)).filter(({ level, event }) => level === 40 && event);
  expect(warnings).toEqual([
    expect.objectContaining({ event: "gmail_request_failed", status: 403, reason }),
    expect.objectContaining({ event: "sync_message_fetch_failed", runId: run.id, batchIndex: 1, batchSize: 2 }),
  ]);
  for (const sensitive of [messageId, sender, content, accessToken, refreshToken, "format=full"]) {
    expect(logLines.join("").includes(sensitive)).toBe(false);
  }
  expect(await prisma.message.count({ where: { sourceId: account.sourceId } })).toBe(0);
  expect(await prisma.syncCheckpoint.findUnique({ where: { connectedAccountId: account.accountId } })).toBeNull();
});

const originalCursor = "private-original-cursor";
const originalSyncTime = new Date("2026-12-06T02:00:00.137Z");

function checkpointFor(connectedAccountId: string) {
  return prisma.syncCheckpoint.findUniqueOrThrow({ where: { connectedAccountId } });
}

function seedCheckpoint(connectedAccountId: string, lastHistoryId: string | null = originalCursor) {
  return prisma.syncCheckpoint.create({
    data: { connectedAccountId, lastHistoryId, initialSyncCompletedAt: originalSyncTime, lastSuccessfulSyncAt: originalSyncTime },
  });
}

test("backfills a missing cursor without changing the original initial sync time", async () => {
  const account = await fixture();
  await seedCheckpoint(account.accountId, null);
  const { calls } = mockMailbox({ ids: [] });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(calls).toEqual(["profile", "messages"]);
  expect(await checkpointFor(account.accountId)).toMatchObject({
    lastHistoryId: profileId, initialSyncCompletedAt: originalSyncTime,
    lastSuccessfulSyncAt: new Date(result.body.run.startedAt),
  });
});

test("collects history pages, skips stored IDs, and deduplicates new IDs", async () => {
  const account = await fixture();
  await seedCheckpoint(account.accountId);
  await prisma.message.create({ data: messageRow(account.userId, account.sourceId, "stored") });
  const { historyQueries, fetchedIds, calls } = mockMailbox({
    historyPages: [["stored", "new-one", "new-one"], ["new-one", "new-two"]],
  });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(result.body.run).toMatchObject({ messagesFetched: 3, messagesStored: 2 });
  expect(fetchedIds).toEqual(["new-one", "new-two"]);
  expect(calls).toEqual(["history", "history", "new-one", "new-two"]);
  expect(historyQueries.map((query) => query.get("startHistoryId"))).toEqual([originalCursor, originalCursor]);
  expect(historyQueries.map((query) => query.get("pageToken"))).toEqual([null, "1"]);
  expect(await checkpointFor(account.accountId)).toMatchObject({
    lastHistoryId: finalHistoryId, initialSyncCompletedAt: originalSyncTime,
    lastSuccessfulSyncAt: new Date(result.body.run.startedAt),
  });
});

test("advances the cursor for an empty history response", async () => {
  const account = await fixture();
  await seedCheckpoint(account.accountId);
  const { calls } = mockMailbox();
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(result.body.run).toMatchObject({ messagesFetched: 0, messagesStored: 0 });
  expect(calls).toEqual(["history"]);
  expect(await checkpointFor(account.accountId)).toMatchObject({ lastHistoryId: finalHistoryId });
});

test("recovers from expired history with a windowed re-list and preserves the initial timestamp", async () => {
  const account = await fixture();
  await seedCheckpoint(account.accountId);
  await prisma.message.create({ data: messageRow(account.userId, account.sourceId, "stored") });
  const { calls } = mockMailbox({ historyExpired: true, ids: ["stored", "missing"] });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(200);
  expect(result.body.run).toMatchObject({ trigger: "manual", messagesFetched: 2, messagesStored: 1 });
  expect(calls).toEqual(["history", "profile", "messages", "missing"]);
  expect(await checkpointFor(account.accountId)).toMatchObject({
    lastHistoryId: profileId, initialSyncCompletedAt: originalSyncTime,
  });
  expect(logLines.map((line) => JSON.parse(line))).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "fallback" }),
  ]));
});

test("an incremental fetch failure leaves the checkpoint and message storage unchanged", async () => {
  const account = await fixture();
  const checkpoint = await seedCheckpoint(account.accountId);
  mockMailbox({ historyPages: [["first", "second"]], failureId: "second" });
  expect((await sync(account.accountId, account.cookie)).status).toBe(502);
  expect(await checkpointFor(account.accountId)).toEqual(checkpoint);
  expect(await prisma.message.count({ where: { sourceId: account.sourceId } })).toBe(0);
  expect(await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } }))
    .toMatchObject({ status: "failed", errorCode: "GMAIL_REQUEST_FAILED", messagesStored: 0 });
});

test("an incremental 401 marks the account errored and retains its checkpoint", async () => {
  const account = await fixture();
  const checkpoint = await seedCheckpoint(account.accountId);
  const { calls } = mockMailbox({ unauthorized: true });
  const result = await sync(account.accountId, account.cookie);
  expect(result.status).toBe(401);
  expect(calls).toEqual(["history"]);
  expect(await checkpointFor(account.accountId)).toEqual(checkpoint);
  expect(await prisma.connectedAccount.findUniqueOrThrow({ where: { id: account.accountId } }))
    .toMatchObject({ status: "error" });
  expect(await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: account.accountId } }))
    .toMatchObject({ status: "failed", errorCode: "GMAIL_UNAUTHORIZED", messagesStored: 0 });
});

test("stores one owned URL for a new message and skips it on a repeat sync", async () => {
  const account = await fixture();
  const bodyText = "Apply https://EXAMPLE.test/form?ref=apply&utm_source=first. " +
    "Or https://example.test/form?ref=apply&fbclid=second.";
  const { fetchedIds } = mockMailbox({ ids: ["with-link"], historyPages: [["with-link"]], bodyText });
  const first = await sync(account.accountId, account.cookie);
  expect(first.status).toBe(200);
  expect(first.body.run.messagesStored).toBe(1);
  const second = await sync(account.accountId, account.cookie);
  expect(second.status).toBe(200);
  expect(second.body.run.messagesStored).toBe(0);
  expect(fetchedIds).toEqual(["with-link"]);
  const message = await prisma.message.findFirstOrThrow({
    where: { sourceId: account.sourceId }, include: { urls: true },
  });
  expect(message).toMatchObject({
    processingStatus: "processed", processingVersion: PROCESSING_VERSION,
    processedAt: new Date(first.body.run.startedAt),
  });
  expect(message.urls).toEqual([expect.objectContaining({
    userId: account.userId, messageId: message.id,
    url: "https://example.test/form?ref=apply", host: "example.test", position: 6,
  })]);
});

test("rejects a mixed URL batch with a foreign owner and inserts nothing", async () => {
  const account = await fixture();
  const other = await fixture();
  const { id: messageId } = await prisma.message.create({
    data: messageRow(account.userId, account.sourceId, "url-owner"),
  });
  const valid = { userId: account.userId, messageId, url: "https://example.test/", host: "example.test", position: 0 };
  await expect(insertMessageUrls([
    valid,
    { ...valid, url: "https://example.test/foreign", userId: other.userId },
  ])).rejects.toThrow("URL user does not match the message owner");
  expect(await prisma.messageUrl.count({ where: { messageId } })).toBe(0);
});

test("skips duplicate URL rows for the same message", async () => {
  const account = await fixture();
  const { id: messageId } = await prisma.message.create({
    data: messageRow(account.userId, account.sourceId, "url-duplicate"),
  });
  const url = { userId: account.userId, messageId, url: "https://example.test/", host: "example.test", position: 0 };
  await expect(insertMessageUrls([url])).resolves.toBe(1);
  await expect(insertMessageUrls([{ ...url, position: 7 }])).resolves.toBe(0);
  expect(await prisma.messageUrl.findMany({ where: { messageId }, select: { position: true } }))
    .toEqual([{ position: 0 }]);
});

test("stores attachment metadata once without leaking it or changing existing rows on repeat sync", async () => {
  const account = await fixture();
  const filename = "private-fixture.pdf";
  const mimeType = "application/pdf";
  const attachmentId = "private-attachment-fixture";
  const attachmentData = "cHJpdmF0ZS1hdHRhY2htZW50";
  const { fetchedIds } = mockMailbox({
    ids: ["with-attachment"], historyPages: [["with-attachment"]],
    bodyText: "See https://example.test/apply.",
    parts: [
      { filename, mimeType, body: { size: 18, attachmentId, data: attachmentData } },
      { mimeType, body: { size: 18, attachmentId: "nameless-fixture" } },
    ],
  });

  const first = await sync(account.accountId, account.cookie);
  expect(first.status).toBe(200);
  expect(first.body.run.messagesStored).toBe(1);
  const message = await prisma.message.findFirstOrThrow({
    where: { sourceId: account.sourceId }, include: { attachments: true, urls: true },
  });
  expect(message.userId).toBe(account.userId);
  expect(message.attachments).toEqual([{
    id: expect.any(String), messageId: message.id, createdAt: expect.any(Date),
    filename, mimeType, sizeBytes: 18, externalAttachmentId: attachmentId,
  }]);
  expect(message.urls).toHaveLength(1);
  const counts = () => Promise.all([
    prisma.message.count({ where: { sourceId: account.sourceId } }),
    prisma.messageUrl.count({ where: { message: { sourceId: account.sourceId } } }),
    prisma.messageAttachment.count({ where: { message: { sourceId: account.sourceId } } }),
  ]);
  const before = await counts();

  const second = await sync(account.accountId, account.cookie);
  expect(second.status).toBe(200);
  expect(second.body.run.messagesStored).toBe(0);
  expect(fetchedIds).toEqual(["with-attachment"]);
  expect(await counts()).toEqual(before);
  for (const value of [filename, mimeType, attachmentId, attachmentData]) {
    expect(first.raw + second.raw).not.toContain(value);
    expect(logLines.join("")).not.toContain(value);
  }
});
