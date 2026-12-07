import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { Answerer, GroundingItem } from "@clarion/ai";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createConversationMemory } from "../src/modules/assistant/memory.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";

const mockAnswer = vi.hoisted(() => vi.fn<Answerer["answer"]>());
vi.mock("@clarion/ai", async (importOriginal) => ({
  ...await importOriginal<typeof import("@clarion/ai")>(),
  createAnswerer: () => ({ name: "gemini", answer: mockAnswer }),
}));

const app = createApp();
const server = createServer(app);
const users: string[] = [];
const date = new Date("2080-01-01T12:00:00Z");
const eventQuestion = "What events are coming up?";
const followUpQuestion = "Which one closes first?";
const name = "Private fixture event title";
const sentence = "The event starts at noon UTC.";

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(async () => {
  mockAnswer.mockReset();
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `assistant-route-${randomUUID()}@example.test` } });
  users.push(userId);
  async function newSession() {
    const token = randomUUID();
    const { id } = await prisma.session.create({ data: { userId, tokenHash: hashSessionToken(token), expiresAt: date } });
    return { cookie: `clarion_session=${token}`, sessionId: id };
  }
  const session = await newSession();
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const message = await prisma.message.create({ data: {
    userId, sourceId, externalId: randomUUID(), subject: "Private workshop subject",
    sender: "private@example.test", recipients: ["private-recipient@example.test"],
    sentAt: date, content: "Workshop private excerpt",
  } });
  const { id: sourceExtractionId } = await prisma.messageExtraction.create({
    data: { userId, messageId: message.id, kind: "event", status: "extracted" },
  });
  const event = await prisma.eventRecord.create({
    data: { userId, sourceExtractionId, sourceMessageId: message.id, name, startsAt: date },
  });
  return { ...session, newSession, event, message, userId };
}

