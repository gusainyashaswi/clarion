import { Router } from "express";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireSession } from "../auth/require-session.js";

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

export const pipelineRouter: Router = Router();
pipelineRouter.get("/last-run", requireSession, async (_request, response) => {
  let run;
  try {
    run = await readLastPipelineRun(response.locals.user.id);
  } catch {
    throw new AppError("Pipeline summary unavailable", 500, "INTERNAL_ERROR", false);
  }
  response.json({ run });
});
