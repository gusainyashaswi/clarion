import { runPipeline, pipelineCounts } from "../modules/pipeline/run-pipeline.js";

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
        if (result.status === "failed") {
          console.error(result.errorCode);
          process.exitCode = 1;
        }
      }
    } finally {
      await prisma.$disconnect();
    }
  } catch {
    console.error("PIPELINE_UNEXPECTED");
    process.exitCode = 1;
  }
}

void main();
