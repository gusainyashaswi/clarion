import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";
import { saveRecordCorrection } from "../src/modules/records/records.service.js";

const app = createApp();
const server = createServer(app);
const users: string[] = [];
const runs: string[] = [];
const instant = new Date("2060-12-06T20:00:00Z");
const hour = 3_600_000;
const at = (hours: number) => new Date(instant.getTime() + hours * hour);
const name = "Private event name";
const url = "https://example.test/registration";
const pipelinePath = "/pipeline/last-run";
const remindersPath = "/records/upcoming";

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await prisma.pipelineRun.deleteMany({ where: { id: { in: runs.splice(0) } } });
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function fixture() {
  const { id: userId } = await prisma.user.create({ data: { email: `pipeline-read-${randomUUID()}@example.test` } });
  users.push(userId);
  const token = randomUUID();
  await prisma.session.create({ data: { userId, tokenHash: hashSessionToken(token), expiresAt: at(10_000) } });
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  async function recordSource(kind: "event" | "opportunity") {
    const { id: sourceMessageId } = await prisma.message.create({
      data: { userId, sourceId, externalId: randomUUID(), sender: "fixture@example.test",
        subject: "Private subject", content: "Private body", sentAt: instant },
    });
    const { id: sourceExtractionId } = await prisma.messageExtraction.create({
      data: { userId, messageId: sourceMessageId, kind, status: "extracted" },
    });
    return { userId, sourceMessageId, sourceExtractionId, name, registrationUrl: url };
  }
  return {
    userId, cookie: `clarion_session=${token}`,
    async event(startsAt: Date, flagged = false) {
      return prisma.eventRecord.create({
        data: { ...await recordSource("event"), startsAt, reviewStatus: flagged ? "possible_duplicate" : "ok" },
      });
    },
    async opportunity(applicationDeadline: Date | null, applicationDeadlineDate: Date | null = null) {
      return prisma.opportunityRecord.create({
        data: { ...await recordSource("opportunity"), applicationDeadline, applicationDeadlineDate },
      });
    },
  };
}

