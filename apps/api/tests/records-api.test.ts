import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";

const users: string[] = [];
const now = new Date("2038-05-17T20:00:00Z"); // May 18 in Kolkata.
const upcoming = new Date("2038-05-18T09:00:00Z");
const localToday = new Date("2038-05-18T00:00:00Z");
const subject = "Fixture private subject";
const sender = "fixture-sender@example.test";
const name = "Fixture private record";
const registrationUrl = "https://example.test/private-registration";
const app = createApp();
const server = createServer(app);

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `records-api-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const token = randomUUID();
  await prisma.session.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date("2039-01-01T00:00:00Z") },
  });
  async function recordData(kind: "event" | "opportunity") {
    const { id: sourceMessageId } = await prisma.message.create({
      data: { userId, sourceId, externalId: randomUUID(), subject, sender, sentAt: now, content: "Private fixture content" },
    });
    const { id: sourceExtractionId } = await prisma.messageExtraction.create({
      data: { userId, messageId: sourceMessageId, kind, status: "extracted", extractorVersion: 3 },
    });
    return { userId, sourceExtractionId, sourceMessageId, name, registrationUrl };
  }
  return {
    cookie: `clarion_session=${token}`,
    async event(startsAt = upcoming, duplicateOf?: string) {
      return prisma.eventRecord.create({
        data: {
          ...await recordData("event"), startsAt,
          reviewStatus: duplicateOf ? "possible_duplicate" : "ok", possibleDuplicateOfId: duplicateOf,
        },
      });
    },
    async opportunity(applicationDeadline: Date | null, applicationDeadlineDate: Date | null = null) {
      return prisma.opportunityRecord.create({
        data: { ...await recordData("opportunity"), applicationDeadline, applicationDeadlineDate },
      });
    },
  };
}

async function request(path: string, cookie?: string, body?: unknown) {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/records${path}`, {
    headers, method: body === undefined ? "GET" : "POST", body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

function freezeDate(at = now) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
}

test("requires a session on all four routes", async () => {
  const path = `/event/${randomUUID()}`;
  for (const response of await Promise.all([
    request("/events"), request("/opportunities"), request(`${path}/source`),
    request(`${path}/review`, undefined, { action: "mark_reviewed" }),
  ])) {
    expect(response).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
  }
});

test("orders the owner's upcoming events and hides flagged duplicates by default", async () => {
  freezeDate();
  const owner = await fixture();
  const other = await fixture();
  const later = await owner.event(upcoming);
  const first = await owner.event(now);
  await owner.event(new Date(now.getTime() - 1));
  const duplicate = await owner.event(new Date(upcoming.getTime() + 1), first.id);
  await other.event();
  const listed = await request("/events", owner.cookie);
  expect(listed.status).toBe(200);
  expect(listed.body.events.map((event: { id: string }) => event.id)).toEqual([first.id, later.id]);
  expect(listed.body.events[0]).toEqual({
    id: first.id, name, organizer: null, startsAt: now.toISOString(), endsAt: null, timezoneName: null,
    location: null, registrationDeadline: null, registrationUrl, reviewStatus: "ok", interest: "none", sourceMessageId: first.sourceMessageId,
  });
  expect((await request("/events?includeDuplicates=true", owner.cookie)).body.events)
    .toEqual([...listed.body.events, expect.objectContaining({ id: duplicate.id, reviewStatus: "possible_duplicate" })]);
});

