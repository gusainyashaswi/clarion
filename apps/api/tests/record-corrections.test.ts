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
const originalName = "Correction fixture original name";
const extractedName = originalName;
const future = new Date("2099-05-18T10:00:00Z");
const dateOnly = new Date("2099-05-20T00:00:00Z");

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

async function fixture(kind: "event" | "opportunity" = "event", dateDeadline = false) {
  const { id: userId } = await prisma.user.create({ data: { email: `correction-${randomUUID()}@example.test` } });
  users.push(userId);
  const token = randomUUID();
  await prisma.session.create({ data: { userId, tokenHash: hashSessionToken(token), expiresAt: future } });
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const { id: sourceMessageId } = await prisma.message.create({
    data: { userId, sourceId, externalId: randomUUID(), sender: "example@example.test", sentAt: future, content: "Fixture" },
  });
  const fields = kind === "event" ? { startsAt: future } : dateDeadline
    ? { applicationDeadlineDate: dateOnly } : { applicationDeadline: future };
  const { id: sourceExtractionId } = await prisma.messageExtraction.create({
    data: { userId, messageId: sourceMessageId, kind, status: "extracted", name: extractedName, ...fields },
  });
  const data = { userId, sourceMessageId, sourceExtractionId, name: originalName };
  const record = kind === "event"
    ? await prisma.eventRecord.create({ data: { ...data, startsAt: future } })
    : await prisma.opportunityRecord.create({ data: { ...data, ...fields } });
  return {
    record, userId, cookie: `clarion_session=${token}`, path: `/${kind}/${record.id}/corrections`,
  };
}

