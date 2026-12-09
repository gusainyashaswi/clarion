import { runPipeline, pipelineCounts, PipelineInfrastructureError, type PipelineResult } from "../modules/pipeline/run-pipeline.js";

export function printPipelineFailure(result: Extract<PipelineResult, { steps: unknown }>) {
  const failure = Object.entries(result.steps).find(([, step]) => step.status !== "succeeded");
  if (failure) {
    const [step, { errorCode: stepErrorCode }] = failure;
    console.error(JSON.stringify({ errorCode: result.errorCode, step, stepErrorCode }));
  }
}

async function main() {
  try {
    const { prisma } = await import("@clarion/database");
    try {
      const result = await runPipeline({ trigger: "scheduled", now: new Date() });
      if (result.status === "skipped") {
        console.log(JSON.stringify({ trigger: result.trigger, status: result.status, reason: result.reason, counts: {} }));
      } else {
        console.log(JSON.stringify({
          trigger: result.trigger, status: result.status, counts: pipelineCounts(result.steps),
        }));
        if (result.status !== "succeeded") printPipelineFailure(result);
        if (result.status === "failed") process.exitCode = 1;
      }
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    const code = "PIPELINE_UNEXPECTED";
    const step = error instanceof PipelineInfrastructureError ? error.stage : "database";
    console.error(JSON.stringify({ errorCode: code, step, stepErrorCode: code }));
    process.exitCode = 1;
  }
}

if (typeof require !== "undefined" && require.main === module) {
  void main();
}
