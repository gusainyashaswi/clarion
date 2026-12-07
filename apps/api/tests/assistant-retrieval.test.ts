import { randomUUID } from "node:crypto";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { citationSetOf, retrieveForQuestion } from "../src/modules/assistant/retrieve.js";
import type { RouteDecision } from "../src/modules/assistant/route-question.js";
import { saveRecordCorrection } from "../src/modules/records/records.service.js";

const logLines = vi.hoisted(() => [] as string[]);
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return { ...shared, createLogger: () => shared.createLogger({ level: "info" }, { write: (line) => logLines.push(line) }) };
});

const users: string[] = [];
const past = new Date("2020-01-01T00:00:00Z");
const future = new Date("2080-01-01T00:00:00Z");
const pastDeadline = new Date("2020-01-02T00:00:00Z");
const dateOnly = new Date("2080-01-02T00:00:00Z");

afterEach(async () => {
  vi.restoreAllMocks();
  logLines.length = 0;
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
afterAll(() => prisma.$disconnect());

type Routed = Extract<RouteDecision, { kind: "routed" }>;

function decision(needs: Routed["needs"], timeScope: Routed["timeScope"] = "any", categories: Routed["categories"] = []): Routed {
  return { kind: "routed", needs, timeScope, categories, reason: "KEYWORD_MESSAGE" };
}

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `assistant-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  async function message(subject = "Workshop fixture", content = "Workshop reference", sentAt = future) {
    return prisma.message.create({
      data: { userId, sourceId, externalId: randomUUID(), sender: "private@example.test",
        recipients: ["recipient@example.test"], subject, content, sentAt },
    });
  }
  async function recordSource(kind: "event" | "opportunity") {
    const { id: sourceMessageId } = await message("Private record source", "Private record content");
    const { id: sourceExtractionId } = await prisma.messageExtraction.create({
      data: { userId, messageId: sourceMessageId, kind, status: "extracted" },
    });
    return { userId, sourceMessageId, sourceExtractionId, name: "Private record name" };
  }
  return {
    userId,
    message,
    async event(startsAt: Date, reviewStatus: "ok" | "possible_duplicate" = "ok", possibleDuplicateOfId?: string) {
      return prisma.eventRecord.create({
        data: { ...await recordSource("event"), startsAt, location: "Fixture hall", reviewStatus, possibleDuplicateOfId },
      });
    },
    async opportunity(applicationDeadline: Date | null, applicationDeadlineDate: Date | null = null, duplicate = false) {
      return prisma.opportunityRecord.create({ data: {
        ...await recordSource("opportunity"), applicationDeadline, applicationDeadlineDate,
        reviewStatus: duplicate ? "possible_duplicate" : "ok",
      } });
    },
    async classify(messageId: string, category: "event" | "opportunity") {
      await prisma.messageClassification.create({ data: {
        userId, messageId, category, confidence: 0.9, status: "classified", classifiedAt: past,
      } });
    },
    retrieve(route: RouteDecision, question = "workshop") {
      return retrieveForQuestion({ userId, decision: route, question });
    },
  };
}

test("returns NO_ROUTE without querying the database", async () => {
  const owner = await fixture();
  const raw = vi.spyOn(prisma, "$queryRaw");
  const findMessages = vi.spyOn(prisma.message, "findMany");
  expect(await owner.retrieve({ kind: "unclear", reason: "NO_MATCH" })).toEqual({ reason: "NO_ROUTE", items: [] });
  expect(raw).not.toHaveBeenCalled();
  expect(findMessages).not.toHaveBeenCalled();
});

test("returns only five upcoming owner events, excluding flagged duplicates and preserving reviewed reminders", async () => {
  const owner = await fixture();
  const other = await fixture();
  const original = await owner.event(future);
  const reviewed = await owner.event(new Date(future.getTime() + 1), "ok", original.id);
  const rest = [];
  for (let index = 2; index < 7; index++) {
    rest.push(await owner.event(new Date(future.getTime() + index)));
  }
  await owner.event(past);
  await owner.event(future, "possible_duplicate", original.id);
  await other.event(future);
  const result = await owner.retrieve(decision(["events"], "upcoming"));
  expect(result).toEqual({ reason: "RETRIEVED", items: [original, reviewed, ...rest.slice(0, 3)].map((row) => ({
    kind: "event", id: row.id, name: row.name, startsAt: row.startsAt, location: row.location, reviewStatus: "ok",
  })) });
});

test("returns at most five owner opportunities ordered by effective deadline", async () => {
  const owner = await fixture();
  const other = await fixture();
  const timestamp = await owner.opportunity(future);
  const date = await owner.opportunity(null, dateOnly);
  const rest = [];
  for (let index = 2; index < 7; index++) {
    rest.push(await owner.opportunity(new Date(dateOnly.getTime() + index * 86_400_000)));
  }
  await owner.opportunity(past);
  await owner.opportunity(future, null, true);
  await other.opportunity(future);
  const result = await owner.retrieve(decision(["opportunities"], "upcoming"));
  expect([...citationSetOf(result)]).toEqual([timestamp.id, date.id, ...rest.slice(0, 3).map(({ id }) => id)]);
  expect(result.items[1]).toEqual({
    kind: "opportunity", id: date.id, name: date.name, reviewStatus: "ok", deadlineKind: "date", deadline: "2080-01-02",
  });
});

test("uses corrected times for past and upcoming scopes, and keeps undated opportunities in any", async () => {
  const owner = await fixture();
  const event = await owner.event(future);
  const opportunity = await owner.opportunity(future);
  const undated = await owner.opportunity(null);
  await saveRecordCorrection(owner.userId, { kind: "event", id: event.id }, { field: "startsAt", value: past.toISOString() });
  await saveRecordCorrection(owner.userId, { kind: "opportunity", id: opportunity.id }, {
    field: "applicationDeadlineDate", value: pastDeadline.toISOString().slice(0, 10),
  });
  const needs = ["events", "opportunities"] as const;
  const before = await owner.retrieve(decision([...needs], "past"));
  expect(before.items).toEqual([
    expect.objectContaining({ id: event.id, startsAt: past }),
    expect.objectContaining({ id: opportunity.id, deadlineKind: "date", deadline: "2020-01-02" }),
  ]);
  expect(await owner.retrieve(decision([...needs], "upcoming"))).toEqual({ reason: "NO_RESULTS", items: [] });
  expect([...citationSetOf(await owner.retrieve(decision([...needs])))])
    .toEqual([event.id, opportunity.id, undated.id]);
});

test("caps messages, preserves ranking, and returns only the allowed fields", async () => {
  const owner = await fixture();
  const other = await fixture();
  const matches = [];
  for (let index = 0; index < 7; index++) {
    matches.push(await owner.message("Workshop fixture", "<b>Workshop</b> reference", new Date(future.getTime() + index)));
  }
  await other.message("Workshop workshop workshop");
  const result = await owner.retrieve(decision(["messages"]));
  expect(result.items.map((item) => item.kind === "message" && item.messageId))
    .toEqual(matches.slice(2).reverse().map(({ id }) => id));
  expect(result.items[0]).toEqual({
    kind: "message", messageId: matches[6].id, subject: matches[6].subject, sentAt: matches[6].sentAt,
    processingStatus: "pending", classification: null, rank: expect.any(Number), excerpt: "Workshop reference",
  });
});

test("applies a classification filter only when there is one category", async () => {
  const owner = await fixture();
  const event = await owner.message();
  const opportunity = await owner.message();
  const unclassified = await owner.message();
  await owner.classify(event.id, "event");
  await owner.classify(opportunity.id, "opportunity");
  const filtered = await owner.retrieve(decision(["messages"], "any", ["event"]));
  expect(filtered.items).toEqual([expect.objectContaining({ messageId: event.id, classification: { category: "event", confidence: 0.9 } })]);
  const all = await owner.retrieve(decision(["messages"], "any", ["event", "opportunity"]));
  expect(citationSetOf(all)).toEqual(new Set([event.id, opportunity.id, unclassified.id]));
});

test("binds at most six normalized non-stop words as a search parameter", async () => {
  const owner = await fixture();
  const seeded = await owner.message("alpha beta gamma delta epsilon zeta");
  const raw = vi.spyOn(prisma, "$queryRaw");
  const result = await owner.retrieve(decision(["messages"]), "The ALPHA is an beta gamma of delta epsilon zeta ignored and xy");
  expect([...citationSetOf(result)]).toEqual([seeded.id]);
  const [sql, query] = raw.mock.calls[0];
  expect(query).toBe("alpha beta gamma delta epsilon zeta");
  expect(Array.from(sql as TemplateStringsArray).join("")).not.toContain(query);
});

test("handles SQL syntax as parameterized search terms and leaves data intact", async () => {
  const owner = await fixture();
  const seeded = await owner.message("Drop table workshop");
  const route = decision(["messages"]);
  expect([...citationSetOf(await owner.retrieve(route, "'; DROP TABLE workshop; --"))]).toEqual([seeded.id]);
  expect(await prisma.message.count({ where: { userId: owner.userId } })).toBe(1);
});

test("caps total results at fifteen in source order and cites exactly those IDs", async () => {
  const owner = await fixture();
  for (let index = 0; index < 6; index++) {
    const at = new Date(future.getTime() + index);
    await owner.event(at);
    await owner.opportunity(at);
    await owner.message(undefined, undefined, at);
  }
  const result = await owner.retrieve(decision(["messages", "opportunities", "events"], "upcoming"));
  expect(result.items.map(({ kind }) => kind)).toEqual([
    ...Array(5).fill("event"), ...Array(5).fill("opportunity"), ...Array(5).fill("message"),
  ]);
  const expected = result.items.map((item) => item.kind === "message" ? item.messageId : item.id);
  expect([...citationSetOf(result)]).toEqual(expected);
  expect(citationSetOf(result).size).toBe(15);
  const serialized = JSON.stringify(result);
  for (const pattern of ['"content"', '"sender"', '"recipients"', '"sourceMessageId"', "Private record content"]) {
    expect(serialized).not.toContain(pattern);
  }
});

test("returns NO_RESULTS for empty data or an empty normalized message query", async () => {
  const owner = await fixture();
  expect(await owner.retrieve(decision(["events", "opportunities", "messages"]), "nonexistent"))
    .toEqual({ reason: "NO_RESULTS", items: [] });
  const raw = vi.spyOn(prisma, "$queryRaw");
  expect(await owner.retrieve(decision(["messages"]), "the is an"))
    .toEqual({ reason: "NO_RESULTS", items: [] });
  expect(raw).not.toHaveBeenCalled();
});

test("logs only routing metadata and does not return the question", async () => {
  const owner = await fixture();
  const question = "What is privateworkshop?";
  const message = await owner.message("Private subject", "privateworkshop private excerpt");
  const event = await owner.event(future);
  const result = await owner.retrieve(decision(["events", "messages"]), question);
  expect(result.reason).toBe("RETRIEVED");
  expect(JSON.stringify(result)).not.toContain(question);
  expect(logLines).toHaveLength(1);
  const { level, time, pid, hostname, msg, ...fields } = JSON.parse(logLines[0]);
  expect(fields).toEqual({ routeKind: "routed", reason: "RETRIEVED", events: 1, opportunities: 0, messages: 1 });
  for (const value of [question, "privateworkshop", message.subject, message.content, event.name, event.id, message.id]) {
    expect(logLines[0]).not.toContain(value);
  }
});