async function request(body: unknown, cookie?: string) {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP server address");
  }
  const headers = new Headers({ "Content-Type": "application/json" });
  if (cookie) {
    headers.set("cookie", cookie);
  }
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/assistant/answer`, {
    method: "POST", headers, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function followUp(cookie: string, question = followUpQuestion) {
  return request({ question, followUp: true }, cookie);
}

function citeFirst() {
  mockAnswer.mockImplementation(async ({ items }) => ({
    status: "answered", sentences: [{ text: sentence, citations: [items[0].id] }],
  }));
}

test("requires a session and validates the strict request body", async () => {
  const { cookie } = await fixture();
  expect(await request({ question: eventQuestion }))
    .toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
  for (const body of [{ question: "  " }, { question: "x".repeat(501) }, { question: eventQuestion, extra: true },
    { question: eventQuestion, followUp: "true" }]) {
    expect(await request(body, cookie)).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect(mockAnswer).not.toHaveBeenCalled();
});

test("answers a fresh question and reuses grounding on a follow-up without reads", async () => {
  const { cookie, event } = await fixture();
  citeFirst();
  const first = await request({ question: `  ${eventQuestion}  ` }, cookie);
  expect(first).toEqual({ status: 200, body: { outcome: "answered", sentences: [{ text: sentence, citations: [event.id] }],
    sources: [{ id: event.id, kind: "event", name, startsAt: date.toISOString(), location: null, reviewStatus: "ok" }] } });
  expect(mockAnswer.mock.calls[0][0].question).toBe(eventQuestion);
  const raw = vi.spyOn(prisma, "$queryRaw");
  const messages = vi.spyOn(prisma.message, "findMany");
  expect(await followUp(cookie)).toEqual(first);
  expect(mockAnswer).toHaveBeenCalledTimes(2);
  expect(mockAnswer.mock.calls[1][0]).toEqual({ question: followUpQuestion, items: mockAnswer.mock.calls[0][0].items });
  expect(raw).not.toHaveBeenCalled();
  expect(messages).not.toHaveBeenCalled();
});

test("permits exactly three follow-ups and resets them on a new question", async () => {
  const { cookie } = await fixture();
  citeFirst();
  await request({ question: eventQuestion }, cookie);
  for (let index = 0; index < 3; index++) {
    expect((await followUp(cookie)).body.outcome).toBe("answered");
  }
  expect(await followUp(cookie)).toEqual({ status: 200, body: { outcome: "no_answer", reason: "MEMORY_EXHAUSTED" } });
  expect(mockAnswer).toHaveBeenCalledTimes(4);
  expect((await request({ question: eventQuestion }, cookie)).body.outcome).toBe("answered");
  expect((await followUp(cookie)).body.outcome).toBe("answered");
  expect(mockAnswer).toHaveBeenCalledTimes(6);
});

test("requires memory from the same authenticated login", async () => {
  const owner = await fixture();
  const other = await fixture();
  const secondLogin = await owner.newSession();
  citeFirst();
  expect((await followUp(owner.cookie)).body).toEqual({ outcome: "no_answer", reason: "NO_MEMORY" });
  expect(mockAnswer).not.toHaveBeenCalled();
  await request({ question: eventQuestion }, owner.cookie);
  for (const { cookie } of [other, secondLogin]) {
    expect((await followUp(cookie)).body).toEqual({ outcome: "no_answer", reason: "NO_MEMORY" });
  }
  expect(mockAnswer).toHaveBeenCalledTimes(1);
});

test("an unclear follow-up returns NO_ROUTE without reserving a turn", async () => {
  const { cookie } = await fixture();
  citeFirst();
  await request({ question: eventQuestion }, cookie);
  expect((await followUp(cookie, "the is")).body).toEqual({ outcome: "no_answer", reason: "NO_ROUTE" });
  expect(mockAnswer).toHaveBeenCalledTimes(1);
  await Promise.all(Array.from({ length: 3 }, async () => {
    expect((await followUp(cookie)).body.outcome).toBe("answered");
  }));
  expect(mockAnswer).toHaveBeenCalledTimes(4);
});

test("rejects a follow-up citation outside the stored set", async () => {
  const { cookie } = await fixture();
  const other = await fixture();
  citeFirst();
  await request({ question: eventQuestion }, cookie);
  mockAnswer.mockResolvedValueOnce({ status: "answered", sentences: [{ text: sentence, citations: [other.event.id] }] });
  expect(await followUp(cookie)).toEqual({ status: 200, body: { outcome: "no_answer", reason: "CITATION_REJECTED" } });
});

test("omits message text from follow-up grounding and logs only metadata", async () => {
  const { cookie, message, sessionId, userId } = await fixture();
  const query = "private";
  citeFirst();
  const log = vi.spyOn(app.locals.logger, "info");
  const first = await request({ question: query }, cookie);
  expect(first.body).toMatchObject({ outcome: "answered", sources: [{ id: message.id, excerpt: message.content }] });
  expect(first.body).not.toHaveProperty("question");
  expect(first.body.sources[0]).not.toHaveProperty("recipients");

  const second = await followUp(cookie);
  expect(second.body).toMatchObject({ outcome: "answered", sources: [{ id: message.id, subject: null, excerpt: "" }] });
  expect(mockAnswer.mock.calls[1][0].items[0]).toMatchObject({ kind: "message", id: message.id, subject: null, excerpt: "" });
  const expected = { routeKind: "routed", status: "answered", reason: "ANSWERED", followUp: true, turns: 1, retrieved: 1, cited: 1 };
  expect(log).toHaveBeenCalledWith(expected, "Assistant request");
  const logs = JSON.stringify(log.mock.calls);
  for (const value of [query, followUpQuestion, sentence, message.subject, message.content, name, message.id, sessionId, userId]) {
    expect(logs).not.toContain(value);
  }
});

test("uses the AppError path and keeps unexpected failures out of logs and responses", async () => {
  const { cookie } = await fixture();
  const privateFailure = "Unexpected secret fixture";
  mockAnswer.mockRejectedValueOnce(new Error(privateFailure));
  const warn = vi.spyOn(app.locals.logger, "warn");
  const result = await request({ question: eventQuestion }, cookie);
  expect(result).toMatchObject({ status: 500, body: { error: { code: "INTERNAL_ERROR" } } });
  expect(JSON.stringify({ result, logs: warn.mock.calls })).not.toContain(privateFailure);
});

const groundingItem: GroundingItem = {
  id: "message-id", kind: "message", sentAt: date, classification: null, processingStatus: "pending",
  rank: 0.5, subject: "Private memory subject", excerpt: "Private memory excerpt",
};

test("memory stores only its allowed metadata and evicts the oldest entry at capacity", () => {
  const memory = createConversationMemory({ capacity: 2 });
  const ids = new Set([groundingItem.id]);
  memory.remember("first", "user-a", [groundingItem], ids);
  memory.remember("second", "user-b", [groundingItem], ids);
  expect(memory.takeFollowUp("second", "user-a")).toEqual({ status: "missing" });
  memory.remember("third", "user-c", [groundingItem], ids);
  expect(memory.takeFollowUp("first", "user-a")).toEqual({ status: "missing" });
  const result = memory.takeFollowUp("second", "user-b");
  expect(result).toEqual({
    status: "ready",
    entry: {
      userId: "user-b", allowedIds: ids, turns: 1, routeKind: "routed", expiresAt: expect.any(Number),
      items: [{ id: groundingItem.id, kind: "message", sentAt: date, classification: null, processingStatus: "pending", rank: 0.5 }],
    },
  });
  const serialized = JSON.stringify(result);
  for (const value of ["question", "answer", "sentence", "excerpt", "subject", groundingItem.subject, groundingItem.excerpt]) {
    expect(serialized).not.toContain(value);
  }
});

test("memory expires after thirty minutes of inactivity and refreshes on successful lookup", () => {
  let now = 0;
  const memory = createConversationMemory({ now: () => now });
  const ids = new Set([groundingItem.id]);
  memory.remember("idle", "a", [groundingItem], ids);
  memory.remember("active", "b", [groundingItem], ids);
  now = 29 * 60_000;
  expect(memory.takeFollowUp("active", "b").status).toBe("ready");
  now = 30 * 60_000;
  expect(memory.takeFollowUp("idle", "a")).toEqual({ status: "missing" });
  expect(memory.takeFollowUp("active", "b").status).toBe("ready");
  now += 30 * 60_000;
  expect(memory.takeFollowUp("active", "b")).toEqual({ status: "missing" });
});
