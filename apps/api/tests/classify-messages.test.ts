import { randomUUID } from "node:crypto";
import { CLASSIFIER_VERSION, ClassifierError, type Classifier } from "@clarion/ai";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { upsertGoogleAccount } from "../src/modules/accounts/accounts.repository.js";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import { classifyMessages } from "../src/modules/classification/classify-messages.js";
import { storeMessageClassification } from "../src/modules/classification/classifications.repository.js";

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
const network = vi.fn<typeof fetch>();
const input = {
  subject: "private fixture subject", sender: "private-sender@example.test", content: "private fixture content",
};
const model = "fixture-gemini-model";
const noWork = { scanned: 0, classified: 0, failed: 0 };

beforeEach(() => {
  logs.length = 0;
  network.mockReset().mockRejectedValue(new Error("Unexpected network request"));
  vi.stubGlobal("fetch", network);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  expect(network).not.toHaveBeenCalled();
});

afterAll(() => prisma.$disconnect());

async function fixture(count = 1) {
  const email = `classify-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  userIds.push(userId);
  const account = await upsertGoogleAccount({
    userId, externalAccountId: randomUUID(), email, grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    encryptedRefreshToken: encryptToken("fixture", Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64")),
  });
  const { sourceId } = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: account.id } });
  if (!sourceId) {
    throw new Error("Expected a fixture source");
  }
  const messages = await prisma.message.createManyAndReturn({
    data: Array.from({ length: count }, (_, index) => ({
      ...input, userId, sourceId, externalId: randomUUID(), sentAt: new Date(),
      subject: count === 1 ? input.subject : `${input.subject} ${index}`,
      processingStatus: "processed", normalizerVersion: 2,
    })),
  });
  return { userId, messages: messages.sort((a, b) => a.id < b.id ? -1 : 1) };
}

function mockClassifier() {
  const classify = vi.fn<Classifier["classify"]>().mockResolvedValue({ category: "event", confidence: 0.812 });
  const classifier: Classifier = { name: "gemini", model, classify };
  return { classifier, classify };
}

function findClassification(messageId: string) {
  return prisma.messageClassification.findUniqueOrThrow({
    where: { messageId_classifierVersion: { messageId, classifierVersion: CLASSIFIER_VERSION } },
  });
}

test("stores a versioned result from only the three allowed input fields and leaves the message unchanged", async () => {
  const { userId, messages: [message] } = await fixture();
  const { classifier, classify } = mockClassifier();
  expect(await classifyMessages({ userId, classifier })).toEqual({ scanned: 1, classified: 1, failed: 0 });
  expect(classify).toHaveBeenCalledExactlyOnceWith(input);
  const row = await findClassification(message.id);
  expect(row).toMatchObject({
    userId, messageId: message.id, status: "classified", category: "event",
    classifierProvider: "gemini", classifierModel: model, classifierVersion: CLASSIFIER_VERSION,
    classifiedAt: expect.any(Date), errorCode: null,
  });
  expect(row.confidence?.toFixed(3)).toBe("0.812");
  expect(await prisma.message.findUniqueOrThrow({ where: { id: message.id } })).toEqual(message);
  expect(await classifyMessages({ userId, classifier })).toEqual(noWork);
  expect(await findClassification(message.id)).toEqual(row);
  expect(classify).toHaveBeenCalledTimes(1);
});

test("records safe failures, continues the batch, and retries failed rows without duplicating them", async () => {
  const { userId, messages: [first, second, third] } = await fixture(3);
  const { classifier, classify } = mockClassifier();
  const responseText = "private provider response";
  classify.mockRejectedValueOnce(new ClassifierError("AI_REQUEST_FAILED", 429))
    .mockRejectedValueOnce(new Error(responseText));
  expect(await classifyMessages({ userId, classifier })).toEqual({ scanned: 3, classified: 1, failed: 2 });
  const failed = await findClassification(first.id);
  expect(failed).toMatchObject({
    status: "failed", errorCode: "AI_REQUEST_FAILED", category: null, confidence: null,
    classifierModel: model, classifierProvider: "gemini",
  });
  expect(await findClassification(second.id)).toMatchObject({ status: "failed", errorCode: "CLASSIFICATION_UNEXPECTED" });
  expect(await findClassification(third.id)).toMatchObject({ status: "classified" });
  expect(logs.map((line) => JSON.parse(line))).toEqual([
    expect.objectContaining({ count: 1, errorCode: "AI_REQUEST_FAILED" }),
    expect.objectContaining({ count: 1, errorCode: "CLASSIFICATION_UNEXPECTED" }),
  ]);
  for (const sensitive of [input.subject, input.sender, input.content, responseText, userId, first.id, second.id, third.id]) {
    expect(logs.join("")).not.toContain(sensitive);
  }
  expect(await classifyMessages({ userId, classifier })).toEqual({ scanned: 2, classified: 2, failed: 0 });
  expect(await findClassification(first.id)).toMatchObject({
    id: failed.id, status: "classified", category: "event", errorCode: null,
  });
  expect(await prisma.messageClassification.count({ where: { messageId: first.id } })).toBe(1);
});

test("rejects mismatched message ownership before writing a classification", async () => {
  const { messages: [message] } = await fixture();
  const { userId } = await fixture();
  await expect(storeMessageClassification({
    messageId: message.id, userId, classifiedAt: new Date(), classifierProvider: "gemini", classifierModel: model,
    outcome: { status: "classified", category: "general", confidence: 1 },
  })).rejects.toThrow("CLASSIFICATION_OWNER_MISMATCH");
  expect(await prisma.messageClassification.count({ where: { messageId: message.id } })).toBe(0);
});

test("advances by keyset in batches of one and relies on the adapter for pacing", async () => {
  const { userId, messages } = await fixture(3);
  const { classifier, classify } = mockClassifier();
  const delayMs = vi.fn(async () => undefined);
  expect(await classifyMessages({ userId, classifier, batchSize: 1, delayMs }))
    .toEqual({ scanned: 3, classified: 3, failed: 0 });
  expect(classify.mock.calls.map(([item]) => item.subject)).toEqual(messages.map(({ subject }) => subject));
  expect(delayMs).not.toHaveBeenCalled();
});

test("limits classification to the supplied user", async () => {
  const first = await fixture();
  const second = await fixture();
  const { classifier, classify } = mockClassifier();
  expect(await classifyMessages({ userId: first.userId, classifier })).toEqual({ scanned: 1, classified: 1, failed: 0 });
  expect(classify).toHaveBeenCalledTimes(1);
  expect(await findClassification(first.messages[0].id)).toMatchObject({ userId: first.userId });
  expect(await prisma.messageClassification.count({ where: { userId: second.userId } })).toBe(0);
});

test("keeps the successful result if a concurrent writer attempts to store a later failure", async () => {
  const { userId, messages: [message] } = await fixture();
  const metadata = {
    messageId: message.id, userId, classifiedAt: new Date(), classifierProvider: "gemini" as const, classifierModel: model,
  };
  await storeMessageClassification({ ...metadata, outcome: { status: "classified", category: "general", confidence: 1 } });
  const success = await findClassification(message.id);
  await expect(storeMessageClassification({
    ...metadata, outcome: { status: "failed", errorCode: "AI_REQUEST_FAILED" },
  })).resolves.toBe(false);
  expect(await findClassification(message.id)).toEqual(success);
});

test("passes Gmail messages to the classifier and excludes Google Chat messages", async () => {
  const { userId } = await fixture();
  const source = await prisma.source.create({
    data: { userId, provider: "google_chat", externalAccountId: randomUUID() },
  });
  const chat = await prisma.message.create({
    data: {
      userId, sourceId: source.id, externalId: randomUUID(), sentAt: new Date(),
      sender: "users/chat-fixture", subject: null, content: "school Chat fixture",
    },
  });
  const { classifier, classify } = mockClassifier();

  expect(await classifyMessages({ userId, classifier })).toEqual({ scanned: 1, classified: 1, failed: 0 });
  expect(classify.mock.calls).toEqual([[input]]);
  expect(await prisma.messageClassification.count({ where: { messageId: chat.id } })).toBe(0);
});
