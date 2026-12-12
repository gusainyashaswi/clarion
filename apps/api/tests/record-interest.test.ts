import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";

const app = createApp();
const server = createServer(app);
const userIds: string[] = [];
const name = "Private interest fixture";
const registrationUrl = "https://example.test/private-interest";
type Kind = "event" | "opportunity";

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `interest-${randomUUID()}@example.test` } });
  userIds.push(userId);
  const source = await prisma.source.create({ data: { userId, provider: "gmail", externalAccountId: randomUUID() } });
  const token = randomUUID();
  await prisma.session.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  return {
    userId, cookie: `clarion_session=${token}`,
    async record(kind: Kind, hours = 1, possibleDuplicateOfId?: string) {
      const message = await prisma.message.create({ data: {
        userId, sourceId: source.id, externalId: randomUUID(), sender: "private@example.test",
        sentAt: new Date(), content: "Private fixture content", subject: "Private fixture subject",
      } });
      const extraction = await prisma.messageExtraction.create({
        data: { userId, messageId: message.id, kind, status: "extracted" },
      });
      const data = {
        userId, sourceMessageId: message.id, sourceExtractionId: extraction.id, name, registrationUrl,
        possibleDuplicateOfId, reviewStatus: possibleDuplicateOfId ? "possible_duplicate" as const : "ok" as const,
      };
      const at = new Date(Date.now() + hours * 3_600_000);
      return kind === "event"
        ? prisma.eventRecord.create({ data: { ...data, startsAt: at } })
        : prisma.opportunityRecord.create({ data: { ...data, applicationDeadline: at } });
    },
  };
}

async function request(path: string, cookie?: string, body?: unknown) {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/records${path}`, {
    headers, method: body === undefined ? "GET" : "POST", body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function read(kind: Kind, id: string) {
  return kind === "event"
    ? prisma.eventRecord.findUniqueOrThrow({ where: { id } })
    : prisma.opportunityRecord.findUniqueOrThrow({ where: { id } });
}

test("requires a session to set interest", async () => {
  const owner = await fixture();
  const record = await owner.record("event");
  expect(await request(`/event/${record.id}/interest`, undefined, { interest: "following" }))
    .toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
  expect(await read("event", record.id)).toEqual(record);
});

test.each(["event", "opportunity"] as const)("defaults %s interest to none and persists each transition", async (kind) => {
  const owner = await fixture();
  const record = await owner.record(kind);
  expect(record.interest).toBe("none");
  for (const interest of ["following", "not_interested", "none"]) {
    expect(await request(`/${kind}/${record.id}/interest`, owner.cookie, { interest }))
      .toEqual({ status: 200, body: { record: { id: record.id, kind, interest } } });
    expect(await read(kind, record.id)).toEqual({ ...record, interest });
  }
});

test("rejects invalid interest, extra fields, invalid kind and invalid id without changing the record", async () => {
  const owner = await fixture();
  const record = await owner.record("event");
  for (const [path, body] of [
    [`/event/${record.id}/interest`, { interest: "ignored" }],
    [`/event/${record.id}/interest`, { interest: "following", extra: true }],
    [`/message/${record.id}/interest`, { interest: "following" }],
    ["/event/bad-id/interest", { interest: "following" }],
  ] as const) {
    expect(await request(path, owner.cookie, body))
      .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect(await read("event", record.id)).toEqual(record);
});

test("conceals another owner's record and leaves it unchanged", async () => {
  const owner = await fixture();
  const other = await fixture();
  const record = await owner.record("opportunity");
  const response = await request(`/opportunity/${record.id}/interest`, other.cookie, { interest: "not_interested" });
  expect(response).toMatchObject({ status: 404, body: { error: { code: "RECORD_NOT_FOUND" } } });
  expect(await request(`/opportunity/${randomUUID()}/interest`, other.cookie, { interest: "not_interested" })).toEqual(response);
  expect(await read("opportunity", record.id)).toEqual(record);
});

test("filters not-interested events independently of duplicate filters and keeps following in time order", async () => {
  const owner = await fixture();
  const first = await owner.record("event", 1);
  const following = await owner.record("event", 2);
  const hidden = await owner.record("event", 3, first.id);
  await request(`/event/${following.id}/interest`, owner.cookie, { interest: "following" });
  await request(`/event/${hidden.id}/interest`, owner.cookie, { interest: "not_interested" });
  for (const query of ["", "?includeNotInterested=true", "?includeDuplicates=true"]) {
    expect((await request(`/events${query}`, owner.cookie)).body.events).toEqual([
      expect.objectContaining({ id: first.id, interest: "none" }),
      expect.objectContaining({ id: following.id, interest: "following" }),
    ]);
  }
  expect((await request("/events?includeNotInterested=true&includeDuplicates=true", owner.cookie)).body.events[2])
    .toMatchObject({ id: hidden.id, interest: "not_interested" });
});

test("only includes a not-interested opportunity when requested on opportunities and upcoming", async () => {
  const owner = await fixture();
  const record = await owner.record("opportunity");
  await request(`/opportunity/${record.id}/interest`, owner.cookie, { interest: "not_interested" });
  for (const [path, field] of [["/opportunities", "opportunities"], ["/upcoming", "items"]] as const) {
    expect((await request(path, owner.cookie)).body[field]).toEqual([]);
    expect((await request(`${path}?includeNotInterested=true`, owner.cookie)).body[field])
      .toEqual([expect.objectContaining({ id: record.id, interest: "not_interested" })]);
  }
});

test("accepts only true or false for includeNotInterested on all three lists", async () => {
  const { cookie } = await fixture();
  for (const path of ["/events", "/opportunities", "/upcoming"]) {
    expect(await request(`${path}?includeNotInterested=false`, cookie)).toMatchObject({ status: 200 });
    expect(await request(`${path}?includeNotInterested=1`, cookie))
      .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
});

test("preserves review, duplicate links, corrections, extracted fields and timestamps without logging record data", async () => {
  const owner = await fixture();
  const original = await owner.record("event");
  const duplicate = await owner.record("event", 2, original.id);
  const correction = await prisma.recordCorrection.create({ data: {
    userId: owner.userId, kind: "event", eventRecordId: duplicate.id,
    field: "name", correctedValue: "Private corrected name", originalValue: name,
  } });
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");
  expect(await request(`/event/${duplicate.id}/interest`, owner.cookie, { interest: "following" })).toMatchObject({ status: 200 });
  expect(await read("event", duplicate.id)).toEqual({ ...duplicate, interest: "following" });
  expect(await prisma.recordCorrection.findUniqueOrThrow({ where: { id: correction.id } })).toEqual(correction);
  expect(info).toHaveBeenCalled();
  const logs = JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]);
  for (const value of [name, registrationUrl, duplicate.id, original.id, duplicate.sourceMessageId, correction.correctedValue]) {
    expect(logs).not.toContain(value);
  }
});
