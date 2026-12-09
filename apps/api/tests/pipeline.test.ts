import { randomUUID } from "node:crypto";
import * as ai from "@clarion/ai";
import type { Classifier } from "@clarion/ai";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { AppError } from "../src/errors/app-error.js";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import * as classification from "../src/modules/classification/classify-messages.js";
import { classifyMessages } from "../src/modules/classification/classify-messages.js";
import * as extraction from "../src/modules/extraction/extract-messages.js";
import * as records from "../src/modules/records/build-records.js";
import { runPipeline, syncActiveAccounts, type PipelineStep } from "../src/modules/pipeline/run-pipeline.js";
import { printPipelineFailure } from "../src/scripts/run-scheduled-pipeline.js";
import * as gmailSync from "../src/modules/sync/sync.service.js";
import type { runSync } from "../src/modules/sync/sync.service.js";

vi.mock("@clarion/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@clarion/ai")>();
  return { ...actual, createClassifier: vi.fn(actual.createClassifier), createExtractor: vi.fn(actual.createExtractor) };
});

const lines = vi.hoisted(() => [] as string[]);
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return { ...shared, createLogger: () => shared.createLogger({ level: "info" }, { write: (line) => lines.push(line) }) };
});

const names = ["sync", "classify", "extractEvents", "extractOpportunities", "buildEvents", "buildOpportunities"] as const;
const fixtureTimes: Date[] = [];
const fixtureLocks: Date[] = [];
const fixtureUsers: string[] = [];
const leaseMs = 90 * 60_000;
let offset = 0;

function startTime() {
  const time = new Date(Date.now() + ++offset * 1000);
  fixtureTimes.push(time);
  return time;
}

function stepsFor(recorder: string[] = []): PipelineStep[] {
  return names.map((name) => ({ name, async run() {
    recorder.push(name);
    return { status: "succeeded", counts: { scanned: 3 } };
  } }));
}

async function seedLock(lockedUntil: Date) {
  fixtureLocks.push(lockedUntil);
  await prisma.pipelineLock.create({ data: { key: "pipeline", lockedUntil } });
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  lines.length = 0;
  await prisma.pipelineRun.deleteMany({ where: { startedAt: { in: fixtureTimes.splice(0) } } });
  await prisma.pipelineLock.deleteMany({ where: { key: "pipeline", lockedUntil: { in: fixtureLocks.splice(0) } } });
  await prisma.user.deleteMany({ where: { id: { in: fixtureUsers.splice(0) } } });
});
afterAll(() => prisma.$disconnect());

test("persists a scheduled run with safe per-step counts and logs the summary in order", async () => {
  const now = startTime();
  const recorder: string[] = [];
  const steps = stepsFor(recorder);
  const privateValue = "Fixture private subject name https://example.test " + randomUUID();
  steps[0].run = async () => {
    recorder.push("sync");
    expect(await prisma.pipelineRun.findFirst({ where: { startedAt: now } })).toMatchObject({ status: "running", stepsJson: {} });
    return { status: "succeeded", counts: { scanned: 3, [privateValue]: 8 } };
  };
  const result = await runPipeline({ now, trigger: "scheduled", steps });
  expect(result.status).toBe("succeeded");
  expect(recorder).toEqual(names);
  const rows = await prisma.pipelineRun.findMany({ where: { startedAt: now } });
  const expectedSteps = Object.fromEntries(names.map((name) => [name, { status: "succeeded", counts: { scanned: 3 } }]));
  expect(rows).toEqual([expect.objectContaining({ trigger: "scheduled", status: "succeeded", finishedAt: expect.any(Date), stepsJson: expectedSteps })]);
  expect(JSON.stringify(rows[0].stepsJson)).not.toContain(privateValue);
  expect(lines).toHaveLength(1);
  const { level, time, pid, hostname, ...payload } = JSON.parse(lines[0]);
  expect(payload).toEqual({
    runId: rows[0].id, trigger: "scheduled", status: "succeeded",
    counts: Object.fromEntries(names.map((name) => [name, { scanned: 3 }])),
  });
  expect(lines[0]).not.toContain(privateValue);
});

