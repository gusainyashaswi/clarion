import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { prisma } from "../src/index.js";

let email: string;
let userId: string;
let connectedAccountId: string;

beforeEach(async () => {
  const externalAccountId = randomUUID();
  email = `sync-${externalAccountId}@example.test`;
  const user = await prisma.user.create({ data: { email } });
  userId = user.id;
  const source = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId },
  });
  const account = await prisma.connectedAccount.create({
    data: { userId, sourceId: source.id, provider: "gmail", externalAccountId, email, grantedScopes: [] },
  });
  connectedAccountId = account.id;
});

afterEach(async () => {
  await prisma.user.deleteMany({ where: { email } });
});

afterAll(() => prisma.$disconnect());

function runData() {
  return {
    connectedAccountId,
    userId,
    status: "running",
    trigger: "manual",
    startedAt: new Date(),
  } as const;
}

test("starts checkpoints with all optional fields null", async () => {
  const checkpoint = await prisma.syncCheckpoint.create({ data: { connectedAccountId } });
  expect(checkpoint).toMatchObject({
    connectedAccountId,
    lastHistoryId: null,
    lastSuccessfulSyncAt: null,
    initialSyncCompletedAt: null,
  });
});

test("rejects a second checkpoint for the same connected account", async () => {
  await prisma.syncCheckpoint.create({ data: { connectedAccountId } });
  await expect(prisma.syncCheckpoint.create({ data: { connectedAccountId } }))
    .rejects.toMatchObject({ code: "P2002" });
});

test("starts a manual running sync with both counters at zero", async () => {
  const run = await prisma.syncRun.create({ data: runData() });
  expect(run).toMatchObject({
    connectedAccountId, userId, status: "running", trigger: "manual",
    messagesFetched: 0, messagesStored: 0, finishedAt: null,
  });
});

test("rejects an invalid sync status at the database", async () => {
  const invalid = "unknown";
  await expect(prisma.$executeRaw`
    INSERT INTO sync_runs (connected_account_id, user_id, status, trigger, started_at)
    VALUES (${connectedAccountId}::uuid, ${userId}::uuid, ${invalid}::"SyncRunStatus", 'manual', now())
  `).rejects.toMatchObject({
    code: "P2010",
    meta: { driverAdapterError: { cause: { originalCode: "22P02" } } },
  });
});

test("deleting a connected account cascades to its checkpoint and runs", async () => {
  const checkpoint = await prisma.syncCheckpoint.create({ data: { connectedAccountId } });
  const run = await prisma.syncRun.create({ data: runData() });

  await prisma.connectedAccount.delete({ where: { id: connectedAccountId } });

  await expect(prisma.syncCheckpoint.findUnique({ where: { id: checkpoint.id } })).resolves.toBeNull();
  await expect(prisma.syncRun.findUnique({ where: { id: run.id } })).resolves.toBeNull();
});

test("deleting a user removes their sync runs", async () => {
  const { id } = await prisma.syncRun.create({ data: runData() });
  await prisma.user.delete({ where: { id: userId } });
  await expect(prisma.syncRun.findUnique({ where: { id } })).resolves.toBeNull();
});

test("persists null and machine-readable error codes as supplied", async () => {
  const first = await prisma.syncRun.create({ data: { ...runData(), errorCode: null } });
  const second = await prisma.syncRun.create({
    data: { ...runData(), status: "failed", errorCode: "GMAIL_UNAVAILABLE" },
  });

  await expect(prisma.syncRun.findUniqueOrThrow({ where: { id: first.id } }))
    .resolves.toMatchObject({ errorCode: null });
  await expect(prisma.syncRun.findUniqueOrThrow({ where: { id: second.id } }))
    .resolves.toMatchObject({ errorCode: "GMAIL_UNAVAILABLE" });
});

test("stores only the expected sync run columns", async () => {
  const rows = await prisma.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sync_runs'
    ORDER BY ordinal_position
  `;
  expect(rows.map(({ column_name }) => column_name)).toEqual([
    "id", "connected_account_id", "user_id", "status", "trigger", "started_at",
    "finished_at", "messages_fetched", "messages_stored", "error_code", "created_at",
  ]);
});
