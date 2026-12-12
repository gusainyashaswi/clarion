import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { prisma } from "@clarion/database";
import { createLogger } from "@clarion/shared";
import express from "express";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { AppError } from "../src/errors/app-error.js";
import { errorHandler } from "../src/errors/error-handler.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";
import { createPipelineRouter } from "../src/modules/pipeline/pipeline.routes.js";
import type { PipelineStep } from "../src/modules/pipeline/run-pipeline.js";

const lines = vi.hoisted(() => [] as string[]);
vi.mock("@clarion/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@clarion/shared")>();
  return {
    ...actual,
    createLogger: (options?: Parameters<typeof actual.createLogger>[0]) =>
      actual.createLogger(options, { write: (line) => lines.push(line) }),
  };
});

let lockKey: string;
let server: Server | undefined;
let releaseStep: (() => void) | undefined;
const users: string[] = [];

beforeEach(() => {
  lines.length = 0;
  lockKey = `manual-test-${randomUUID()}`;
  // Keep the real PostgreSQL lease behavior isolated from scheduler tests in other workers.
  const queryRaw = prisma.$queryRaw.bind(prisma);
  vi.spyOn(prisma, "$queryRaw").mockImplementation((query, ...values) =>
    queryRaw(query, ...(Array.isArray(query) && query.join("").includes("INSERT INTO pipeline_locks")
      ? [lockKey, ...values.slice(1)] : values)),
  );
  const deleteMany = prisma.pipelineLock.deleteMany.bind(prisma.pipelineLock);
  vi.spyOn(prisma.pipelineLock, "deleteMany").mockImplementation((args) =>
    deleteMany({ ...args, where: { ...args?.where, key: lockKey } }),
  );
});