test("isolates a failed account, continues to classification, and records manual trigger", async () => {
  const rows = [];
  for (let index = 0; index < 2; index++) {
    const email = `pipeline-${randomUUID()}@example.test`;
    const { id: userId } = await prisma.user.create({ data: { email } });
    fixtureUsers.push(userId);
    rows.push(await prisma.connectedAccount.create({
      data: { userId, provider: "gmail", externalAccountId: randomUUID(), email, grantedScopes: [] },
    }));
  }
  vi.spyOn(prisma.connectedAccount, "findMany").mockResolvedValue(rows);
  const now = startTime();
  const sync = vi.fn<typeof runSync>()
    .mockRejectedValueOnce(new AppError("Private fixture failure", 502, "GMAIL_REQUEST_FAILED", false))
    .mockResolvedValueOnce({ run: { messagesFetched: 3, messagesStored: 2 }, path: "incremental" } as Awaited<ReturnType<typeof runSync>>);
  const recorder: string[] = [];
  const steps = stepsFor(recorder);
  steps[0].run = async () => {
    recorder.push("sync");
    return syncActiveAccounts("manual", now, sync);
  };
  const result = await runPipeline({ now, trigger: "manual", steps });
  expect(result).toMatchObject({
    trigger: "manual", status: "partial", steps: {
      sync: { status: "partial", counts: { accounts: 2, synced: 1, failed: 1, messagesFetched: 3, messagesStored: 2 },
        errorCodes: ["GMAIL_REQUEST_FAILED"] },
      classify: { status: "succeeded" },
    },
  });
  expect(recorder).toEqual(names);
  expect(sync.mock.calls.map(([input]) => input)).toEqual(rows.map(({ id, userId }) => ({ accountId: id, userId, now, trigger: "manual" })));
  expect(await prisma.pipelineRun.findFirst({ where: { startedAt: now } })).toMatchObject({ trigger: "manual" });
});

test("records a thrown classification failure without stopping extraction", async () => {
  const now = startTime();
  const recorder: string[] = [];
  const steps = stepsFor(recorder);
  steps[1].run = async () => {
    recorder.push("classify");
    throw new Error("A private name, subject, URL, or identifier");
  };
  const result = await runPipeline({ now, trigger: "scheduled", steps });
  expect(result).toMatchObject({
    status: "partial", errorCode: "UNKNOWN_STEP_ERROR",
    steps: { classify: { status: "failed", errorCode: "UNKNOWN_STEP_ERROR" } },
  });
  expect(recorder).toEqual(names);
  expect(JSON.stringify(result)).not.toContain("A private");
  expect(await prisma.pipelineLock.findUnique({ where: { key: "pipeline" } })).toBeNull();
});

test("skips a held lock without writing a run or calling any step", async () => {
  const now = startTime();
  await seedLock(new Date(now.getTime() + leaseMs));
  const run = vi.fn();
  expect(await runPipeline({ now, trigger: "scheduled", steps: [{ name: "sync", run }] }))
    .toEqual({ trigger: "scheduled", status: "skipped", reason: "LOCK_HELD" });
  expect(await prisma.pipelineRun.count({ where: { startedAt: now } })).toBe(0);
  expect(run).not.toHaveBeenCalled();
});

test("takes over an expired lease and releases it for the next run", async () => {
  const now = startTime();
  await seedLock(new Date(now.getTime() - 1));
  expect((await runPipeline({ now, trigger: "scheduled", steps: stepsFor() })).status).toBe("succeeded");
  expect((await runPipeline({ now: startTime(), trigger: "scheduled", steps: stepsFor() })).status).toBe("succeeded");
  expect(await prisma.pipelineLock.findUnique({ where: { key: "pipeline" } })).toBeNull();
});

test("marks outright sync and classification failure as failed and still releases the lock", async () => {
  const recorder: string[] = [];
  const steps = stepsFor(recorder);
  for (const name of ["sync", "classify"] as const) {
    const step = steps.find((item) => item.name === name)!;
    step.run = async () => {
      recorder.push(name);
      throw new AppError("Private fixture failure", 502, "FIXTURE_FAILED", false);
    };
  }
  const failure = await runPipeline({ now: startTime(), trigger: "manual", steps });
  expect(failure).toMatchObject({ status: "failed", errorCode: "FIXTURE_FAILED" });
  expect(recorder).toEqual(names);
  expect((await runPipeline({ now: startTime(), trigger: "manual", steps: stepsFor() })).status).toBe("succeeded");
});

