import { randomUUID } from "node:crypto";
import { stderr } from "node:process";
import { createClassifier, createExtractor } from "@clarion/ai";
import { createLogger, loadEnv } from "@clarion/shared";
import { runChatSync } from "../chat/chat-sync.js";
import { classifyMessages } from "../classification/classify-messages.js";
import { extractMessages } from "../extraction/extract-messages.js";
import { buildRecords } from "../records/build-records.js";
import { runSync } from "../sync/sync.service.js";

type Trigger = "scheduled" | "manual";
type StepName = "sync" | "chatSync" | "classify" | "extractEvents" | "extractOpportunities" | "buildEvents" | "buildOpportunities";
const countKeys = [
  "accounts", "synced", "messagesFetched", "messagesStored", "scanned",
  "classified", "extracted", "created", "skipped", "flagged", "failed",
] as const;
type Counts = Partial<Record<typeof countKeys[number], number>>;
type StepOutcome = { status: "succeeded" | "partial" | "failed"; counts: Counts; errorCodes?: string[] };
type RecordedStep = StepOutcome & { errorCode?: string };
type Stage = "lock" | "runRow" | "lockRelease";
type StepLog = Partial<Record<StepName | Stage, RecordedStep>>;
export class PipelineInfrastructureError extends Error {
  readonly code = "PIPELINE_UNEXPECTED";

  constructor(readonly stage: Stage | "database") {
    super("PIPELINE_UNEXPECTED");
  }
}
export type PipelineStep = { name: StepName; run: () => Promise<StepOutcome> };
export type PipelineResult =
  | { trigger: Trigger; status: "skipped"; reason: "LOCK_HELD" }
  | { trigger: Trigger; status: "succeeded" | "partial" | "failed"; runId: string; steps: StepLog; errorCode: string | null };

const lockKey = "pipeline";
const leaseDurationMs = 90 * 60_000;

function isErrorCode(code: unknown): code is string {
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code);
}

function safeErrorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error && isErrorCode(error.code)
    ? error.code : "UNKNOWN_STEP_ERROR";
}

function countedOutcome(counts: Counts, total: number, errorCodes: string[] = []): StepOutcome {
  const failed = counts.failed ?? 0;
  return {
    status: !failed ? "succeeded" : failed === total ? "failed" : "partial",
    counts,
    ...(failed ? { errorCodes } : {}),
  };
}

export async function syncActiveAccounts(trigger: Trigger, now: Date, sync: typeof runSync = runSync): Promise<StepOutcome> {
  const { prisma } = await import("@clarion/database");
  const accounts = await prisma.connectedAccount.findMany({
    where: { status: "active", provider: "gmail" }, select: { id: true, userId: true }, orderBy: { id: "asc" },
  });
  const counts = { accounts: accounts.length, synced: 0, failed: 0, messagesFetched: 0, messagesStored: 0 };
  const errorCodes = new Set<string>();
  for (const { id: accountId, userId } of accounts) {
    try {
      const { run } = await sync({ accountId, userId, now, trigger });
      counts.synced++;
      counts.messagesFetched += run.messagesFetched;
      counts.messagesStored += run.messagesStored;
    } catch (error) {
      counts.failed++;
      errorCodes.add(safeErrorCode(error));
    }
  }
  return countedOutcome(counts, counts.accounts, [...errorCodes]);
}

export async function syncActiveChatAccounts(now: Date, sync: typeof runChatSync = runChatSync): Promise<StepOutcome> {
  const { prisma } = await import("@clarion/database");
  const accounts = await prisma.connectedAccount.findMany({
    where: { status: "active", provider: "chat", chatSpaceSelections: { some: { enabled: true } } },
    select: { id: true, userId: true },
    orderBy: { id: "asc" },
  });
  const counts = { accounts: accounts.length, synced: 0, failed: 0, messagesFetched: 0, messagesStored: 0 };
  const errorCodes = new Set<string>();
  for (const { id: accountId, userId } of accounts) {
    try {
      const run = await sync({ accountId, userId, now, trigger: "scheduled" });
      counts.synced++;
      counts.messagesFetched += run.messagesFetched;
      counts.messagesStored += run.messagesStored;
    } catch (error) {
      counts.failed++;
      errorCodes.add(safeErrorCode(error));
    }
  }
  return countedOutcome(counts, counts.accounts, [...errorCodes]);
}

