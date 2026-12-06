import { randomUUID } from "node:crypto";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { upsertGoogleAccount } from "../src/modules/accounts/accounts.repository.js";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import { currentExtractionVersion } from "../src/modules/extraction/extractions.repository.js";
import { buildRecords } from "../src/modules/records/build-records.js";
import { sourceOf, storeRecord, type RecordKind } from "../src/modules/records/records.repository.js";
import { runRecordBuildCommand } from "../src/scripts/build-records.js";

const users: string[] = [];
const network = vi.fn<typeof fetch>();
const firstStart = new Date("2038-05-18T09:00:00Z");
const subject = "Private fixture source subject";
const sender = "private-sender@example.test";
const privateName = "Private fixture exhibit";
const privateUrl = "https://example.test/private-fixture";

type ExtractionFields = Partial<Pick<Awaited<ReturnType<typeof prisma.messageExtraction.create>>,
  "name" | "startsAt" | "endsAt" | "timezoneName" | "organizer" | "location" | "registrationDeadline" |
  "registrationUrl" | "applicationDeadline" | "applicationDeadlineDate" | "status" | "extractorVersion"
>>;

beforeEach(() => {
  network.mockReset().mockRejectedValue(new Error("Unexpected network call"));
  vi.stubGlobal("fetch", network);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
  expect(network).not.toHaveBeenCalled();
});

afterAll(() => prisma.$disconnect());

