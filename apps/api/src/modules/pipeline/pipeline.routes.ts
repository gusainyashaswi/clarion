import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireSession } from "../auth/require-session.js";
import { preparePipeline, type PipelineStep } from "./run-pipeline.js";

const stepNames = ["sync", "chatSync", "classify", "extractEvents", "extractOpportunities", "buildEvents", "buildOpportunities"] as const;
const countNames = [
  "accounts", "synced", "messagesFetched", "messagesStored", "scanned", "classified",
  "extracted", "created", "skipped", "flagged", "failed",
] as const;
const stepSchema = z.object({
  status: z.enum(["succeeded", "partial", "failed"]),
  counts: z.record(z.string(), z.unknown()),
});

export async function readLastPipelineRun(userId: string) {
  const { prisma } = await import("@clarion/database");
  // Clarion is single-user in practice. Global scheduled run summaries are visible to any signed-in user.
  const run = await prisma.pipelineRun.findFirst({
    where: { OR: [{ userId }, { userId: null }] },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { id: true, trigger: true, status: true, startedAt: true, finishedAt: true, stepsJson: true },
  });
  if (!run) return null;

  const { stepsJson, ...summary } = run;
  const raw = z.record(z.string(), z.unknown()).safeParse(stepsJson);
  const steps = Object.fromEntries(stepNames.flatMap((name) => {
    const step = stepSchema.safeParse(raw.data?.[name]);
    if (!step.success) return [];
    const counts = Object.fromEntries(countNames.flatMap((key) => {
      const value = step.data.counts[key];
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? [[key, value]] : [];
    }));
    return [[name, { status: step.data.status, counts }]];
  }));
  return { ...summary, steps };
}

const emptyBody = z.strictObject({}).optional();

export function createPipelineRouter(steps?: readonly PipelineStep[]): Router {
  const router = Router();
  router.get("/last-run", requireSession, async (_request, response) => {
    let run;
    try {
      run = await readLastPipelineRun(response.locals.user.id);
    } catch {
      throw new AppError("Pipeline summary unavailable", 500, "INTERNAL_ERROR", false);
    }
    response.json({ run });
  });

  router.post("/run", requireSession, async (request, response) => {
    if (request.body === undefined && (Number(request.headers["content-length"]) > 0 || request.headers["transfer-encoding"])) {
      throw new AppError("Pipeline run accepts no body", 400, "VALIDATION_ERROR", true);
    }
    emptyBody.parse(request.body);

    let prepared;
    try {
      prepared = await preparePipeline({ trigger: "manual", userId: response.locals.user.id, now: new Date(), steps });
    } catch {
      throw new AppError("Could not start pipeline", 500, "INTERNAL_ERROR", false);
    }
    if (prepared.status === "skipped") {
      throw new AppError("Pipeline already running", 409, "PIPELINE_BUSY", true);
    }
    if (prepared.status !== "started") {
      throw new AppError("Could not start pipeline", 500, "INTERNAL_ERROR", false);
    }

    const { runId, finish } = prepared;
    response.status(202).json({ run: { id: runId, trigger: "manual", status: "started" } });
    setImmediate(() => {
      void finish().catch(() => {
        // The run can only escape finalization if persistence also fails.
        request.app.locals.logger.error({ runId, trigger: "manual", status: "failed", counts: {} }, "Pipeline finalization failed");
      });
    });
  });

  return router;
}

export const pipelineRouter = createPipelineRouter();
