import { randomUUID } from "node:crypto";
import { InvalidCitationError, type Answerer } from "@clarion/ai";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { answerQuestion } from "../src/modules/assistant/answer.js";
import type { RouteDecision } from "../src/modules/assistant/route-question.js";

const logLines = vi.hoisted(() => [] as string[]);
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return { ...shared, createLogger: () => shared.createLogger({ level: "info" }, { write: (line) => logLines.push(line) }) };
});

const users: string[] = [];
const date = new Date("2080-01-01T12:00:00Z");
const question = "Which workshop should I attend?";
const route = { kind: "routed", needs: ["events", "messages"], timeScope: "upcoming", categories: [], reason: "KEYWORD_EVENT" } satisfies RouteDecision;
const answerer = { name: "gemini", answer: vi.fn<Answerer["answer"]>() } satisfies Answerer;

afterEach(async () => {
  answerer.answer.mockReset();
  logLines.length = 0;
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
afterAll(() => prisma.$disconnect());

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `answer-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const message = await prisma.message.create({ data: {
    userId, sourceId, sender: "secret-sender@example.test", recipients: ["secret-recipient@example.test"],
    subject: "Private workshop subject", content: "<b>Workshop</b> private excerpt", sentAt: date, externalId: randomUUID(),
  } });
  const { id: sourceExtractionId } = await prisma.messageExtraction.create({
    data: { userId, messageId: message.id, kind: "event", status: "extracted" },
  });
  const event = await prisma.eventRecord.create({
    data: { userId, sourceExtractionId, sourceMessageId: message.id, name: "Private workshop name", startsAt: date },
  });
  return { userId, event, message };
}

test("returns NO_ROUTE and makes no model call for an unclear decision", async () => {
  const { userId } = await fixture();
  expect(await answerQuestion({ userId, question, decision: { kind: "unclear", reason: "NO_MATCH" }, answerer }))
    .toEqual({ status: "no_answer", reason: "NO_ROUTE" });
  expect(answerer.answer).not.toHaveBeenCalled();
});

test("returns NO_RESULTS and makes no model call when retrieval is empty", async () => {
  const { id: userId } = await prisma.user.create({ data: { email: `answer-empty-${randomUUID()}@example.test` } });
  users.push(userId);
  expect(await answerQuestion({ userId, question, decision: route, answerer }))
    .toEqual({ status: "no_answer", reason: "NO_RESULTS" });
  expect(answerer.answer).not.toHaveBeenCalled();
});

test("passes only grounding items, returns only cited sources, and logs only metadata", async () => {
  const { userId, event, message } = await fixture();
  const promptQuestion = "workshop";
  const answerText = "The event starts at noon UTC.";
  answerer.answer.mockResolvedValue({ status: "answered", sentences: [{ text: answerText, citations: [event.id] }] });
  const result = await answerQuestion({ userId, question: promptQuestion, decision: route, answerer });
  const eventItem = { id: event.id, kind: "event", name: event.name, location: null, startsAt: date, reviewStatus: "ok" };
  expect(answerer.answer).toHaveBeenCalledExactlyOnceWith({ question: promptQuestion, items: [
    eventItem,
    {
      id: message.id, kind: "message", subject: message.subject, sentAt: date,
      excerpt: "Workshop private excerpt", rank: expect.any(Number), processingStatus: "pending", classification: null,
    },
  ] });
  expect(result).toEqual({ status: "answered", sentences: [{ text: answerText, citations: [event.id] }], sources: [eventItem] });
  expect(result).not.toHaveProperty("question");
  const line = logLines.map((value) => JSON.parse(value)).find(({ msg }) => msg === "Assistant answer");
  const { level, time, pid, hostname, msg, ...fields } = line;
  expect(fields).toEqual({ routeKind: "routed", status: "answered", reason: "ANSWERED", retrieved: 2, cited: 1 });
  const logs = logLines.join("");
  for (const secret of [promptQuestion, answerText, message.content, "private excerpt", message.subject, event.name, event.id, message.id]) {
    expect(logs).not.toContain(secret);
  }
});

test("omits the full question from a valid answer result", async () => {
  const { userId, event } = await fixture();
  answerer.answer.mockResolvedValue({ status: "answered", sentences: [{ text: "It starts at noon UTC.", citations: [event.id] }] });
  const result = await answerQuestion({ userId, question, decision: route, answerer });
  expect(result.status).toBe("answered");
  expect(JSON.stringify(result)).not.toContain(question);
});

test("rejects the entire answer when even one ID is outside the retrieved set", async () => {
  const { userId, event } = await fixture();
  const secret = "Unverified answer text.";
  answerer.answer.mockResolvedValue({ status: "answered", sentences: [
    { text: "It starts at noon UTC.", citations: [event.id] }, { text: secret, citations: [randomUUID()] },
  ] });
  expect(await answerQuestion({ userId, question, decision: route, answerer }))
    .toEqual({ status: "no_answer", reason: "CITATION_REJECTED" });
  expect(answerer.answer).toHaveBeenCalledTimes(1);
  expect(logLines.join("")).not.toContain(secret);
});

test("rejects another owner's event ID", async () => {
  const { userId } = await fixture();
  const other = await fixture();
  answerer.answer.mockResolvedValue({ status: "answered", sentences: [{ text: "It starts at noon UTC.", citations: [other.event.id] }] });
  expect(await answerQuestion({ userId, question, decision: route, answerer }))
    .toEqual({ status: "no_answer", reason: "CITATION_REJECTED" });
});

test("maps the adapter's citation validation error to CITATION_REJECTED", async () => {
  const { userId } = await fixture();
  answerer.answer.mockRejectedValue(new InvalidCitationError());
  expect(await answerQuestion({ userId, question, decision: route, answerer }))
    .toEqual({ status: "no_answer", reason: "CITATION_REJECTED" });
});

test("rejects an uncited factual sentence with the fixed AI_INVALID_OUTPUT code", async () => {
  const { userId, event } = await fixture();
  answerer.answer.mockResolvedValue({ status: "answered", sentences: [
    { text: "It starts at noon UTC.", citations: [event.id] }, { text: "It is free.", citations: [] },
  ] });
  await expect(answerQuestion({ userId, question, decision: route, answerer }))
    .rejects.toMatchObject({ code: "AI_INVALID_OUTPUT" });
});

test("returns MODEL_DECLINED for no_supported_answer", async () => {
  const { userId } = await fixture();
  answerer.answer.mockResolvedValue({ status: "no_supported_answer" });
  expect(await answerQuestion({ userId, question, decision: route, answerer }))
    .toEqual({ status: "no_answer", reason: "MODEL_DECLINED" });
});

test("preserves the raw cited source date when answer text uses the display date", async () => {
  const { userId, event } = await fixture();
  const text = "The workshop starts on 1 Jan 2080 at 5:30 pm.";
  answerer.answer.mockResolvedValue({ status: "answered", sentences: [{ text, citations: [event.id] }] });
  const result = await answerQuestion({ userId, question, decision: route, answerer });
  expect(result).toMatchObject({
    status: "answered", sentences: [{ text, citations: [event.id] }],
    sources: [{ kind: "event", id: event.id, startsAt: date }],
  });
});
