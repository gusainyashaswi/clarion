import { randomUUID } from "node:crypto";
import { CLASSIFIER_VERSION, EXTRACTOR_VERSION, type Category, type ExtractionKind, type Extractor } from "@clarion/ai";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { extractMessages } from "../src/modules/extraction/extract-messages.js";
import { opportunityDeadlineView, storeMessageExtraction } from "../src/modules/extraction/extractions.repository.js";

const { logs } = vi.hoisted(() => ({ logs: [] as string[] }));
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return {
    ...shared,
    createLogger: (options?: Parameters<typeof shared.createLogger>[0]) =>
      shared.createLogger(options, { write: (line) => logs.push(line) }),
  };
});

const users: string[] = [];
const network = vi.fn<typeof fetch>();
const sentAt = new Date("2038-05-17T12:00:00Z");
const startLocal = "2038-05-18T09:00";
const link = "https://example.test/register";
const content = "Private fixture invitation for tomorrow.";
const sender = "private-sender@example.test";
const subject = "Private fixture subject";
const fields = {
  name: "Private fixture event", startLocal, endLocal: null, organizer: null,
  location: null, timezoneName: "America/New_York", registrationDeadlineLocal: null, registrationUrl: link,
};
const noWork = { scanned: 0, extracted: 0, skipped: 0, failed: 0 };

beforeEach(() => {
  logs.length = 0;
  network.mockReset().mockRejectedValue(new Error("Unexpected fetch"));
  vi.stubGlobal("fetch", network);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
  expect(network).not.toHaveBeenCalled();
});
afterAll(() => prisma.$disconnect());

