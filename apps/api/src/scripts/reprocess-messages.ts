import { z } from "zod";
import { reprocessMessages } from "../modules/messages/reprocess.js";

async function main() {
  const args = process.argv.slice(2);
  const userId = z.uuid().optional().safeParse(args[0]);
  if (args.length > 1 || !userId.success) {
    console.error("INVALID_ARGUMENT");
    process.exitCode = 1;
    return;
  }

  try {
    const { prisma } = await import("@clarion/database");
    try {
      const { scanned, processed, failed } = await reprocessMessages({ userId: userId.data });
      console.log(`scanned ${scanned}, processed ${processed}, failed ${failed}`);
    } finally {
      await prisma.$disconnect();
    }
  } catch {
    console.error("REPROCESS_FAILED");
    process.exitCode = 1;
  }
}

void main();
