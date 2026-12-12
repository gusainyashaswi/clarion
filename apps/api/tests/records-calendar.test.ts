import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";

const app = createApp();
const server = createServer(app);
const users: string[] = [];
const name = "Private calendar record";
const registrationUrl = "https://example.test/private-calendar";
const sender = "private-calendar@example.test";
const subject = "Private calendar subject";
const content = "Private calendar content";
const organizer = "Private organizer";
const month = "2026-12";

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
  const { id: userId } = await prisma.user.create({ data: { email: `calendar-${randomUUID()}@example.test` } });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({ data: { userId, provider: "gmail", externalAccountId: randomUUID() } });
  const token = randomUUID();
  await prisma.session.create({ data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) } });
  async function recordData(kind: "event" | "opportunity") {
    const { id: sourceMessageId } = await prisma.message.create({
      data: { userId, sourceId, externalId: randomUUID(), sender, subject, content, sentAt: new Date() },
    });
    const { id: sourceExtractionId } = await prisma.messageExtraction.create({
      data: { userId, messageId: sourceMessageId, kind, status: "extracted" },
    });
    return { userId, sourceMessageId, sourceExtractionId, name, registrationUrl, organizer };
  }
  return {
    userId, cookie: `clarion_session=${token}`,
    async event(startsAt: string, options: {
      interest?: "none" | "following" | "not_interested";
      reviewStatus?: "ok" | "possible_duplicate";
      possibleDuplicateOfId?: string;
      endsAt?: Date;
    } = {}) {
      return prisma.eventRecord.create({ data: {
        ...await recordData("event"), interest: "following", startsAt: new Date(startsAt), ...options,
      } });
    },
    async opportunity() {
      return prisma.opportunityRecord.create({ data: {
        ...await recordData("opportunity"), interest: "following", applicationDeadline: new Date("2026-12-15T09:00:00Z"),
      } });
    },
  };
}

async function request(query: Record<string, string>, cookie?: string) {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/records/calendar?${new URLSearchParams(query)}`, {
    headers: cookie ? { cookie } : undefined,
  });
  return { status: response.status, body: await response.json() };
}

function ids(body: { days: { events: { id: string }[] }[] }) {
  return body.days.flatMap(({ events }) => events.map(({ id }) => id));
}

test("requires a session to read the calendar", async () => {
  expect(await request({ month })).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
});

test("validates the required month, supported range, and strict query shape", async () => {
  const { cookie } = await fixture();
  for (const query of [{}, { month: "2026-13" }, { month: "26-12" }, { month: "1999-12" },
    { month: "2101-01" }, { month, extra: "true" }]) {
    expect(await request(query, cookie)).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect(await request({ month: "2000-01" }, cookie)).toEqual({ status: 200, body: { month: "2000-01", days: [] } });
  expect(await request({ month: "2100-12" }, cookie)).toEqual({ status: 200, body: { month: "2100-12", days: [] } });
});

test("uses the inclusive Kolkata month start and exclusive next-month start", async () => {
  const owner = await fixture();
  const first = await owner.event("2026-11-30T19:00:00Z"); // Dec 1 at 00:30 IST.
  const last = await owner.event("2026-12-31T18:00:00Z"); // Dec 31 at 23:30 IST.
  const midnight = await owner.event("2026-12-31T18:30:00Z");
  const december = await request({ month }, owner.cookie);
  expect(december.status).toBe(200);
  expect(december.body.days.map(({ date }: { date: string }) => date)).toEqual(["2026-12-01", "2026-12-31"]);
  expect(ids(december.body)).toEqual([first.id, last.id]);
  expect(ids((await request({ month: "2026-11" }, owner.cookie)).body)).toEqual([]);
  expect(ids((await request({ month: "2027-01" }, owner.cookie)).body)).toEqual([midnight.id]);
});

test("sorts occupied IST days and events by start, including events that cross midnight", async () => {
  const owner = await fixture();
  const late = await owner.event("2026-12-15T18:00:00Z", { endsAt: new Date("2026-12-15T20:00:00Z") });
  const early = await owner.event("2026-12-14T20:00:00Z"); // Dec 15 in Kolkata.
  const laterDay = await owner.event("2026-12-17T01:00:00Z");
  const { body } = await request({ month }, owner.cookie);
  expect(body.days.map(({ date }: { date: string }) => date)).toEqual(["2026-12-15", "2026-12-17"]);
  expect(ids(body)).toEqual([early.id, late.id, laterDay.id]);
});

test("excludes other owners, other interest states, duplicates, and opportunities", async () => {
  const owner = await fixture();
  const other = await fixture();
  const at = "2026-12-15T09:00:00Z";
  const following = await owner.event(at);
  await owner.event(at, { interest: "none" });
  await owner.event(at, { interest: "not_interested" });
  await owner.event(at, { reviewStatus: "possible_duplicate" });
  await owner.event(at, { possibleDuplicateOfId: following.id });
  await other.event(at);
  await owner.opportunity();
  expect(ids((await request({ month }, owner.cookie)).body)).toEqual([following.id]);
});

test("applies corrected names and start times without exposing other fields or logging record data", async () => {
  const owner = await fixture();
  const event = await owner.event("2026-11-28T20:00:00Z");
  const correctedName = "Private corrected calendar name";
  const startsAt = "2026-12-14T20:00:00.000Z";
  await prisma.recordCorrection.createMany({ data: [
    { userId: owner.userId, kind: "event", eventRecordId: event.id, field: "name", correctedValue: correctedName, originalValue: name },
    { userId: owner.userId, kind: "event", eventRecordId: event.id, field: "startsAt", correctedValue: startsAt, originalValue: event.startsAt.toISOString() },
  ] });
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");
  expect(await request({ month }, owner.cookie)).toEqual({ status: 200, body: { month, days: [{
    date: "2026-12-15", events: [{
      id: event.id, name: correctedName, startsAt, endsAt: null, timezoneName: null, location: null, reviewStatus: "ok",
    }],
  }] } });
  expect(info).toHaveBeenCalled();
  const logs = JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]);
  for (const value of [name, correctedName, registrationUrl, event.id, event.sourceMessageId, owner.userId, sender, subject, content]) {
    expect(logs).not.toContain(value);
  }
});
