import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";
import { excerptAround, searchForOwner } from "../src/modules/search/search.service.js";

const app = createApp();
const server = createServer(app);
const users: string[] = [];
const sentAt = new Date("2026-01-01T00:00:00Z");
const sender = "search-sender@example.test";

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `search-endpoint-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const token = randomUUID();
  await prisma.session.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 3_600_000) },
  });
  async function chatMessage(content: string) {
    const source = await prisma.source.create({
      data: { userId, provider: "google_chat", externalAccountId: randomUUID() },
    });
    const space = await prisma.sourceSpace.create({
      data: { sourceId: source.id, externalSpaceId: randomUUID(), displayName: "Private Search Fixture Space" },
    });
    return prisma.message.create({
      data: {
        userId, sourceId: source.id, sourceSpaceId: space.id, externalId: randomUUID(),
        sender: "users/private-fixture-chat-sender", content, sentAt, recipients: ["private@example.test"],
        metadata: { unresolvedSender: true, members: ["private fixture member"] },
      },
    });
  }
  return {
    cookie: `clarion_session=${token}`,
    userId,
    chatMessage,
    message(subject: string, content: string) {
      return prisma.message.create({
        data: { userId, sourceId, externalId: randomUUID(), sender, subject, content, sentAt, recipients: ["private@example.test"] },
      });
    },
    async record(sourceMessageId: string, kind: "event" | "opportunity", duplicate = false) {
      const { id: sourceExtractionId } = await prisma.messageExtraction.create({
        data: { userId, messageId: sourceMessageId, kind, status: "extracted" },
      });
      const data = {
        userId, sourceMessageId, sourceExtractionId, name: "Private record name",
        reviewStatus: duplicate ? "possible_duplicate" as const : "ok" as const,
      };
      return kind === "event" ? prisma.eventRecord.create({ data: { ...data, startsAt: sentAt } })
        : prisma.opportunityRecord.create({ data });
    },
  };
}

async function request(query: Record<string, string>, cookie?: string) {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/search?${new URLSearchParams(query)}`, {
    headers: cookie ? { cookie } : undefined,
  });
  return { status: response.status, body: await response.json() };
}

test("requires a session", async () => {
  expect(await request({ q: "workshop" })).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
});

