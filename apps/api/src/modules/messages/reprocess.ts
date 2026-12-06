import { createLogger } from "@clarion/shared";
import { insertMessageUrls } from "./messages.repository.js";
import { extractUrls, PROCESSING_VERSION } from "./url-extract.js";

interface ProcessingCounts {
  scanned: number;
  processed: number;
  failed: number;
}

interface StoredMessage {
  id: string;
  userId: string;
  content: string;
}

export async function reprocessMessages(
  { batchSize = 100, userId }: { batchSize?: number; userId?: string } = {},
): Promise<ProcessingCounts> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("Invalid reprocessing batch size");
  }

  const { prisma } = await import("@clarion/database");
  const totals: ProcessingCounts = { scanned: 0, processed: 0, failed: 0 };
  let cursor: string | null = null;

  for (;;) {
    const batch: (ProcessingCounts & { cursor: string }) | null = await prisma.$transaction(async (transaction) => {
      const messages = await transaction.$queryRaw<StoredMessage[]>`
        SELECT id, user_id AS "userId", content
        FROM messages
        WHERE processing_version < ${PROCESSING_VERSION}
          AND (${userId ?? null}::uuid IS NULL OR user_id = ${userId ?? null}::uuid)
          AND (${cursor}::uuid IS NULL OR id > ${cursor}::uuid)
        ORDER BY id
        LIMIT ${batchSize}
        FOR UPDATE
      `;
      const last = messages.at(-1);
      if (!last) {
        return null;
      }

      const processedAt = new Date();
      let failed = 0;
      for (const message of messages) {
        // PostgreSQL requires a rollback to a savepoint before continuing after a statement fails.
        await transaction.$executeRaw`SAVEPOINT reprocess_message`;
        try {
          const urls = extractUrls(message.content);
          await insertMessageUrls(urls.map((url) => ({
            ...url, messageId: message.id, userId: message.userId,
          })), transaction);
          await transaction.message.update({
            where: { id: message.id, userId: message.userId },
            data: { processingStatus: "processed", processedAt, processingVersion: PROCESSING_VERSION },
            select: { id: true },
          });
        } catch {
          await transaction.$executeRaw`ROLLBACK TO SAVEPOINT reprocess_message`;
          await transaction.message.update({
            where: { id: message.id, userId: message.userId },
            data: { processingStatus: "failed" },
            select: { id: true },
          });
          failed += 1;
        }
        await transaction.$executeRaw`RELEASE SAVEPOINT reprocess_message`;
      }

      return { cursor: last.id, scanned: messages.length, processed: messages.length - failed, failed };
    }, { timeout: 30_000 });
    if (!batch) {
      break;
    }

    cursor = batch.cursor;
    totals.scanned += batch.scanned;
    totals.processed += batch.processed;
    totals.failed += batch.failed;
    if (batch.failed) {
      createLogger({ name: "api" }).warn({ failed: batch.failed, errorCode: "MESSAGE_REPROCESS_FAILED" });
    }
  }

  return totals;
}