test("concurrent calls cannot both acquire the lease", async () => {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const first = runPipeline({ now: startTime(), trigger: "scheduled", steps: [{ name: "sync", async run() {
    entered();
    await gate;
    return { status: "succeeded", counts: {} };
  } }] });
  await started;
  try {
    const secondTime = startTime();
    expect(await runPipeline({ now: secondTime, trigger: "scheduled", steps: stepsFor() }))
      .toMatchObject({ status: "skipped", reason: "LOCK_HELD" });
    expect(await prisma.pipelineRun.count({ where: { startedAt: secondTime } })).toBe(0);
  } finally {
    release();
    await first;
  }
});

test("records a thrown sync code without storing the error text or stack", async () => {
  const now = startTime();
  const error = Object.assign(new Error("private fixture https://example.test/secret"), { code: "SYNC_FAILED" });
  const result = await runPipeline({ now, trigger: "scheduled", steps: [{
    name: "sync", async run() { throw error; },
  }] });
  const row = await prisma.pipelineRun.findFirstOrThrow({ where: { startedAt: now } });
  expect(result).toMatchObject({ status: "partial", errorCode: "SYNC_FAILED" });
  expect(row).toMatchObject({ errorCode: "SYNC_FAILED" });
  expect(row.stepsJson).toEqual({
    sync: { status: "failed", counts: {}, errorCode: "SYNC_FAILED", errorCodes: ["SYNC_FAILED"] },
  });
  const stored = JSON.stringify(row.stepsJson);
  expect(stored).not.toContain(error.message);
  expect(stored).not.toContain("https://example.test");
  expect(stored).not.toContain("stack");
});

test("records an infrastructure failure under the lock stage", async () => {
  const now = startTime();
  vi.spyOn(prisma, "$queryRaw").mockRejectedValueOnce(new Error("private lock failure"));
  const run = vi.fn();
  const result = await runPipeline({ now, trigger: "scheduled", steps: [{ name: "sync", run }] });
  const expected = { lock: { status: "failed", counts: {}, errorCode: "PIPELINE_UNEXPECTED" } };
  expect(result).toMatchObject({ status: "failed", errorCode: "PIPELINE_UNEXPECTED", steps: expected });
  expect(await prisma.pipelineRun.findFirst({ where: { startedAt: now } })).toMatchObject({
    status: "failed", errorCode: "PIPELINE_UNEXPECTED", stepsJson: expected,
  });
  expect(run).not.toHaveBeenCalled();
});

test("prints only the first failure's run-level code, step name, and step code", () => {
  const output = vi.spyOn(console, "error").mockImplementation(() => {});
  printPipelineFailure({
    trigger: "scheduled", status: "partial", runId: "private-id", errorCode: "SYNC_FAILED",
    steps: {
      sync: { status: "failed", counts: { failed: 2 }, errorCode: "SYNC_FAILED" },
      classify: { status: "failed", counts: {}, errorCode: "OTHER_FAILED" },
    },
  });
  expect(output.mock.calls).toEqual([
    ['{"errorCode":"SYNC_FAILED","step":"sync","stepErrorCode":"SYNC_FAILED"}'],
  ]);
});