afterEach(async () => {
  releaseStep?.();
  releaseStep = undefined;
  if (server) {
    await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    server = undefined;
  }
  const userIds = users.splice(0);
  await vi.waitFor(async () => {
    expect(await prisma.pipelineRun.count({ where: { userId: { in: userIds }, status: "running" } })).toBe(0);
  });
  vi.restoreAllMocks();
  await prisma.pipelineRun.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.pipelineLock.deleteMany({ where: { key: lockKey } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});
afterAll(() => prisma.$disconnect());

async function session() {
  const { id } = await prisma.user.create({ data: { email: `manual-${randomUUID()}@example.test` } });
  users.push(id);
  const token = randomUUID();
  await prisma.session.create({
    data: { userId: id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  return { userId: id, cookie: `clarion_session=${token}` };
}

async function listen(steps: PipelineStep[]) {
  const app = express();
  app.locals.logger = createLogger({ name: "api" });
  app.use(express.json());
  app.use("/api/v1/pipeline", createPipelineRouter(steps));
  app.use(errorHandler);
  server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
}

async function request(path: string, { cookie, body, method = "POST" }: { cookie?: string; body?: unknown; method?: string } = {}) {
  const address = server?.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/pipeline${path}`, {
    method, headers, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const success = { status: "succeeded", counts: {} } as const;

function blockedStep(): PipelineStep {
  const gate = new Promise<void>((resolve) => { releaseStep = resolve; });
  return { name: "sync", async run() { await gate; return success; } };
}

async function waitForCompletion(id: string, status: "succeeded" | "partial" | "failed") {
  return vi.waitFor(async () => {
    const row = await prisma.pipelineRun.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status, finishedAt: expect.any(Date) });
    expect(await prisma.pipelineLock.findUnique({ where: { key: lockKey } })).toBeNull();
    return row;
  });
}

test("requires a session before starting a run", async () => {
  const run = vi.fn();
  await listen([{ name: "sync", run }]);
  expect(await request("/run")).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
  expect(run).not.toHaveBeenCalled();
});

test("rejects a non-empty body without creating a run", async () => {
  const { userId, cookie } = await session();
  const run = vi.fn();
  await listen([{ name: "sync", run }]);
  expect(await request("/run", { cookie, body: { unexpected: true } }))
    .toMatchObject({ status: 400, body: { error: { code: "VALIDATION_ERROR" } } });
  expect(await prisma.pipelineRun.count({ where: { userId } })).toBe(0);
  expect(run).not.toHaveBeenCalled();
});

test("returns a minimal 202 while its owned run is running, rejects a second start, and releases the lock", async () => {
  const { userId, cookie } = await session();
  const findFirst = prisma.pipelineRun.findFirst.bind(prisma.pipelineRun);
  // Exclude global rows written by concurrent scheduler fixtures from this owner-specific assertion.
  vi.spyOn(prisma.pipelineRun, "findFirst").mockImplementation((args) =>
    findFirst({ ...args, where: { ...args?.where, userId } }),
  );
  await listen([blockedStep()]);
  const started = await request("/run", { cookie });
  const id = started.body.run.id;
  expect(started).toEqual({ status: 202, body: { run: { id: expect.any(String), trigger: "manual", status: "started" } } });
  expect(await prisma.pipelineRun.findUniqueOrThrow({ where: { id } })).toMatchObject({
    userId, trigger: "manual", status: "running", finishedAt: null, stepsJson: {},
  });
  expect(await request("/last-run", { cookie, method: "GET" })).toMatchObject({
    status: 200, body: { run: { id, status: "running", trigger: "manual", steps: {} } },
  });
  expect(await request("/run", { cookie })).toMatchObject({ status: 409, body: { error: { code: "PIPELINE_BUSY" } } });
  expect(await prisma.pipelineRun.count({ where: { userId } })).toBe(1);
  releaseStep!();
  await waitForCompletion(id, "succeeded");
  const next = await request("/run", { cookie });
  expect(next.status).toBe(202);
  await waitForCompletion(next.body.run.id, "succeeded");
});

test("shares an existing unexpired lease and writes no run row", async () => {
  const { userId, cookie } = await session();
  await prisma.pipelineLock.create({ data: { key: lockKey, lockedUntil: new Date(Date.now() + 60_000) } });
  await listen([]);
  expect(await request("/run", { cookie })).toMatchObject({ status: 409, body: { error: { code: "PIPELINE_BUSY" } } });
  expect(await prisma.pipelineRun.count({ where: { userId } })).toBe(0);
});

test("takes over an expired lease and records Chat step counts without logging private data", async () => {
  const { userId, cookie } = await session();
  await prisma.pipelineLock.create({ data: { key: lockKey, lockedUntil: new Date(Date.now() - 60_000) } });
  const secret = "private Chat text and name fixture";
  const run = vi.fn(async () => ({
    status: "succeeded" as const, counts: { accounts: 1, messagesFetched: 2, [secret]: 3 },
  }));
  await listen([{ name: "chatSync", run }]);
  const started = await request("/run", { cookie });
  expect(started.status).toBe(202);
  const id = started.body.run.id;
  const row = await waitForCompletion(id, "succeeded");
  expect(run).toHaveBeenCalledTimes(1);
  expect(row.stepsJson).toEqual({ chatSync: { status: "succeeded", counts: { accounts: 1, messagesFetched: 2 } } });
  const log = JSON.parse(lines[0]);
  const { level, time, pid, hostname, name, ...payload } = log;
  expect(payload).toEqual({ runId: id, trigger: "manual", status: "succeeded", counts: { chatSync: { accounts: 1, messagesFetched: 2 } } });
  expect(lines.join("")).not.toContain(secret);
  expect(lines.join("")).not.toContain(userId);
});

test("records step failures after 202 and releases the lease for the next run", async () => {
  const { cookie } = await session();
  const sync = vi.fn<PipelineStep["run"]>()
    .mockRejectedValueOnce(new AppError("private failure", 502, "FIXTURE_FAILED", false))
    .mockResolvedValue(success);
  const classify = vi.fn<PipelineStep["run"]>()
    .mockRejectedValueOnce(new Error("private classifier details"))
    .mockResolvedValue(success);
  await listen([{ name: "sync", run: sync }, { name: "classify", run: classify }]);
  const started = await request("/run", { cookie });
  expect(started.status).toBe(202);
  const row = await waitForCompletion(started.body.run.id, "failed");
  expect(row).toMatchObject({
    errorCode: "FIXTURE_FAILED",
    stepsJson: { sync: { status: "failed", errorCode: "FIXTURE_FAILED" } },
  });
  expect(JSON.stringify(row.stepsJson)).not.toContain("private");
  const next = await request("/run", { cookie });
  expect(next.status).toBe(202);
  await waitForCompletion(next.body.run.id, "succeeded");
});

test("finalizes and releases the lease after an unexpected run update failure", async () => {
  const { cookie } = await session();
  vi.spyOn(prisma.pipelineRun, "update").mockRejectedValueOnce(new Error("private database details"));
  await listen([{ name: "sync", async run() { return success; } }]);
  const started = await request("/run", { cookie });
  expect(started.status).toBe(202);
  const row = await waitForCompletion(started.body.run.id, "failed");
  expect(row).toMatchObject({
    errorCode: "PIPELINE_UNEXPECTED",
    stepsJson: { runRow: { status: "failed", errorCode: "PIPELINE_UNEXPECTED" } },
  });
  expect(JSON.stringify(row.stepsJson)).not.toContain("private database details");
});
