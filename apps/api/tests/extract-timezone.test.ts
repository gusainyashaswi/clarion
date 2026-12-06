import { randomUUID } from "node:crypto";
import { CLASSIFIER_VERSION, type Extractor } from "@clarion/ai";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { extractMessages } from "../src/modules/extraction/extract-messages.js";
import { currentExtractionVersion } from "../src/modules/extraction/extractions.repository.js";

const users: string[] = [];
const localFields = {
  name: "Synthetic meeting", organizer: null, endLocal: null, location: null, timezoneName: null,
  registrationDeadlineLocal: null, registrationUrl: null,
};
const sentAt = new Date("2026-11-24T20:00:00Z");

async function fixture(content: string) {
  const { id: userId } = await prisma.user.create({ data: { email: `extract-timezone-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  return prisma.message.create({ data: {
    userId, sourceId, sender: "sender@example.test", subject: "Synthetic invitation", content, sentAt,
    externalId: randomUUID(), classifications: { create: {
      userId, category: "event", status: "classified", classifierVersion: CLASSIFIER_VERSION, classifiedAt: sentAt,
    } },
  } });
}

afterEach(async () => {
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
afterAll(() => prisma.$disconnect());

function current(messageId: string) {
  return prisma.messageExtraction.findUniqueOrThrow({
    where: { messageId_kind_extractorVersion: { messageId, kind: "event", extractorVersion: currentExtractionVersion() } },
  });
}

const cases = [
  ["November 25 at 2 PM", "2026-11-25T14:00", null, null, "2026-11-25T08:30:00Z", null],
  ["November 21, 10:00 to 14:30", "2026-11-21T10:00", "2026-11-21T14:30", null, "2026-11-21T04:30:00Z", "2026-11-21T09:00:00Z"],
  ["Tonight at 11 PM", "2026-11-25T23:00", null, null, "2026-11-25T17:30:00Z", null],
  ["January 15 at 9:00 America/New_York", "2026-01-15T09:00", null, "America/New_York", "2026-01-15T14:00:00Z", null],
  ["July 15 at 9:00 America/New_York", "2026-07-15T09:00", null, "America/New_York", "2026-07-15T13:00:00Z", null],
] as const;

test.each(cases)("converts %s to UTC", async (content, startLocal, endLocal, timezoneName, start, end) => {
  const message = await fixture(content);
  const extract = vi.fn<Extractor["extract"]>().mockResolvedValue({
    status: "extracted", fields: {
      ...localFields, startLocal, endLocal, timezoneName, registrationDeadlineLocal: "2026-11-20T18:00",
    },
  });
  const extractor: Extractor = { name: "gemini", extract };
  expect(await extractMessages({ extractor, kind: "event", userId: message.userId }))
    .toEqual({ scanned: 1, extracted: 1, skipped: 0, failed: 0 });
  expect(extract).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    referenceTimeIso: "2026-11-25T01:30:00.000+05:30",
  }));
  expect(await current(message.id)).toMatchObject({
    startsAt: new Date(start), endsAt: end ? new Date(end) : null, timezoneName: timezoneName ?? "Asia/Kolkata",
    registrationDeadline: new Date(timezoneName ? "2026-11-20T23:00:00Z" : "2026-11-20T12:30:00Z"),
    extractorVersion: 2,
  });
});

test("records NO_TIME with no fields and preserves the version 1 row byte for byte", async () => {
  const message = await fixture("The event is on November 25.");
  const legacy = await prisma.messageExtraction.create({ data: {
    messageId: message.id, userId: message.userId, status: "extracted", kind: "event", extractorVersion: 1,
    name: "Legacy", startsAt: new Date("2026-11-25T00:00:00Z"),
  } });
  expect(currentExtractionVersion()).toBe(2);
  const extractor: Extractor = { name: "gemini", extract: vi.fn().mockResolvedValue({ status: "skipped", skipReason: "NO_TIME" }) };
  expect(await extractMessages({ extractor, kind: "event", userId: message.userId }))
    .toEqual({ scanned: 1, extracted: 0, skipped: 1, failed: 0 });
  expect(await current(message.id)).toMatchObject({ status: "skipped", skipReason: "NO_TIME", name: null, startsAt: null, timezoneName: null });
  expect(await prisma.messageExtraction.findUniqueOrThrow({ where: { id: legacy.id } })).toEqual(legacy);
});

test.each(["2026-03-08T02:30", "2026-11-01T01:30"])("rejects a non-unique New York wall time %s", async (startLocal) => {
  const message = await fixture("An ambiguous synthetic invitation.");
  const extractor: Extractor = { name: "gemini", extract: vi.fn().mockResolvedValue({
    status: "extracted", fields: { ...localFields, startLocal, timezoneName: "America/New_York" },
  }) };
  expect(await extractMessages({ extractor, kind: "event", userId: message.userId }))
    .toEqual({ scanned: 1, extracted: 0, skipped: 0, failed: 1 });
  expect(await current(message.id)).toMatchObject({ status: "failed", errorCode: "AI_INVALID_OUTPUT", startsAt: null });
});
