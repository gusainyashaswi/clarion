import { randomUUID } from "node:crypto";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { upsertGoogleAccount } from "../src/modules/accounts/accounts.repository.js";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import * as messagesRepository from "../src/modules/messages/messages.repository.js";
import { reprocessMessages } from "../src/modules/messages/reprocess.js";
import { PROCESSING_VERSION } from "../src/modules/messages/url-extract.js";

const { logs } = vi.hoisted(() => ({ logs: [] as string[] }));
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return {
    ...shared,
    createLogger: (options?: Parameters<typeof shared.createLogger>[0]) =>
      shared.createLogger(options, { write: (line) => logs.push(line) }),
  };
});

const userIds: string[] = [];
const gmailFetch = vi.fn<typeof fetch>();
const link = "https://example.test/register?ref=apply";
const content = `Private stored fixture. Apply at ${link}&utm_source=fixture.`;
const protectedFields = {
  content, sender: "test-sender@example.test", recipients: ["test-recipient@example.test"], normalizerVersion: 2,
};
const noWork = { scanned: 0, processed: 0, failed: 0 };

beforeEach(() => {
  logs.length = 0;
  gmailFetch.mockReset().mockRejectedValue(new Error("Unexpected fetch"));
  vi.stubGlobal("fetch", gmailFetch);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});

afterAll(() => prisma.$disconnect());

async function fixture() {
  const email = `reprocess-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  userIds.push(userId);
  const { id: accountId } = await upsertGoogleAccount({
    userId, externalAccountId: randomUUID(), email, grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    encryptedRefreshToken: encryptToken("fixture", Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64")),
  });
  const { sourceId } = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } });
  if (!sourceId) {
    throw new Error("Expected a fixture source");
  }

  return {
    userId,
    createMessage: (state?: { processingVersion: number; processingStatus: "processed"; processedAt: Date }) =>
      prisma.message.create({ data: {
        userId, sourceId, externalId: randomUUID(), sentAt: new Date(), ...protectedFields, ...state,
      } }),
  };
}

function readMessage(id: string) {
  return prisma.message.findUniqueOrThrow({ where: { id }, include: { urls: true } });
}

test("processes stored URLs, preserves message data, and makes a second run a no-op without Gmail", async () => {
  const { userId, createMessage } = await fixture();
  const before = await createMessage();
  expect(before.processingVersion).toBe(0);
  expect(await reprocessMessages({ userId })).toEqual({ scanned: 1, processed: 1, failed: 0 });
  const after = await readMessage(before.id);
  expect(after).toMatchObject({
    ...protectedFields, externalId: before.externalId, userId, sourceId: before.sourceId,
    processingStatus: "processed", processingVersion: PROCESSING_VERSION, processedAt: expect.any(Date),
    urls: [{ messageId: before.id, userId, url: link }],
  });
  expect(await reprocessMessages({ userId })).toEqual(noWork);
  expect(await readMessage(before.id)).toEqual(after);
  expect(gmailFetch).not.toHaveBeenCalled();
});

test("skips the current version and preserves its processedAt timestamp", async () => {
  const { userId, createMessage } = await fixture();
  const current = await createMessage({
    processingVersion: PROCESSING_VERSION, processingStatus: "processed",
    processedAt: new Date("2026-01-01T00:00:00.137Z"),
  });
  expect(await reprocessMessages({ userId })).toEqual(noWork);
  expect(await readMessage(current.id)).toEqual({ ...current, urls: [] });
});

test("rolls back a failed URL write, continues the batch, and retries the failed message on the next run", async () => {
  const { userId, createMessage } = await fixture();
  const messages = await Promise.all([createMessage(), createMessage()]);
  const [first, second] = messages.sort((a, b) => a.id.localeCompare(b.id));
  const insert = messagesRepository.insertMessageUrls;
  vi.spyOn(messagesRepository, "insertMessageUrls").mockImplementationOnce(async (rows, store) => {
    await insert(rows, store);
    if (!store) {
      throw new Error("Expected the batch transaction");
    }
    await store.$queryRaw`SELECT 1 / 0`;
    throw new Error("Expected PostgreSQL statement to fail");
  });
  expect(await reprocessMessages({ userId })).toEqual({ scanned: 2, processed: 1, failed: 1 });
  expect(await readMessage(first.id)).toMatchObject({
    processingStatus: "failed", processingVersion: 0, processedAt: null, urls: [],
  });
  expect(await readMessage(second.id)).toMatchObject({
    processingStatus: "processed", processingVersion: PROCESSING_VERSION, urls: [{ userId, url: link }],
  });
  expect(logs.map((line) => JSON.parse(line))).toEqual([
    expect.objectContaining({ failed: 1, errorCode: "MESSAGE_REPROCESS_FAILED" }),
  ]);
  for (const sensitive of [first.id, second.id, userId, content, link]) {
    expect(logs.join("")).not.toContain(sensitive);
  }
  expect(await reprocessMessages({ userId })).toEqual({ scanned: 1, processed: 1, failed: 0 });
  expect(await readMessage(first.id)).toMatchObject({
    processingStatus: "processed", processingVersion: PROCESSING_VERSION, urls: [{ userId, url: link }],
  });
});

test("filters by user and writes each URL under its message owner", async () => {
  const first = await fixture();
  const second = await fixture();
  const a = await first.createMessage();
  const b = await second.createMessage();

  expect(await reprocessMessages({ userId: first.userId })).toEqual({ scanned: 1, processed: 1, failed: 0 });
  expect(await readMessage(b.id)).toEqual({ ...b, urls: [] });
  expect(await reprocessMessages({ userId: second.userId })).toEqual({ scanned: 1, processed: 1, failed: 0 });
  expect((await readMessage(a.id)).urls).toEqual([expect.objectContaining({ userId: a.userId, messageId: a.id })]);
  expect((await readMessage(b.id)).urls).toEqual([expect.objectContaining({ userId: b.userId, messageId: b.id })]);
});

test("advances the keyset across batches of one without processing a message twice", async () => {
  const { userId, createMessage } = await fixture();
  const messages = await Promise.all([createMessage(), createMessage(), createMessage()]);
  const insert = vi.spyOn(messagesRepository, "insertMessageUrls");

  expect(await reprocessMessages({ userId, batchSize: 1 })).toEqual({ scanned: 3, processed: 3, failed: 0 });
  expect(insert.mock.calls.map(([rows]) => rows[0].messageId)).toEqual(messages.map(({ id }) => id).sort());
  expect(await reprocessMessages({ userId, batchSize: 1 })).toEqual(noWork);
});