async function request(path: string, cookie?: string) {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1${path}`, { headers: cookie ? { cookie } : undefined });
  return { status: response.status, body: await response.json() };
}

function freeze() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
}

async function runFixture(startedAt: Date, userId: string | null = null) {
  const run = await prisma.pipelineRun.create({ data: {
    userId, startedAt, finishedAt: new Date(startedAt.getTime() + 1000), trigger: userId ? "manual" : "scheduled",
    status: "succeeded", errorCode: "PRIVATE_ERROR",
    stepsJson: { sync: {
      status: "succeeded", errorCodes: ["PRIVATE_ERROR"], id: randomUUID(), detail: url,
      counts: { accounts: 1, messagesStored: 3, messagesFetched: "private", other: name },
    }, unknown: { status: "succeeded", counts: { scanned: 10 } } },
  } });
  runs.push(run.id);
  return run;
}

test("requires a session on both read-only routes", async () => {
  for (const path of [pipelinePath, remindersPath]) {
    expect(await request(path)).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
  }
});

test("returns null when the visible run lookup has no rows", async () => {
  const { cookie } = await fixture();
  const lookup = prisma.pipelineRun.findFirst.bind(prisma.pipelineRun);
  const missingId = randomUUID();
  vi.spyOn(prisma.pipelineRun, "findFirst").mockImplementationOnce((query) =>
    lookup({ ...query, where: { ...query?.where, id: missingId } })
  );
  expect(await request(pipelinePath, cookie)).toEqual({ status: 200, body: { run: null } });
});

test("returns the latest visible run, sanitizes step metadata, and shares global runs", async () => {
  const owner = await fixture();
  const other = await fixture();
  const privateRun = await runFixture(at(4), owner.userId);
  const global = await runFixture(at(2));
  await runFixture(at(1));
  const otherRead = await request(pipelinePath, other.cookie);
  expect(otherRead).toEqual({ status: 200, body: { run: {
    id: global.id, trigger: "scheduled", status: "succeeded",
    startedAt: global.startedAt.toISOString(), finishedAt: global.finishedAt!.toISOString(),
    steps: { sync: { status: "succeeded", counts: { accounts: 1, messagesStored: 3 } } },
  } } });
  expect((await request(pipelinePath, owner.cookie)).body.run.id).toBe(privateRun.id);
});

test("includes both boundaries and excludes expired, distant, and foreign events", async () => {
  freeze();
  const owner = await fixture();
  const other = await fixture();
  const opening = await owner.event(instant);
  const closing = await owner.event(at(48));
  await owner.event(new Date(instant.getTime() - 1));
  await owner.event(new Date(at(48).getTime() + 1));
  await other.event(at(1));
  const result = await request(remindersPath, owner.cookie);
  expect(result).toEqual({ status: 200, body: { items: [opening, closing].map(({ id, startsAt }) => ({
    kind: "event", id, name, time: startsAt.toISOString(), deadlineKind: "timestamp", registrationUrl: url, reviewStatus: "ok", interest: "none",
  })) } });
});

test("sorts timed and date-only deadlines using the Kolkata end of day", async () => {
  freeze();
  const owner = await fixture();
  const timed = await owner.opportunity(at(1));
  const today = await owner.opportunity(null, new Date("2060-12-07T00:00:00Z"));
  const event = await owner.event(at(23));
  await owner.opportunity(null, new Date("2060-12-06T00:00:00Z"));
  await owner.opportunity(null, new Date("2060-12-09T00:00:00Z"));
  const { body } = await request(remindersPath, owner.cookie);
  expect(body.items.map(({ id }: { id: string }) => id)).toEqual([timed.id, today.id, event.id]);
  expect(body.items[1]).toEqual({
    id: today.id, kind: "opportunity", name, reviewStatus: "ok", interest: "none", deadlineKind: "date", time: "2060-12-07", registrationUrl: url,
  });
  expect((await request(remindersPath + "?limit=1", owner.cookie)).body.items).toHaveLength(1);
});

test("uses corrected values and applies existing duplicate visibility rules", async () => {
  freeze();
  const owner = await fixture();
  const event = await owner.event(at(80));
  const flagged = await owner.event(at(2), true);
  await saveRecordCorrection(owner.userId, { kind: "event", id: event.id }, { field: "startsAt", value: at(1).toISOString() });
  const response = await request(remindersPath, owner.cookie);
  expect(response.body.items).toEqual([expect.objectContaining({ id: event.id, time: at(1).toISOString() })]);
  expect((await request(remindersPath + "?includeDuplicates=true", owner.cookie)).body.items)
    .toEqual([expect.objectContaining({ id: event.id }), expect.objectContaining({ id: flagged.id, reviewStatus: "possible_duplicate" })]);
});

test("validates hours, limit, and duplicate options", async () => {
  const { cookie } = await fixture();
  for (const query of ["hours=0", "hours=169", "limit=101", "includeDuplicates=yes"]) {
    expect(await request(remindersPath + "?" + query, cookie))
      .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  }
  for (const query of ["hours=1", "hours=168&limit=100"]) {
    expect((await request(remindersPath + "?" + query, cookie)).status).toBe(200);
  }
});

test("keeps names, URLs and run or record IDs out of logs", async () => {
  freeze();
  const owner = await fixture();
  const event = await owner.event(at(1));
  const run = await runFixture(at(0));
  const log = vi.spyOn(app.locals.logger, "info");
  expect((await request(remindersPath, owner.cookie)).status).toBe(200);
  expect((await request(pipelinePath, owner.cookie)).status).toBe(200);
  expect(log).toHaveBeenCalledTimes(2);
  for (const secret of [event.id, run.id, name, url]) {
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  }
});