async function fixture(categories: Category[]) {
  const { id: userId } = await prisma.user.create({ data: { email: `extract-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const messages = await Promise.all(categories.map(async (category) => {
    const message = await prisma.message.create({
      data: {
        userId, sourceId, subject, sender, content, sentAt, externalId: randomUUID(), processingStatus: "processed",
        classifications: { create: { userId, category, status: "classified", classifiedAt: sentAt, classifierVersion: CLASSIFIER_VERSION } },
        urls: { create: { userId, url: link, host: "example.test", position: 0 } },
      },
    });
    return message;
  }));
  return { userId, messages: messages.sort((a, b) => a.id < b.id ? -1 : 1) };
}

function mockExtractor() {
  const extract = vi.fn<Extractor["extract"]>().mockResolvedValue({ status: "extracted", fields });
  const extractor: Extractor = { name: "gemini", model: "fixture-model", extract };
  return { extractor, extract };
}

function extractionFor(messageId: string, kind: ExtractionKind = "event") {
  return prisma.messageExtraction.findUniqueOrThrow({
    where: { messageId_kind_extractorVersion: { messageId, kind, extractorVersion: EXTRACTOR_VERSION } },
  });
}

test("stores UTC event times, passes only allowed input fields, skips general and reruns without work", async () => {
  const { userId, messages } = await fixture(["event"]);
  await fixture(["event"]);
  const { messages: [general] } = await fixture(["general"]);
  const { extractor, extract } = mockExtractor();
  const { id } = messages[0];
  expect(await extractMessages({ userId, extractor, kind: "event" })).toEqual({ scanned: 1, extracted: 1, skipped: 0, failed: 0 });
  expect(extract).toHaveBeenCalledExactlyOnceWith({
    kind: "event", subject, sender, content, knownUrls: [link], referenceTimeIso: "2038-05-17T17:30:00.000+05:30",
  });
  expect(await extractionFor(id)).toMatchObject({
    userId, status: "extracted", startsAt: new Date("2038-05-18T13:00:00Z"),
    registrationUrl: link, extractorVersion: EXTRACTOR_VERSION,
    extractedProvider: "gemini", extractedModel: "fixture-model",
  });
  expect(await prisma.message.findUnique({ where: { id } })).toEqual(messages[0]);
  expect(await extractMessages({ userId: general.userId, extractor, kind: "event" })).toEqual(noWork);
  expect(await extractMessages({ userId, extractor, kind: "event" })).toEqual(noWork);
});

test("stores an undated event as skipped with no extraction fields", async () => {
  const { userId, messages: [message] } = await fixture(["event"]);
  const { extractor, extract } = mockExtractor();
  extract.mockResolvedValue({ status: "skipped", skipReason: "NO_DATE" });
  expect(await extractMessages({ userId, extractor, kind: "event" })).toEqual({ scanned: 1, extracted: 0, skipped: 1, failed: 0 });
  expect(await extractionFor(message.id)).toMatchObject({
    status: "skipped", skipReason: "NO_DATE", name: null, startsAt: null, organizer: null, registrationUrl: null,
  });
  expect(await extractMessages({ userId, extractor, kind: "event" })).toEqual(noWork);
});

test("stores an opportunity deadline and discards URLs absent from the message", async () => {
  const { userId, messages: [message] } = await fixture(["opportunity"]);
  const { extractor, extract } = mockExtractor();
  extract.mockResolvedValue({ status: "extracted", fields: {
    name: "Fixture internship", organizer: null, timezoneName: "Europe/Paris",
    applicationDeadlineLocal: "2038-05-18T09:00", applicationDeadlineDate: null, registrationUrl: "https://example.test/invented",
  } });
  expect(await extractMessages({ userId, extractor, kind: "opportunity" }))
    .toEqual({ scanned: 1, extracted: 1, skipped: 0, failed: 0 });
  const row = await extractionFor(message.id, "opportunity");
  expect(row).toMatchObject({
    status: "extracted", applicationDeadlineDate: null, applicationDeadline: new Date("2038-05-18T07:00:00Z"), startsAt: null, registrationUrl: null,
  });
  expect(opportunityDeadlineView(row)).toEqual({ kind: "timestamp", value: new Date("2038-05-18T07:00:00Z") });
});

test("fails invalid dates safely, continues through the cursor and retries the same row", async () => {
  const { userId, messages: [first, second] } = await fixture(["event", "event"]);
  const { extractor, extract } = mockExtractor();
  extract.mockResolvedValueOnce({ status: "extracted", fields: { ...fields, startLocal: "private-invalid-date" } });
  expect(await extractMessages({ userId, extractor, kind: "event", batchSize: 1 }))
    .toEqual({ scanned: 2, extracted: 1, skipped: 0, failed: 1 });
  const failed = await extractionFor(first.id);
  expect(failed).toMatchObject({ status: "failed", errorCode: "AI_INVALID_OUTPUT", startsAt: null, name: null });
  expect(await extractionFor(second.id)).toMatchObject({ status: "extracted" });
  expect(logs.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({ count: 1, errorCode: "AI_INVALID_OUTPUT" })]);
  for (const value of [first.id, content, sender, subject, link, "private-invalid-date"]) {
    expect(logs.join("")).not.toContain(value);
  }
  expect(await extractMessages({ userId, extractor, kind: "event" }))
    .toEqual({ scanned: 1, extracted: 1, skipped: 0, failed: 0 });
  expect(await extractionFor(first.id)).toMatchObject({ id: failed.id, status: "extracted", errorCode: null });
  expect(await prisma.messageExtraction.count({ where: { messageId: first.id } })).toBe(1);
});

test("rejects an extraction with a mismatched owner", async () => {
  const { messages: [message] } = await fixture(["event"]);
  const { userId } = await fixture([]);
  await expect(storeMessageExtraction({
    messageId: message.id, userId, kind: "event", outcome: { status: "skipped", skipReason: "NO_DATE" },
    extractedProvider: "gemini", extractedModel: "fixture-model",
  })).rejects.toThrow("EXTRACTION_OWNER_MISMATCH");
  expect(await prisma.messageExtraction.count({ where: { messageId: message.id } })).toBe(0);
});

test("stores a date-only opportunity deadline and leaves prior extraction versions untouched", async () => {
  const { userId, messages: [message] } = await fixture(["opportunity"]);
  const before = await Promise.all([1, 2].map((extractorVersion) => prisma.messageExtraction.create({
    data: { messageId: message.id, userId, kind: "opportunity", status: "skipped", skipReason: "NOT_OPPORTUNITY", extractorVersion },
  })));
  const { extractor, extract } = mockExtractor();
  extract.mockResolvedValue({ status: "extracted", fields: {
    name: "Fixture opportunity", organizer: null, registrationUrl: null, timezoneName: "America/Los_Angeles",
    applicationDeadlineLocal: null, applicationDeadlineDate: "2026-11-27",
  } });
  expect(await extractMessages({ userId, extractor, kind: "opportunity" }))
    .toEqual({ scanned: 1, extracted: 1, skipped: 0, failed: 0 });
  const row = await extractionFor(message.id, "opportunity");
  expect(row).toMatchObject({
    extractorVersion: 3, status: "extracted", applicationDeadline: null,
    applicationDeadlineDate: new Date("2026-11-27T00:00:00.000Z"),
  });
  expect(opportunityDeadlineView(row)).toEqual({ kind: "date", value: "2026-11-27" });
  expect(opportunityDeadlineView({ applicationDeadline: null, applicationDeadlineDate: null })).toBeNull();
  expect(await prisma.messageExtraction.findMany({
    where: { messageId: message.id, extractorVersion: { in: [1, 2] } }, orderBy: { extractorVersion: "asc" },
  })).toEqual(before);
});