async function fixture() {
  const email = `records-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  users.push(userId);
  const account = await upsertGoogleAccount({
    userId, externalAccountId: randomUUID(), email, grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    encryptedRefreshToken: encryptToken("fixture", Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64")),
  });
  const { sourceId } = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: account.id } });
  if (!sourceId) {
    throw new Error("Fixture source missing");
  }
  return {
    userId,
    async extraction(kind: RecordKind, fields: ExtractionFields = {}) {
      const message = await prisma.message.create({
        data: { userId, sourceId, subject, sender, sentAt: firstStart, externalId: randomUUID(), content: "Private fixture text" },
      });
      return prisma.messageExtraction.create({
        data: {
          userId, messageId: message.id, kind, status: "extracted", extractorVersion: currentExtractionVersion(),
          name: privateName, startsAt: kind === "event" ? firstStart : null, ...fields,
        },
      });
    },
  };
}

const noWork = { scanned: 0, created: 0, skipped: 0, flagged: 0 };

test("copies an eligible event once and exposes the source trail only to its owner", async () => {
  const owner = await fixture();
  const other = await fixture();
  const extraction = await owner.extraction("event", {
    organizer: "Fixture organizer", endsAt: new Date("2038-05-18T10:00:00Z"),
    timezoneName: "Asia/Kolkata", location: "Fixture hall", registrationDeadline: firstStart, registrationUrl: privateUrl,
  });
  expect(await buildRecords({ kind: "event", userId: owner.userId })).toEqual({ ...noWork, scanned: 1, created: 1 });
  const row = await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: extraction.id } });
  expect(row).toMatchObject({
    userId: owner.userId, sourceMessageId: extraction.messageId, name: extraction.name, organizer: extraction.organizer,
    startsAt: extraction.startsAt, endsAt: extraction.endsAt, timezoneName: extraction.timezoneName,
    location: extraction.location, registrationDeadline: extraction.registrationDeadline, registrationUrl: extraction.registrationUrl,
  });
  expect(await sourceOf(row.id, owner.userId)).toEqual({ subject, sender, sentAt: firstStart });
  expect(await sourceOf(row.id, other.userId)).toBeNull();
  expect(await buildRecords({ kind: "event", userId: owner.userId })).toEqual(noWork);
  expect(await prisma.eventRecord.count({ where: { userId: owner.userId } })).toBe(1);
});

test("copies a calendar deadline and rejects a row with both deadline fields", async () => {
  const owner = await fixture();
  const date = new Date("2038-05-18T00:00:00Z");
  const valid = await owner.extraction("opportunity", { applicationDeadlineDate: date });
  const invalid = await owner.extraction("opportunity", { applicationDeadlineDate: date, applicationDeadline: firstStart });
  expect(await buildRecords({ kind: "opportunity", userId: owner.userId, batchSize: 1 }))
    .toEqual({ ...noWork, scanned: 2, created: 1, skipped: 1 });
  const row = await prisma.opportunityRecord.findUniqueOrThrow({ where: { sourceExtractionId: valid.id } });
  expect(row).toMatchObject({ applicationDeadline: null, applicationDeadlineDate: date, sourceMessageId: valid.messageId });
  expect(await sourceOf(row.id, owner.userId)).toEqual({ subject, sender, sentAt: firstStart });
  expect(await prisma.opportunityRecord.findUnique({ where: { sourceExtractionId: invalid.id } })).toBeNull();
});

test("does not scan versions 1 and 2 or skipped current extractions", async () => {
  const owner = await fixture();
  await owner.extraction("event", { extractorVersion: 1 });
  await owner.extraction("event", { extractorVersion: 2 });
  await owner.extraction("event", { status: "skipped" });
  expect(await buildRecords({ kind: "event", userId: owner.userId })).toEqual(noWork);
});

test("flags a normalized name with a nearby start, preserves both rows, and points to the earliest match", async () => {
  const owner = await fixture();
  const first = await owner.extraction("event", { name: "Fixture Exhibit" });
  await buildRecords({ kind: "event", userId: owner.userId });
  const firstRow = await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: first.id } });

  const second = await owner.extraction("event", { name: "  Fwd: Re: FIXTURE   EXHIBIT ", startsAt: new Date(firstStart.getTime() + 3 * 3_600_000) });
  expect(await buildRecords({ kind: "event", userId: owner.userId })).toEqual({ ...noWork, scanned: 1, created: 1, flagged: 1 });
  expect(await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: second.id } }))
    .toMatchObject({ reviewStatus: "possible_duplicate", possibleDuplicateOfId: firstRow.id, name: second.name });

  const third = await owner.extraction("event", { name: "Re: Fixture Exhibit", startsAt: firstStart });
  await buildRecords({ kind: "event", userId: owner.userId });
  expect(await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: third.id } }))
    .toMatchObject({ possibleDuplicateOfId: firstRow.id });
  expect(await prisma.eventRecord.count({ where: { userId: owner.userId } })).toBe(3);
});

test("uses matching URLs independently of names and ignores name matches with distant starts", async () => {
  const owner = await fixture();
  const first = await owner.extraction("event", { registrationUrl: privateUrl });
  await buildRecords({ kind: "event", userId: owner.userId });
  const firstRow = await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: first.id } });
  const far = new Date(firstStart.getTime() + 10 * 86_400_000);
  const distant = await owner.extraction("event", { startsAt: far });
  const urlMatch = await owner.extraction("event", { name: "Different exhibit", startsAt: far, registrationUrl: privateUrl });
  expect(await buildRecords({ kind: "event", userId: owner.userId })).toEqual({ ...noWork, scanned: 2, created: 2, flagged: 1 });
  expect(await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: distant.id } }))
    .toMatchObject({ reviewStatus: "ok", possibleDuplicateOfId: null });
  expect(await prisma.eventRecord.findUniqueOrThrow({ where: { sourceExtractionId: urlMatch.id } }))
    .toMatchObject({ reviewStatus: "possible_duplicate", possibleDuplicateOfId: firstRow.id });
});

test("does not flag name-only opportunities or link records across users", async () => {
  const owner = await fixture();
  const other = await fixture();
  await owner.extraction("opportunity", { registrationUrl: privateUrl });
  await owner.extraction("opportunity");
  await other.extraction("opportunity", { registrationUrl: privateUrl });
  expect(await buildRecords({ kind: "opportunity", userId: owner.userId })).toEqual({ ...noWork, scanned: 2, created: 2 });
  expect(await buildRecords({ kind: "opportunity", userId: other.userId })).toEqual({ ...noWork, scanned: 1, created: 1 });
});

test("rejects a mismatched owner even when the caller provides a valid extraction and message", async () => {
  const owner = await fixture();
  const other = await fixture();
  const extraction = await owner.extraction("event");
  await expect(storeRecord({
    kind: "event", userId: other.userId, messageId: extraction.messageId, extractionId: extraction.id,
  })).rejects.toThrow("RECORD_OWNER_MISMATCH");
  expect(await prisma.eventRecord.findUnique({ where: { sourceExtractionId: extraction.id } })).toBeNull();
});

test("command logs only counts", async () => {
  const { extraction, userId } = await fixture();
  const row = await extraction("event", { registrationUrl: privateUrl });
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  await runRecordBuildCommand(["event", userId]);
  expect(output).toHaveBeenCalledExactlyOnceWith("scanned 1, created 1, skipped 0, flagged 0");
  const text = JSON.stringify(output.mock.calls);
  for (const value of [privateName, privateUrl, row.id, row.messageId, userId, subject, sender]) {
    expect(text).not.toContain(value);
  }
});
