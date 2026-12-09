import { randomUUID } from "node:crypto";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { searchMessages } from "../src/modules/search/search.repository.js";

const users: string[] = [];
const early = new Date("2026-01-01T00:00:00Z");
const later = new Date("2026-01-02T00:00:00Z");

afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});

afterAll(() => prisma.$disconnect());

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `search-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  function data(subject: string | null, content = "", sentAt = early) {
    return {
      userId, sourceId, externalId: randomUUID(), subject, content, sentAt,
      sender: "fixture-sender@example.test", recipients: ["fixture-recipient@example.test"],
    };
  }
  return {
    userId, data,
    search: (query: string) => searchMessages({ userId, query, limit: 50 }),
  };
}

test("matches the subject and returns only the public search projection", async () => {
  const owner = await fixture();
  const { id } = await prisma.message.create({ data: owner.data("Workshop announcement") });
  expect(await owner.search("workshop")).toEqual([{
    messageId: id, subject: "Workshop announcement", sentAt: early, processingStatus: "pending", rank: expect.any(Number), classification: null,
  }]);
});

test("matches content without a matching subject or with a null subject", async () => {
  const owner = await fixture();
  await prisma.message.createMany({ data: [
    owner.data("Announcement", "Orientation registration"), owner.data(null, "Orientation"),
  ] });
  expect((await owner.search("orientation")).map(({ subject }) => subject)).toEqual(
    expect.arrayContaining(["Announcement", null]),
  );
  expect(await owner.search("orientation")).toHaveLength(2);
});

test("stems English plural terms", async () => {
  const owner = await fixture();
  const { id } = await prisma.message.create({ data: owner.data("Hackathons") });
  expect(await owner.search("hackathon")).toEqual([expect.objectContaining({ messageId: id })]);
});

test("never returns another owner's matches, including terms both owners share", async () => {
  const owner = await fixture();
  const other = await fixture();
  await prisma.message.create({ data: other.data("Scholarship lighthouse") });
  const own = await prisma.message.create({ data: owner.data("Scholarship application") });
  expect(await owner.search("lighthouse")).toEqual([]);
  expect(await owner.search("scholarship")).toEqual([expect.objectContaining({ messageId: own.id })]);
});

test("sorts by relevance before recency and breaks remaining ties by ID", async () => {
  const owner = await fixture();
  const older = await prisma.message.create({ data: owner.data("Workshop", "", early) });
  const newer = await prisma.message.create({ data: owner.data("Workshop", "", later) });
  const tied = await prisma.message.create({ data: owner.data("Workshop", "", later) });
  const relevant = await prisma.message.create({ data: owner.data("Workshop", "Workshop workshop", early) });
  const results = await owner.search("workshop");
  expect(results.map(({ messageId }) => messageId)).toEqual([relevant.id, ...[newer.id, tied.id].sort(), older.id]);
  expect(results[0].rank).toBeGreaterThan(results[1].rank);
  expect(results[1].rank).toBe(results[3].rank);
});

test("skips the database for blank or overlong queries", async () => {
  const owner = await fixture();
  const databaseQuery = vi.spyOn(prisma, "$queryRaw");
  expect(await owner.search("")).toEqual([]);
  expect(await owner.search(" \t\n ")).toEqual([]);
  await expect(owner.search("x".repeat(201))).rejects.toMatchObject({ code: "SEARCH_QUERY_TOO_LONG" });
  expect(databaseQuery).not.toHaveBeenCalled();
});

test("caps limit and offset at 50 and 1000 respectively", async () => {
  const owner = await fixture();
  await prisma.message.createMany({ data: Array.from({ length: 1052 }, (_, index) =>
    owner.data("Workshop", "", new Date(early.getTime() + index))
  ) });
  const search = { userId: owner.userId, query: "workshop", limit: 100 };
  expect(await searchMessages(search)).toHaveLength(50);
  const page = await searchMessages({ ...search, offset: 1000 });
  expect(page).toHaveLength(50);
  expect(await searchMessages({ ...search, offset: 5000 })).toEqual(page);
  expect(page[0].sentAt.getTime()).toBe(early.getTime() + 51);
});

test("treats SQL metacharacters as search text without changing messages", async () => {
  const owner = await fixture();
  const { id } = await prisma.message.create({ data: owner.data("Workshop") });
  expect(await owner.search("'; DROP TABLE messages; --")).toEqual([]);
  expect(await owner.search("workshop")).toEqual([expect.objectContaining({ messageId: id })]);
});

test("filters by processing status", async () => {
  const owner = await fixture();
  await prisma.message.create({ data: owner.data("Workshop") });
  const processed = await prisma.message.create({
    data: { ...owner.data("Workshop"), processingStatus: "processed" },
  });
  expect(await searchMessages({
    userId: owner.userId, query: "workshop", limit: 10, filters: { processingStatus: "processed" },
  })).toEqual([expect.objectContaining({ messageId: processed.id, processingStatus: "processed" })]);
});

test("filters by inclusive sentAfter and sentBefore boundaries", async () => {
  const owner = await fixture();
  await prisma.message.createMany({ data: [
    owner.data("Workshop", "", new Date(early.getTime() - 1)),
    owner.data("Workshop", "", new Date(later.getTime() + 1)),
  ] });
  const first = await prisma.message.create({ data: owner.data("Workshop", "", early) });
  const last = await prisma.message.create({ data: owner.data("Workshop", "", later) });
  const results = await searchMessages({
    userId: owner.userId, query: "workshop", limit: 10, filters: { sentAfter: early, sentBefore: later },
  });
  expect(results.map(({ messageId }) => messageId)).toEqual([last.id, first.id]);
});

test("keeps the raw search query out of logs", async () => {
  const owner = await fixture();
  const query = "confidential workshop";
  await prisma.message.create({ data: owner.data(query) });
  const stdout = vi.spyOn(process.stdout, "write");
  const stderr = vi.spyOn(process.stderr, "write");
  const results = await owner.search(query);
  const logs = [...stdout.mock.calls, ...stderr.mock.calls].map(([line]) => String(line)).join("\n");
  expect(results).toHaveLength(1);
  expect(logs).not.toContain(query);
});

async function classify(userId: string, messageId: string, category: string, classifierVersion = 1) {
  await prisma.messageClassification.create({
    data: {
      userId, messageId, category, classifierVersion, status: "classified",
      confidence: 0.875, classifiedAt: early,
    },
  });
}

async function addRecord(userId: string, sourceMessageId: string, kind: "event" | "opportunity", duplicate = false) {
  const { id: sourceExtractionId } = await prisma.messageExtraction.create({
    data: { userId, messageId: sourceMessageId, kind, status: "extracted" },
  });
  const data = {
    userId, sourceMessageId, sourceExtractionId, name: "Search fixture",
    reviewStatus: duplicate ? "possible_duplicate" as const : "ok" as const,
  };
  if (kind === "event") {
    await prisma.eventRecord.create({ data: { ...data, startsAt: later } });
  } else {
    await prisma.opportunityRecord.create({ data });
  }
}

test("filters by classified version-1 category and includes a nullable classification projection", async () => {
  const owner = await fixture();
  const result = await prisma.message.create({ data: owner.data("Workshop scholarship") });
  const newerVersion = await prisma.message.create({ data: owner.data("Workshop other version") });
  const unclassified = await prisma.message.create({ data: owner.data("Workshop unclassified") });
  const anotherCategory = await prisma.message.create({ data: owner.data("Workshop event") });
  const failed = await prisma.message.create({ data: owner.data("Workshop failed") });
  await classify(owner.userId, result.id, "scholarship");
  await classify(owner.userId, newerVersion.id, "scholarship", 2);
  await classify(owner.userId, anotherCategory.id, "event");
  await prisma.messageClassification.create({
    data: { userId: owner.userId, messageId: failed.id, status: "failed", classifiedAt: early },
  });

  const rows = await searchMessages({
    userId: owner.userId, query: "workshop", limit: 50, filters: { category: "scholarship" },
  });
  expect(rows).toEqual([{
    messageId: result.id, subject: result.subject, sentAt: early, rank: expect.any(Number),
    processingStatus: "pending", classification: { category: "scholarship", confidence: 0.875 },
  }]);
  const all = await owner.search("workshop");
  expect(all).toHaveLength(5);
  for (const row of [newerVersion, unclassified, failed]) {
    expect(all.find(({ messageId }) => messageId === row.id)?.classification).toBeNull();
  }
});

test("rejects invalid filters before querying, including reversed dates", async () => {
  const owner = await fixture();
  const databaseQuery = vi.spyOn(prisma, "$queryRaw");
  const search = { userId: owner.userId, query: "workshop", limit: 10 };
  for (const filters of [
    { category: "unknown" }, { sentAfter: later, sentBefore: early },
    { sentAfter: new Date(NaN) }, { source: "gmail" }, { processingStatus: "unknown" },
    { includeDuplicates: "true" },
  ]) {
    await expect(searchMessages({ ...search, filters: filters as Parameters<typeof searchMessages>[0]["filters"] }))
      .rejects.toMatchObject({ code: "SEARCH_FILTER_INVALID" });
  }
  expect(databaseQuery).not.toHaveBeenCalled();
});

test("selects each record source, excludes duplicates by default, and never widens ownership", async () => {
  const owner = await fixture();
  const other = await fixture();
  const event = await prisma.message.create({ data: owner.data("Workshop event") });
  const opportunity = await prisma.message.create({ data: owner.data("Workshop opportunity") });
  const plain = await prisma.message.create({ data: owner.data("Workshop plain") });
  const duplicate = await prisma.message.create({ data: owner.data("Workshop duplicate") });
  const foreign = await prisma.message.create({ data: other.data("Workshop foreign") });
  await addRecord(owner.userId, event.id, "event");
  await addRecord(owner.userId, opportunity.id, "opportunity");
  await addRecord(owner.userId, duplicate.id, "event", true);
  await addRecord(other.userId, foreign.id, "event");
  const search = { userId: owner.userId, query: "workshop", limit: 10 };
  expect(await searchMessages({ ...search, filters: { source: "event" } }))
    .toEqual([expect.objectContaining({ messageId: event.id })]);
  expect(await searchMessages({ ...search, filters: { source: "opportunity" } }))
    .toEqual([expect.objectContaining({ messageId: opportunity.id })]);
  expect((await searchMessages({ ...search, filters: { source: "event", includeDuplicates: true } }))
    .map(({ messageId }) => messageId).sort()).toEqual([event.id, duplicate.id].sort());
  expect((await searchMessages({ ...search, filters: { source: "message" } }))
    .map(({ messageId }) => messageId).sort()).toEqual([event.id, opportunity.id, plain.id, duplicate.id].sort());
});

test("combines source, category, processing status, and inclusive date bounds with AND", async () => {
  const owner = await fixture();
  async function candidate({ sentAt = later, category = "event", processed = true, withRecord = true } = {}) {
    const { id } = await prisma.message.create({
      data: { ...owner.data("Workshop", "", sentAt), processingStatus: processed ? "processed" : "pending" },
    });
    await classify(owner.userId, id, category);
    if (withRecord) {
      await addRecord(owner.userId, id, "event");
    }
    return id;
  }
  const target = await candidate();
  await candidate({ sentAt: early });
  await candidate({ sentAt: new Date(later.getTime() + 1) });
  await candidate({ category: "general" });
  await candidate({ processed: false });
  await candidate({ withRecord: false });
  expect(await searchMessages({
    userId: owner.userId, query: "workshop", limit: 50,
    filters: { category: "event", source: "event", processingStatus: "processed", sentAfter: later, sentBefore: later },
  })).toEqual([expect.objectContaining({ messageId: target })]);
});

test("keeps structured filter values out of logs", async () => {
  const owner = await fixture();
  const { id } = await prisma.message.create({ data: { ...owner.data("Workshop"), processingStatus: "processed" } });
  await classify(owner.userId, id, "scholarship");
  await addRecord(owner.userId, id, "opportunity");
  const stdout = vi.spyOn(process.stdout, "write");
  const stderr = vi.spyOn(process.stderr, "write");
  const results = await searchMessages({
    userId: owner.userId, query: "workshop", limit: 10,
    filters: { category: "scholarship", source: "opportunity", processingStatus: "processed", sentAfter: early },
  });
  const logs = [...stdout.mock.calls, ...stderr.mock.calls].map(([line]) => String(line)).join("\n");
  expect(results).toHaveLength(1);
  for (const value of ["scholarship", "opportunity", "processed", early.toISOString()]) {
    expect(logs).not.toContain(value);
  }
});

test("ranks Chat and Gmail together by relevance, recency, and ID", async () => {
  const owner = await fixture();
  const source = await prisma.source.create({
    data: { userId: owner.userId, provider: "google_chat", externalAccountId: randomUUID() },
  });
  const chatData = (content: string, at: Date) => ({
    ...owner.data(null, content, at), sourceId: source.id,
  });
  const [relevantChat, newerGmail, newerChat, olderGmail] = await Promise.all([
    prisma.message.create({ data: chatData("workshop workshop workshop", early) }),
    prisma.message.create({ data: owner.data(null, "workshop", later) }),
    prisma.message.create({ data: chatData("workshop", later) }),
    prisma.message.create({ data: owner.data(null, "workshop", early) }),
  ]);

  const results = await owner.search("workshop");
  expect(results.map(({ messageId }) => messageId))
    .toEqual([relevantChat.id, ...[newerGmail.id, newerChat.id].sort(), olderGmail.id]);
  expect(results[0].rank).toBeGreaterThan(results[1].rank);
  expect(results[1].rank).toBe(results[3].rank);
});