function realSteps(trigger: Trigger, now: Date): PipelineStep[] {
  let extractor: ReturnType<typeof createExtractor> | undefined;
  async function extract(kind: "event" | "opportunity") {
    extractor ??= createExtractor(loadEnv());
    const counts = await extractMessages({ extractor, kind });
    return countedOutcome(counts, counts.scanned, ["EXTRACTION_ITEMS_FAILED"]);
  }
  const chatSteps: PipelineStep[] = trigger === "scheduled"
    ? [{ name: "chatSync", run: () => syncActiveChatAccounts(now) }]
    : [];
  return [
    { name: "sync", run: () => syncActiveAccounts(trigger, now) },
    ...chatSteps,
    { name: "classify", async run() {
      const counts = await classifyMessages({ classifier: createClassifier(loadEnv()) });
      return countedOutcome(counts, counts.scanned, ["CLASSIFICATION_ITEMS_FAILED"]);
    } },
    { name: "extractEvents", run: () => extract("event") },
    { name: "extractOpportunities", run: () => extract("opportunity") },
    { name: "buildEvents", async run() {
      return { status: "succeeded", counts: await buildRecords({ kind: "event" }) };
    } },
    { name: "buildOpportunities", async run() {
      return { status: "succeeded", counts: await buildRecords({ kind: "opportunity" }) };
    } },
  ];
}

function safeStep({ status, counts, errorCodes }: StepOutcome): RecordedStep {
  const safeCounts: Counts = {};
  for (const key of countKeys) {
    const count = counts[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
      safeCounts[key] = count;
    }
  }
  if (status === "succeeded") return { status, counts: safeCounts };
  const codes = errorCodes?.filter(isErrorCode) ?? [];
  const errorCode = codes[0] ?? "UNKNOWN_STEP_ERROR";
  return { status, counts: safeCounts, errorCode, errorCodes: codes.length ? codes : [errorCode] };
}

export function pipelineCounts(steps: StepLog) {
  return Object.fromEntries(Object.entries(steps).map(([name, step]) => [name, step.counts]));
}

export async function runPipeline({
  trigger, now, steps = realSteps(trigger, now),
}: { trigger: Trigger; now: Date; steps?: readonly PipelineStep[] }): Promise<PipelineResult> {
  const { prisma } = await import("@clarion/database").catch(() => {
    throw new PipelineInfrastructureError("database");
  });
  const runId = randomUUID();
  const lockedUntil = new Date(now.getTime() + leaseDurationMs);
  const outcomes: StepLog = {};
  let stage: Stage = "lock";
  let acquired = false;
  let completed = false;

  try {
    try {
      const rows = await prisma.$queryRaw<{ key: string }[]>`
        INSERT INTO pipeline_locks (key, locked_until) VALUES (${lockKey}, ${lockedUntil})
        ON CONFLICT (key) DO UPDATE SET locked_until = EXCLUDED.locked_until
        WHERE pipeline_locks.locked_until <= ${now}
        RETURNING key
      `;
      acquired = rows.length > 0;
      if (!acquired) return { trigger, status: "skipped", reason: "LOCK_HELD" };

      stage = "runRow";
      await prisma.pipelineRun.create({
        data: { id: runId, trigger, status: "running", startedAt: now }, select: { id: true },
      });
      for (const step of steps) {
        try {
          outcomes[step.name] = safeStep(await step.run());
        } catch (error) {
          // Downstream stages can still process prior successful work.
          const errorCode = safeErrorCode(error);
          outcomes[step.name] = { status: "failed", counts: {}, errorCode, errorCodes: [errorCode] };
        }
      }
      const failure = Object.values(outcomes).find((step) => step.status !== "succeeded");
      const status = outcomes.sync?.status === "failed" && outcomes.classify?.status === "failed" ? "failed"
        : failure ? "partial" : "succeeded";
      const errorCode = failure?.errorCode ?? null;
      await prisma.pipelineRun.update({
        where: { id: runId },
        data: { status, stepsJson: outcomes, finishedAt: new Date(), errorCode },
      });
      completed = true;
      createLogger({ name: "pipeline" }, stderr).info({ runId, trigger, status, counts: pipelineCounts(outcomes) });
      return { trigger, status, runId, steps: outcomes, errorCode };
    } finally {
      if (acquired) {
        try {
          // A process whose lease expired must never release its successor's lock.
          await prisma.pipelineLock.deleteMany({ where: { key: lockKey, lockedUntil } });
        } catch {
          if (completed) {
            stage = "lockRelease";
            throw new PipelineInfrastructureError(stage);
          }
        }
      }
    }
  } catch {
    const failure = new PipelineInfrastructureError(stage);
    outcomes[stage] = { status: "failed", counts: {}, errorCode: failure.code };
    const errorCode = Object.values(outcomes).find((step) => step.status !== "succeeded")?.errorCode ?? failure.code;
    const data = { status: "failed", stepsJson: outcomes, finishedAt: new Date(), errorCode };
    try {
      await prisma.pipelineRun.upsert({
        where: { id: runId },
        create: { ...data, id: runId, trigger, startedAt: now },
        update: data,
      });
    } catch {
      // If the database cannot accept the diagnostic, the caller still receives its safe stage and code.
      throw failure;
    }
    return { trigger, status: "failed", runId, steps: outcomes, errorCode };
  }
}
