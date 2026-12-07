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
    messageId: id, subject: "Workshop announcement", sentAt: early, processingStatus: "pending", rank: expect.any(Number),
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
