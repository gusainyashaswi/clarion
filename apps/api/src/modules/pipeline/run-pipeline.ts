import { stderr } from "node:process";
import { ClassifierError, createClassifier, createExtractor } from "@clarion/ai";
import { createLogger, loadEnv } from "@clarion/shared";
import { AppError } from "../../errors/app-error.js";
import { classifyMessages } from "../classification/classify-messages.js";
import { extractMessages } from "../extraction/extract-messages.js";
import { buildRecords } from "../records/build-records.js";
import { runSync } from "../sync/sync.service.js";

type Trigger = "scheduled" | "manual";
type StepName = "sync" | "classify" | "extractEvents" | "extractOpportunities" | "buildEvents" | "buildOpportunities";
const countKeys = [
  "accounts", "synced", "messagesFetched", "messagesStored", "scanned",
  "classified", "extracted", "created", "skipped", "flagged", "failed",
] as const;
type Counts = Partial<Record<typeof countKeys[number], number>>;
type StepOutcome = { status: "succeeded" | "partial" | "failed"; counts: Counts; errorCodes?: string[] };
type StepLog = Partial<Record<StepName, StepOutcome>>;
export type PipelineStep = { name: StepName; run: () => Promise<StepOutcome> };
export type PipelineResult =
  | { trigger: Trigger; status: "skipped"; reason: "LOCK_HELD" }
  | { trigger: Trigger; status: "succeeded" | "partial" | "failed"; runId: string; steps: StepLog; errorCode: string | null };

const lockKey = "pipeline";
const leaseDurationMs = 90 * 60_000;

function safeErrorCode(error: unknown, fallback: string): string {
  return (error instanceof AppError || error instanceof ClassifierError) && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
    ? error.code : fallback;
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
    where: { status: "active" }, select: { id: true, userId: true }, orderBy: { id: "asc" },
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
      errorCodes.add(safeErrorCode(error, "SYNC_FAILED"));
    }
  }
  return countedOutcome(counts, counts.accounts, [...errorCodes].sort());
}

function realSteps(trigger: Trigger, now: Date): PipelineStep[] {
  let extractor: ReturnType<typeof createExtractor> | undefined;
  async function extract(kind: "event" | "opportunity") {
    extractor ??= createExtractor(loadEnv());
    const counts = await extractMessages({ extractor, kind });
    return countedOutcome(counts, counts.scanned, ["EXTRACTION_ITEMS_FAILED"]);
  }
  return [
    { name: "sync", run: () => syncActiveAccounts(trigger, now) },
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

function safeStep({ status, counts, errorCodes }: StepOutcome): StepOutcome {
  const safeCounts: Counts = {};
  for (const key of countKeys) {
    const count = counts[key];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
      safeCounts[key] = count;
    }
  }
  return {
    status, counts: safeCounts,
    ...(errorCodes?.length ? { errorCodes: errorCodes.filter((code) => /^[A-Z][A-Z0-9_]{0,63}$/.test(code)) } : {}),
  };
}

export function pipelineCounts(steps: StepLog) {
  return Object.fromEntries(Object.entries(steps).map(([name, step]) => [name, step.counts]));
}

export async function runPipeline({
  trigger, now, steps = realSteps(trigger, now),
}: { trigger: Trigger; now: Date; steps?: readonly PipelineStep[] }): Promise<PipelineResult> {
  const { prisma } = await import("@clarion/database");
  const lockedUntil = new Date(now.getTime() + leaseDurationMs);
  const acquired = await prisma.$queryRaw<{ key: string }[]>`
    INSERT INTO pipeline_locks (key, locked_until) VALUES (${lockKey}, ${lockedUntil})
    ON CONFLICT (key) DO UPDATE SET locked_until = EXCLUDED.locked_until
    WHERE pipeline_locks.locked_until <= ${now}
    RETURNING key
  `;
  if (!acquired.length) {
    return { trigger, status: "skipped", reason: "LOCK_HELD" };
  }

  try {
    const run = await prisma.pipelineRun.create({
      data: { trigger, status: "running", startedAt: now }, select: { id: true },
    });
    const outcomes: StepLog = {};
    for (const step of steps) {
      try {
        outcomes[step.name] = safeStep(await step.run());
      } catch (error) {
        // Downstream stages can still process prior successful work.
        outcomes[step.name] = { status: "failed", counts: {}, errorCodes: [safeErrorCode(error, "PIPELINE_STEP_FAILED")] };
      }
    }
    const status = outcomes.sync?.status === "failed" && outcomes.classify?.status === "failed" ? "failed"
      : Object.values(outcomes).some((step) => step.status !== "succeeded") ? "partial" : "succeeded";
    const errorCode = status === "failed" ? "PIPELINE_SYNC_AND_CLASSIFICATION_FAILED"
      : status === "partial" ? "PIPELINE_STEP_FAILURE" : null;
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: { status, stepsJson: outcomes, finishedAt: new Date(), errorCode },
    });
    createLogger({ name: "pipeline" }, stderr).info({ runId: run.id, trigger, status, counts: pipelineCounts(outcomes) });
    return { trigger, status, runId: run.id, steps: outcomes, errorCode };
  } finally {
    // A process whose lease expired must never release its successor's lock.
    await prisma.pipelineLock.deleteMany({ where: { key: lockKey, lockedUntil } });
  }
}
