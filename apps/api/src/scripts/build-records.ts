import { z } from "zod";
import { buildRecords } from "../modules/records/build-records.js";

export async function runRecordBuildCommand(args: string[]) {
  const parsed = z.tuple([z.enum(["event", "opportunity"]), z.uuid().optional()]).safeParse(args);
  if (!parsed.success) {
    console.error("INVALID_ARGUMENT");
    process.exitCode = 1;
    return;
  }

  try {
    const [kind, userId] = parsed.data;
    const { prisma } = await import("@clarion/database");
    try {
      const { scanned, created, skipped, flagged } = await buildRecords({ kind, userId });
      console.log(`scanned ${scanned}, created ${created}, skipped ${skipped}, flagged ${flagged}`);
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    const safeCodes = ["RECORD_OWNER_MISMATCH", "INVALID_RECORD_BATCH_SIZE"];
    console.error(error instanceof Error && safeCodes.includes(error.message) ? error.message : "RECORD_BUILD_FAILED");
    process.exitCode = 1;
  }
}

if (typeof require !== "undefined" && require.main === module) {
  void runRecordBuildCommand(process.argv.slice(2));
}