test("scheduled sync uses only Gmail accounts when an active Chat account exists", async () => {
  const email = `pipeline-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  fixtureUsers.push(userId);
  const [gmail, chat] = await Promise.all((["gmail", "chat"] as const).map((provider) =>
    prisma.connectedAccount.create({ data: {
      userId, provider, externalAccountId: randomUUID(), email, grantedScopes: [],
    } }),
  ));
  const findMany = prisma.connectedAccount.findMany.bind(prisma.connectedAccount);
  vi.spyOn(prisma.connectedAccount, "findMany").mockImplementation((args) =>
    findMany({ ...args, where: { ...args?.where, userId } }),
  );
  const sync = vi.fn<typeof runSync>().mockResolvedValue({
    run: { messagesFetched: 1, messagesStored: 1 }, path: "incremental",
  } as Awaited<ReturnType<typeof runSync>>);
  const now = startTime();
  const result = await runPipeline({ now, trigger: "scheduled", steps: [
    { name: "sync", run: () => syncActiveAccounts("scheduled", now, sync) },
  ] });
  expect(sync.mock.calls).toEqual([[{ accountId: gmail.id, userId, now, trigger: "scheduled" }]]);
  expect(await prisma.syncRun.count({ where: { connectedAccountId: chat.id } })).toBe(0);
  expect(result).toMatchObject({ status: "succeeded", steps: {
    sync: { status: "succeeded", counts: { accounts: 1, synced: 1, messagesFetched: 1, messagesStored: 1, failed: 0 } },
  } });
});

test("scheduled pipeline classifies only Gmail and records zero Chat classifications", async () => {
  const { id: userId } = await prisma.user.create({ data: { email: `pipeline-${randomUUID()}@example.test` } });
  fixtureUsers.push(userId);
  const [gmail, chat] = await Promise.all((["gmail", "google_chat"] as const).map(async (provider) => {
    const source = await prisma.source.create({
      data: { userId, provider, externalAccountId: randomUUID() },
    });
    return prisma.message.create({
      data: {
        userId, sourceId: source.id, externalId: randomUUID(), sentAt: new Date(),
        sender: "fixture@example.test", subject: null, content: `${provider} fixture message`,
      },
    });
  }));
  const classify = vi.fn<Classifier["classify"]>().mockResolvedValue({ category: "general", confidence: 1 });
  const classifier: Classifier = { name: "gemini", model: "fixture-only", classify };
  const now = startTime();
  const result = await runPipeline({ now, trigger: "scheduled", steps: [{
    name: "classify",
    async run() {
      return { status: "succeeded", counts: await classifyMessages({ userId, classifier }) };
    },
  }] });

  expect(classify.mock.calls).toEqual([[{ subject: gmail.subject, sender: gmail.sender, content: gmail.content }]]);
  expect(result).toMatchObject({ status: "succeeded", steps: {
    classify: { status: "succeeded", counts: { scanned: 1, classified: 1, failed: 0 } },
  } });
  expect(await prisma.messageClassification.count({ where: { messageId: gmail.id } })).toBe(1);
  expect(await prisma.messageClassification.count({ where: { messageId: chat.id } })).toBe(0);
});

async function scheduledChatFixture(selections: { externalSpaceId: string; enabled: boolean }[] = []) {
  const email = `pipeline-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  fixtureUsers.push(userId);
  const findMany = prisma.connectedAccount.findMany.bind(prisma.connectedAccount);
  vi.spyOn(prisma.connectedAccount, "findMany").mockImplementation((args) =>
    findMany({ ...args, where: { ...args?.where, userId } }),
  );
  const source = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const gmail = await prisma.connectedAccount.create({
    data: { userId, provider: "gmail", externalAccountId: source.externalAccountId, email, grantedScopes: [], sourceId: source.id },
  });
  await prisma.message.create({ data: {
    userId, sourceId: source.id, externalId: "gmail-fixture", sentAt: new Date(),
    sender: "fixture-gmail", content: "fixture Gmail content",
  } });
  for (const selection of selections) {
    await prisma.connectedAccount.create({
      data: {
        userId, provider: "chat", externalAccountId: randomUUID(), email, grantedScopes: [],
        credential: { create: {
          encryptedRefreshToken: encryptToken("fixture-refresh", Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64")),
        } },
        chatSpaceSelections: { create: { ...selection, displayName: "private space display fixture" } },
      },
    });
  }
  const sync = vi.spyOn(gmailSync, "runSync").mockResolvedValue({
    run: { messagesFetched: 0, messagesStored: 0 }, path: "incremental",
  } as Awaited<ReturnType<typeof runSync>>);
  const classify = vi.fn<Classifier["classify"]>().mockResolvedValue({ category: "general", confidence: 1 });
  const realClassify = classification.classifyMessages;
  vi.spyOn(classification, "classifyMessages").mockImplementation((options) => realClassify({ ...options, userId }));
  vi.mocked(ai.createClassifier).mockReturnValueOnce({ name: "gemini", model: "fixture-only", classify });
  vi.mocked(ai.createExtractor).mockReturnValueOnce({} as ReturnType<typeof ai.createExtractor>);
  vi.spyOn(extraction, "extractMessages").mockResolvedValue({ scanned: 0, extracted: 0, failed: 0 });
  vi.spyOn(records, "buildRecords").mockResolvedValue({ scanned: 0, created: 0, skipped: 0, flagged: 0 });
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", fetcher);
  return { userId, gmailId: gmail.id, sync, classify, fetcher };
}

const zeroChatCounts = { accounts: 0, synced: 0, failed: 0, messagesFetched: 0, messagesStored: 0 };

test("scheduled Chat sync stores enabled-space messages and records only counts before Gmail-only classification", async () => {
  const fixture = await scheduledChatFixture([{ externalSpaceId: "spaces/fixture-private", enabled: true }]);
  fixture.fetcher
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-access", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ name: "spaces/fixture-private", spaceType: "SPACE" }))
    .mockResolvedValueOnce(Response.json({ messages: [{
      name: "spaces/fixture-private/messages/private-message-id", createTime: "2026-12-06T17:00:00Z",
      sender: { name: "users/fixture-private-sender" }, text: "private Chat content fixture",
    }] }));
  const now = startTime();
  const result = await runPipeline({ now, trigger: "scheduled" });
  const row = await prisma.pipelineRun.findFirstOrThrow({ where: { startedAt: now } });
  const step = { status: "succeeded", counts: { accounts: 1, synced: 1, failed: 0, messagesFetched: 1, messagesStored: 1 } };
  expect(result).toMatchObject({ status: "succeeded", steps: { chatSync: step } });
  expect(row.stepsJson).toMatchObject({ chatSync: step });
  expect(Object.keys(row.stepsJson as object)).toContain("chatSync");
  const stored = await prisma.message.findFirstOrThrow({
    where: { userId: fixture.userId, source: { provider: "google_chat" } },
  });
  expect(await prisma.syncRun.count({ where: { userId: fixture.userId, trigger: "scheduled", status: "succeeded" } })).toBe(1);
  expect(await prisma.messageClassification.count({ where: { messageId: stored.id } })).toBe(0);
  expect(fixture.classify.mock.calls).toEqual([[{ subject: null, sender: "fixture-gmail", content: "fixture Gmail content" }]]);
  expect(fixture.fetcher).toHaveBeenCalledTimes(3);
  const serialized = JSON.stringify(row.stepsJson) + lines.join("");
  for (const value of ["private Chat content fixture", "fixture-private-sender", "private space display fixture",
    "spaces/fixture-private", "private-message-id", stored.id, "fixture-access", "fixture-refresh"]) {
    expect(serialized).not.toContain(value);
  }
});

test("scheduled run records zero Chat accounts and still runs Gmail steps", async () => {
  const fixture = await scheduledChatFixture();
  const now = startTime();
  const result = await runPipeline({ now, trigger: "scheduled" });
  expect(result).toMatchObject({ status: "succeeded", steps: { chatSync: { status: "succeeded", counts: zeroChatCounts } } });
  expect(fixture.sync).toHaveBeenCalledExactlyOnceWith({
    userId: fixture.userId, accountId: fixture.gmailId, now, trigger: "scheduled",
  });
  expect(fixture.classify).toHaveBeenCalledTimes(1);
  expect(fixture.fetcher).not.toHaveBeenCalled();
});

test("Chat failure records its code and leaves the scheduled run partial with Gmail steps succeeding", async () => {
  const fixture = await scheduledChatFixture([{ externalSpaceId: "spaces/fixture-private", enabled: true }]);
  fixture.fetcher.mockResolvedValueOnce(Response.json({ error: "fixture private provider text" }, { status: 403 }));
  const now = startTime();
  const result = await runPipeline({ now, trigger: "scheduled" });
  expect(result).toMatchObject({ status: "partial", errorCode: "OAUTH_REFRESH_FAILED", steps: {
    sync: { status: "succeeded" },
    chatSync: { status: "failed", errorCode: "OAUTH_REFRESH_FAILED", counts: {
      ...zeroChatCounts, accounts: 1, failed: 1,
    } },
    classify: { status: "succeeded" },
  } });
  expect(fixture.sync).toHaveBeenCalledTimes(1);
  expect(fixture.classify).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toContain("fixture private provider text");
});

test("scheduled Chat sync skips disabled selections and never lists direct-message contents", async () => {
  const fixture = await scheduledChatFixture([
    { externalSpaceId: "spaces/disabled", enabled: false },
    { externalSpaceId: "spaces/direct", enabled: true },
  ]);
  fixture.fetcher
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-access", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ name: "spaces/direct", spaceType: "DIRECT_MESSAGE" }));
  const result = await runPipeline({ now: startTime(), trigger: "scheduled" });
  expect(result).toMatchObject({ status: "partial", steps: {
    chatSync: { errorCode: "CHAT_SPACE_INELIGIBLE", counts: { ...zeroChatCounts, accounts: 1, failed: 1 } },
  } });
  expect(fixture.fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname))
    .toEqual(["/token", "/v1/spaces/direct"]);
});
