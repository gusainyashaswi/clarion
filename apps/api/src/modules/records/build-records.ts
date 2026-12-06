import { currentExtractionVersion } from "../extraction/extractions.repository.js";
import { storeRecord, type RecordKind } from "./records.repository.js";

export async function buildRecords({ kind, userId, batchSize = 50 }: {
  kind: RecordKind; userId?: string; batchSize?: number;
}): Promise<{ scanned: number; created: number; skipped: number; flagged: number }> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("INVALID_RECORD_BATCH_SIZE");
  }

  const { prisma } = await import("@clarion/database");
  const totals = { scanned: 0, created: 0, skipped: 0, flagged: 0 };
  let cursor: string | undefined;
  for (;;) {
    const extractions: { id: string; userId: string; messageId: string }[] = await prisma.messageExtraction.findMany({
      where: {
        kind, userId, status: "extracted", extractorVersion: currentExtractionVersion(),
        id: cursor ? { gt: cursor } : undefined,
        ...(kind === "event" ? { eventRecord: null } : { opportunityRecord: null }),
      },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, userId: true, messageId: true },
    });
    if (!extractions.length) {
      return totals;
    }
    for (const { id, userId: owner, messageId } of extractions) {
      const result = await storeRecord({ kind, userId: owner, messageId, extractionId: id });
      totals.scanned += 1;
      if (result === "skipped") {
        totals.skipped += 1;
      } else {
        totals.created += 1;
        if (result === "flagged") {
          totals.flagged += 1;
        }
      }
      cursor = id;
    }
  }
}