test.each(["events", "opportunities"])("validates duplicate and limit parameters for %s", async (route) => {
  const { cookie } = await fixture();
  for (const query of ["includeDuplicates=1", "limit=201", "limit=0", "limit=1.5", "limit=10&limit=20"]) {
    expect(await request(`/${route}?${query}`, cookie))
      .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect((await request(`/${route}?limit=200&includeDuplicates=false`, cookie)).status).toBe(200);
});

test("orders both deadline kinds and exposes only the matching value for the owner", async () => {
  freezeDate();
  const owner = await fixture();
  const other = await fixture();
  const timed = await owner.opportunity(upcoming);
  const dated = await owner.opportunity(null, localToday);
  await owner.opportunity(null);
  await owner.opportunity(new Date(now.getTime() - 1));
  await other.opportunity(upcoming);
  const response = await request("/opportunities", owner.cookie);
  const common = { name, organizer: null, registrationUrl, reviewStatus: "ok", interest: "none", timezoneName: null };
  expect(response).toEqual({ status: 200, body: { opportunities: [
    { ...common, id: timed.id, sourceMessageId: timed.sourceMessageId, deadlineKind: "timestamp", applicationDeadline: upcoming.toISOString() },
    { ...common, id: dated.id, sourceMessageId: dated.sourceMessageId, deadlineKind: "date", applicationDeadlineDate: "2038-05-18" },
  ] } });
});

test("keeps a Kolkata date-only deadline until the end of the local day", async () => {
  freezeDate();
  const owner = await fixture();
  const dated = await owner.opportunity(null, localToday);
  expect((await request("/opportunities", owner.cookie)).body.opportunities).toEqual([expect.objectContaining({ id: dated.id })]);
  vi.setSystemTime(new Date("2038-05-18T18:29:59.999Z"));
  expect((await request("/opportunities", owner.cookie)).body.opportunities).toHaveLength(1);
  vi.setSystemTime(new Date("2038-05-18T18:30:00Z"));
  expect((await request("/opportunities", owner.cookie)).body.opportunities).toEqual([]);
});

test.each(["event", "opportunity"] as const)("scopes %s source and review to its owner", async (kind) => {
  const owner = await fixture();
  const other = await fixture();
  const record = kind === "event" ? await owner.event() : await owner.opportunity(upcoming);
  const path = `/${kind}/${record.id}`;
  const action = { action: "mark_reviewed" };
  expect(await request(`${path}/source`, owner.cookie)).toEqual({ status: 200, body: { subject, sender, sentAt: now.toISOString() } });
  for (const response of await Promise.all([
    request(`${path}/source`, other.cookie), request(`${path}/review`, other.cookie, action),
    request(`/${kind}/${randomUUID()}/source`, owner.cookie),
    request(`/${kind}/${randomUUID()}/review`, owner.cookie, action),
  ])) {
    expect(response).toMatchObject({ status: 404, body: { error: { code: "RECORD_NOT_FOUND" } } });
  }
});

test("rejects invalid source parameters and unknown review fields", async () => {
  const owner = await fixture();
  const record = await owner.event();
  for (const response of await Promise.all([
    request(`/invalid/${record.id}/source`, owner.cookie), request("/event/not-a-uuid/source", owner.cookie),
    request(`/event/${record.id}/review`, owner.cookie, { action: "mark_reviewed", extra: true }),
  ])) {
    expect(response).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
});

test("dismisses a flagged duplicate and clears its link without returning source fields", async () => {
  const owner = await fixture();
  const first = await owner.event();
  const duplicate = await owner.event(upcoming, first.id);
  const response = await request(`/event/${duplicate.id}/review`, owner.cookie, { action: "dismiss_duplicate" });
  expect(response).toEqual({ status: 200, body: { record: {
    id: duplicate.id, name, organizer: null, startsAt: upcoming.toISOString(), endsAt: null, timezoneName: null,
    location: null, registrationDeadline: null, registrationUrl, reviewStatus: "dismissed",
  } } });
  expect(await prisma.eventRecord.findUniqueOrThrow({ where: { id: duplicate.id } }))
    .toMatchObject({ reviewStatus: "dismissed", possibleDuplicateOfId: null });
  expect(await request(`/event/${first.id}/review`, owner.cookie, { action: "dismiss_duplicate" }))
    .toMatchObject({ status: 409, body: { error: { code: "REVIEW_NOT_APPLICABLE" } } });
});

test("marks a duplicate as reviewed, keeps its link, and shows it only when requested", async () => {
  freezeDate();
  const owner = await fixture();
  const first = await owner.opportunity(upcoming);
  const duplicate = await owner.opportunity(null, localToday);
  await prisma.opportunityRecord.update({
    where: { id: duplicate.id },
    data: { reviewStatus: "possible_duplicate", possibleDuplicateOfId: first.id },
  });
  expect((await request("/opportunities", owner.cookie)).body.opportunities).toHaveLength(1);
  expect((await request("/opportunities?includeDuplicates=true", owner.cookie)).body.opportunities).toHaveLength(2);
  expect(await request(`/opportunity/${duplicate.id}/review`, owner.cookie, { action: "mark_reviewed" }))
    .toMatchObject({ status: 200, body: { record: { id: duplicate.id, reviewStatus: "ok" } } });
  expect(await prisma.opportunityRecord.findUniqueOrThrow({ where: { id: duplicate.id } }))
    .toMatchObject({ reviewStatus: "ok", possibleDuplicateOfId: first.id });
  expect((await request("/opportunities", owner.cookie)).body.opportunities).toHaveLength(1);
  expect((await request("/opportunities?includeDuplicates=true", owner.cookie)).body.opportunities)
    .toEqual([expect.objectContaining({ id: first.id }), expect.objectContaining({ id: duplicate.id, reviewStatus: "ok" })]);
});

test("keeps record data and IDs out of request logs", async () => {
  const owner = await fixture();
  const event = await owner.event();
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");
  await request("/events", owner.cookie);
  await request(`/event/${event.id}/source`, owner.cookie);
  await request(`/event/${event.id}/review`, owner.cookie, { action: "mark_reviewed" });
  expect(info).toHaveBeenCalledTimes(3);
  const logs = JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]);
  for (const value of [name, subject, sender, registrationUrl, event.id, event.sourceMessageId]) {
    expect(logs).not.toContain(value);
  }
});