test("rejects blank and overlong search strings and unexpected query parameters", async () => {
  const { cookie } = await fixture();
  for (const query of [{}, { q: "  " }, { q: "workshop", userId: randomUUID() }]) {
    expect(await request(query, cookie)).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect(await request({ q: "x".repeat(201) }, cookie))
    .toMatchObject({ status: 400, body: { error: { code: "SEARCH_QUERY_TOO_LONG" } } });
});

test("validates structured filters and date ordering", async () => {
  const { cookie } = await fixture();
  for (const filters of [
    { category: "unknown" }, { status: "unknown" }, { source: "gmail" },
    { sentAfter: "2026-01-01T00:00" }, { sentBefore: "2026-02-30T00:00:00Z" },
    { sentAfter: "2026-02-01T00:00:00Z", sentBefore: "2026-01-01T00:00:00Z" },
  ]) {
    expect(await request({ q: "workshop", ...filters }, cookie))
      .toMatchObject({ status: 400, body: { error: { code: "SEARCH_FILTER_INVALID" } } });
  }
});

test("validates limit, offset, and duplicate flag", async () => {
  const { cookie } = await fixture();
  for (const options of [{ limit: "0" }, { limit: "51" }, { offset: "1001" }, { includeDuplicates: "yes" }]) {
    expect(await request({ q: "workshop", ...options }, cookie))
      .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect(await request({ q: "workshop", limit: "50", offset: "1000" }, cookie))
    .toEqual({ status: 200, body: { results: [], limit: 50, offset: 1000 } });
});

test("returns the owner-only sender and bounded excerpt with the expected search projection", async () => {
  const owner = await fixture();
  const other = await fixture();
  const content = `${"Before ".repeat(80)}<b>Workshop</b> ${"After ".repeat(80)}`;
  const message = await owner.message("Workshop announcement", content);
  await other.message("Workshop from another owner", content);
  await prisma.messageClassification.create({
    data: { userId: owner.userId, messageId: message.id, category: "event", confidence: 0.875, status: "classified", classifiedAt: sentAt },
  });
  const response = await request({
    q: " workshop ", category: "event", status: "pending", sentAfter: "2026-01-01T05:30+05:30",
  }, owner.cookie);
  expect(response).toEqual({ status: 200, body: { limit: 20, offset: 0, results: [{
    messageId: message.id, subject: message.subject, sentAt: sentAt.toISOString(), processingStatus: "pending",
    rank: expect.any(Number), classification: { category: "event", confidence: 0.875 },
    excerpt: excerptAround(content, ["workshop"]), sender, source: { kind: "gmail", spaceName: null },
  }] } });
  expect(response.body.results[0].excerpt).not.toContain("<b>");
  expect(response.body.results[0].excerpt).not.toBe(content);
  expect((await request({ q: "workshop" }, owner.cookie)).body.results).toHaveLength(1);
});

test("returns the matching record ID and excludes flagged duplicate sources by default", async () => {
  const owner = await fixture();
  const event = await owner.message("Workshop event", "");
  const opportunity = await owner.message("Workshop opportunity", "");
  const flagged = await owner.message("Workshop flagged", "");
  const record = await owner.record(event.id, "event");
  const opportunityRecord = await owner.record(opportunity.id, "opportunity");
  const flaggedRecord = await owner.record(flagged.id, "event", true);
  const query = { q: "workshop" };
  expect((await request({ ...query, source: "event" }, owner.cookie)).body.results)
    .toEqual([expect.objectContaining({ source: { kind: "gmail", spaceName: null, recordId: record.id } })]);
  expect((await request({ ...query, source: "event", includeDuplicates: "true" }, owner.cookie)).body.results)
    .toEqual(expect.arrayContaining([
      expect.objectContaining({ source: { kind: "gmail", spaceName: null, recordId: record.id } }),
      expect.objectContaining({ source: { kind: "gmail", spaceName: null, recordId: flaggedRecord.id } }),
    ]));
  expect((await request({ ...query, source: "opportunity" }, owner.cookie)).body.results)
    .toEqual([expect.objectContaining({ source: { kind: "gmail", spaceName: null, recordId: opportunityRecord.id } })]);
});

test("strips tags with quoted attributes and retains plain text", () => {
  expect(excerptAround('<a title="2 > 1">Workshop</a><!-- hidden --> <img src=x>schedule', ["workshop"], 300))
    .toBe("Workshop schedule");
});

test("centers a bounded excerpt on the first case-insensitive match at word boundaries", () => {
  const content = `${"before ".repeat(80)}HACKATHON ${"middle ".repeat(80)}Hackathon ${"after ".repeat(80)}`;
  const excerpt = excerptAround(content, ["hackathon"], 300);
  expect(excerpt.length).toBeLessThanOrEqual(300);
  expect(excerpt).toMatch(/^(?:before )+HACKATHON(?: middle)+$/);
  expect(excerpt.indexOf("HACKATHON")).toBeGreaterThan(130);
  expect(excerpt.indexOf("HACKATHON")).toBeLessThan(160);
});

test("falls back to the beginning and bounds an unbroken word", () => {
  expect(excerptAround("Introduction details appendix", ["missing"], 22)).toBe("Introduction details");
  expect(excerptAround("x".repeat(500), [], 300)).toHaveLength(300);
});

test("does not log query text, payload fields, or database error details", async () => {
  const owner = await fixture();
  const query = "privateworkshop";
  const subject = "Private subject";
  const content = "<b>privateworkshop</b> private excerpt";
  await owner.message(subject, content);
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");
  expect((await request({ q: query }, owner.cookie)).status).toBe(200);
  vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error(`${query} ${subject} ${sender} ${content}`));
  expect(await request({ q: query }, owner.cookie))
    .toMatchObject({ status: 500, body: { error: { code: "INTERNAL_ERROR", message: "Internal server error" } } });
  expect(info).toHaveBeenCalledTimes(2);
  const logs = JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]);
  for (const value of [query, subject, content, "private excerpt", sender]) {
    expect(logs).not.toContain(value);
  }
});

test("returns owned Chat and Gmail results with stored provenance and a bounded plain-text excerpt", async () => {
  const owner = await fixture();
  const other = await fixture();
  const query = "fixtureprivateworkshop";
  const content = `${"Before ".repeat(80)}<b>${query}</b> ${"After ".repeat(80)}`;
  const chat = await owner.chatMessage(content);
  const gmail = await owner.message("Gmail fixture", query);
  const hidden = await other.chatMessage(content);
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");

  const response = await request({ q: query, source: "message" }, owner.cookie);
  expect(response.status).toBe(200);
  expect(response.body.results).toHaveLength(2);
  const chatResult = response.body.results.find(({ messageId }: { messageId: string }) => messageId === chat.id);
  const gmailResult = response.body.results.find(({ messageId }: { messageId: string }) => messageId === gmail.id);
  expect(chatResult).toMatchObject({
    subject: null, sender: "unresolved", source: { kind: "chat", spaceName: "Private Search Fixture Space" },
  });
  expect(chatResult.excerpt).toContain(query);
  expect(chatResult.excerpt).toHaveLength(excerptAround(content, [query]).length);
  expect(chatResult.excerpt.length).toBeLessThanOrEqual(300);
  expect(chatResult.excerpt).not.toMatch(/[<>]/);
  expect(gmailResult).toMatchObject({ sender, source: { kind: "gmail", spaceName: null } });
  const payload = JSON.stringify(response.body);
  for (const value of ["recipients", "private@example.test", "private fixture member", "private-fixture-chat-sender", hidden.id, "content"]) {
    expect(payload).not.toContain(value);
  }
  expect(info).toHaveBeenCalled();
  const logs = JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]);
  for (const value of [query, chatResult.excerpt, chatResult.source.spaceName, chat.sender, sender]) {
    expect(logs).not.toContain(value);
  }
});

test("keeps Chat out of internal search before applying its result limit", async () => {
  const owner = await fixture();
  const gmail = await owner.message("Gmail", "workshop");
  await owner.chatMessage("workshop workshop workshop");
  const { results } = await searchForOwner(owner.userId, { q: "workshop", limit: "1" });
  expect(results.map(({ messageId }) => messageId)).toEqual([gmail.id]);
});