async function request(path: string, cookie?: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP address");
  }
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/records${path}`, {
    method, headers, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("snapshots the extracted name, keeps history, reverts, and never updates the record row", async () => {
  const { record, cookie, path } = await fixture();
  const first = await request(path, cookie, { field: "name", value: "  First correction  " });
  expect(first).toMatchObject({ status: 200, body: { record: { id: record.id, name: "First correction" } } });
  expect(first.body.record).not.toHaveProperty("sourceMessageId");
  expect((await request("/events", cookie)).body.events[0].name).toBe("First correction");
  expect((await request(path, cookie, { field: "name", value: "Second correction" })).status).toBe(200);
  expect(await request(path, cookie)).toEqual({ status: 200, body: { corrections: expect.arrayContaining([
    { field: "name", correctedValue: "First correction", originalValue: extractedName, isActive: false },
    { field: "name", correctedValue: "Second correction", originalValue: extractedName, isActive: true },
  ]) } });
  expect(await request(`${path}/name/revert`, cookie, undefined, "POST"))
    .toMatchObject({ status: 200, body: { record: { name: originalName } } });
  expect((await request("/events", cookie)).body.events[0].name).toBe(originalName);
  expect((await request(path, cookie)).body.corrections).toEqual(expect.arrayContaining([
    { field: "name", correctedValue: "Second correction", originalValue: extractedName, isActive: false },
  ]));
  expect(await request(`${path}/name/revert`, cookie, undefined, "POST"))
    .toMatchObject({ status: 409, body: { error: { code: "CORRECTION_NOT_FOUND" } } });
  expect(await prisma.eventRecord.findUniqueOrThrow({ where: { id: record.id } })).toEqual(record);
  expect(await prisma.messageExtraction.findUniqueOrThrow({ where: { id: record.sourceExtractionId } }))
    .toMatchObject({ name: extractedName });
});

test("stores offset and Kolkata-local timestamps in UTC and filters and sorts on corrected starts", async () => {
  const { record, path, cookie } = await fixture();
  expect(await request(path, cookie, { field: "startsAt", value: "2000-01-01T12:30:00+05:30" }))
    .toMatchObject({ status: 200, body: { record: { startsAt: "2000-01-01T07:00:00.000Z" } } });
  expect((await request("/events", cookie)).body.events).toEqual([]);
  expect(await request(path, cookie, { field: "startsAt", value: "2099-05-18T12:30" }))
    .toMatchObject({ status: 200, body: { record: { startsAt: "2099-05-18T07:00:00.000Z" } } });
  expect((await request("/events?limit=1", cookie)).body.events)
    .toEqual([expect.objectContaining({ id: record.id, startsAt: "2099-05-18T07:00:00.000Z" })]);
  expect((await request(path, cookie)).body.corrections).toEqual(expect.arrayContaining([
    expect.objectContaining({ correctedValue: "2099-05-18T07:00:00.000Z", isActive: true }),
  ]));
});

test.each([true, false])("switches deadline kinds and restores the original when reverted (initial date %s)", async (dateDeadline) => {
  const { record, path, cookie } = await fixture("opportunity", dateDeadline);
  const timestamp = { field: "applicationDeadline", value: "2099-05-19T06:00Z" };
  const date = { field: "applicationDeadlineDate", value: "2099-05-21" };
  const correction = dateDeadline ? timestamp : date;
  expect((await request(path, cookie, correction)).status).toBe(200);
  let item = (await request("/opportunities", cookie)).body.opportunities[0];
  expect(item.deadlineKind).toBe(dateDeadline ? "timestamp" : "date");
  expect(item[correction.field]).toBe(dateDeadline ? "2099-05-19T06:00:00.000Z" : "2099-05-21");
  expect(item).not.toHaveProperty(dateDeadline ? date.field : timestamp.field);

  const second = dateDeadline ? date : timestamp;
  expect((await request(path, cookie, second)).status).toBe(200);
  item = (await request("/opportunities", cookie)).body.opportunities[0];
  expect(item.deadlineKind).toBe(dateDeadline ? "date" : "timestamp");
  expect(item).not.toHaveProperty(correction.field);
  expect(await request(`${path}/${second.field}/revert`, cookie, undefined, "POST"))
    .toMatchObject({ status: 200 });
  item = (await request("/opportunities", cookie)).body.opportunities[0];
  expect(item[second.field]).toBe(dateDeadline ? "2099-05-20" : future.toISOString());
  expect(await prisma.opportunityRecord.findUniqueOrThrow({ where: { id: record.id } })).toEqual(record);
});

test("rejects invalid correction fields and values and normalizes credential-free URLs", async () => {
  const event = await fixture();
  const opportunity = await fixture("opportunity");
  for (const [fixture, payload] of [
    [event, { field: "registrationUrl", value: "https://name:password@example.test" }],
    [event, { field: "registrationUrl", value: "ftp://example.test" }],
    [event, { field: "unknown", value: "Unavailable" }],
    [event, { field: "applicationDeadline", value: null }],
    [event, { field: "startsAt", value: null }],
    [event, { field: "startsAt", value: "2026-02-30T12:00" }],
    [event, { field: "name", value: "a".repeat(301) }],
    [event, { field: "name", value: "" }],
    [event, { field: "name", value: "Valid", extra: true }],
    [opportunity, { field: "applicationDeadlineDate", value: "2026-02-30" }],
  ] as const) {
    expect(await request(fixture.path, fixture.cookie, payload))
      .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  expect(await request(event.path, event.cookie, { field: "registrationUrl", value: "HTTPS://EXAMPLE.TEST/Event" }))
    .toMatchObject({ status: 200, body: { record: { registrationUrl: "https://example.test/Event" } } });
  expect(await request(event.path, event.cookie, { field: "registrationUrl", value: null }))
    .toMatchObject({ status: 200, body: { record: { registrationUrl: null } } });
});

test("requires authentication and hides foreign records on save, list, and revert", async () => {
  const owner = await fixture();
  const other = await fixture();
  const correction = { field: "name", value: "Private value" };
  for (const cookie of [undefined, other.cookie]) {
    for (const response of await Promise.all([
      request(owner.path, cookie), request(owner.path, cookie, correction),
      request(`${owner.path}/name/revert`, cookie, undefined, "POST"),
    ])) {
      expect(response).toMatchObject(cookie
        ? { status: 404, body: { error: { code: "RECORD_NOT_FOUND" } } }
        : { status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
    }
  }
  expect(await request(`/opportunity/${owner.record.id}/corrections`, owner.cookie))
    .toMatchObject({ status: 404, body: { error: { code: "RECORD_NOT_FOUND" } } });
  for (const path of [`/other/${owner.record.id}/corrections`, "/event/bad-id/corrections"]) {
    expect(await request(path, owner.cookie)).toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
});

test.each(["event", "opportunity"] as const)("sets exactly the matching %s foreign key and prevents two active rows", async (kind) => {
  const { userId, record, cookie, path } = await fixture(kind);
  expect((await request(path, cookie, { field: "name", value: "Replacement" })).status).toBe(200);
  const row = await prisma.recordCorrection.findFirstOrThrow({ where: { userId } });
  const identity = {
    userId, kind, field: "name",
    eventRecordId: kind === "event" ? record.id : null,
    opportunityRecordId: kind === "opportunity" ? record.id : null,
  };
  expect(row).toMatchObject(identity);
  await expect(prisma.recordCorrection.create({ data: identity })).rejects.toMatchObject({ code: "P2002" });
});

test("serializes concurrent corrections and retains one active row with the original snapshot", async () => {
  const { userId, cookie, path } = await fixture();
  const results = await Promise.all(["Concurrent one", "Concurrent two"].map((value) =>
    request(path, cookie, { field: "name", value })
  ));
  expect(results.map(({ status }) => status)).toEqual([200, 200]);
  const rows = await prisma.recordCorrection.findMany({ where: { userId } });
  expect(rows).toHaveLength(2);
  expect(rows.filter(({ isActive }) => isActive)).toHaveLength(1);
  expect(rows.every(({ originalValue }) => originalValue === extractedName)).toBe(true);
});

test("keeps record IDs, names, and correction values out of logs", async () => {
  const { record, cookie, path } = await fixture();
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");
  const value = "https://example.test/private-link";
  await request(path, cookie, { field: "registrationUrl", value });
  await request(path, cookie);
  await request(`${path}/name/revert`, cookie, undefined, "POST");
  expect(info).toHaveBeenCalledTimes(3);
  const logs = JSON.stringify([...info.mock.calls, ...warn.mock.calls, ...error.mock.calls]);
  for (const forbidden of [record.id, originalName, extractedName, value]) {
    expect(logs).not.toContain(forbidden);
  }
});
