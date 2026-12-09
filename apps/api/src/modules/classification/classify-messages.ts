import { stderr } from "node:process";
import { CLASSIFIER_VERSION, ClassifierError, parseClassification, type Classifier } from "@clarion/ai";
import { createLogger } from "@clarion/shared";
import { storeMessageClassification, type ClassificationOutcome } from "./classifications.repository.js";

export async function classifyMessages({
  classifier, batchSize = 10, userId,
}: {
  classifier: Classifier;
  batchSize?: number;
  userId?: string;
  // Accepted for callers that inject delays. Pacing belongs entirely to the classifier adapter.
  delayMs?: (milliseconds: number) => Promise<void>;
}): Promise<{ scanned: number; classified: number; failed: number }> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("INVALID_CLASSIFICATION_BATCH_SIZE");
  }

  const { prisma } = await import("@clarion/database");
  const totals = { scanned: 0, classified: 0, failed: 0 };
  const failureCounts = new Map<string, number>();
  let cursor: string | undefined;

  for (;;) {
    const messages: {
      id: string; userId: string; subject: string | null; sender: string; content: string;
    }[] = await prisma.message.findMany({
      where: {
        userId,
        source: { provider: { not: "google_chat" } },
        id: cursor ? { gt: cursor } : undefined,
        classifications: { none: { classifierVersion: CLASSIFIER_VERSION, status: "classified" } },
      },
      orderBy: { id: "asc" },
      take: batchSize,
      select: { id: true, userId: true, subject: true, sender: true, content: true },
    });
    if (!messages.length) {
      break;
    }
    for (const { id, userId: owner, subject, sender, content } of messages) {
      let outcome: ClassificationOutcome;
      try {
        const result = parseClassification(await classifier.classify({ subject, sender, content }));
        outcome = { status: "classified", ...result };
      } catch (error) {
        outcome = {
          status: "failed", errorCode: error instanceof ClassifierError ? error.code : "CLASSIFICATION_UNEXPECTED",
        };
      }
      const stored = await storeMessageClassification({
        messageId: id, userId: owner, outcome, classifiedAt: new Date(),
        classifierProvider: classifier.name, classifierModel: classifier.model ?? null,
      });
      totals.scanned += 1;
      if (!stored || outcome.status === "classified") {
        totals.classified += 1;
      } else {
        totals.failed += 1;
        failureCounts.set(outcome.errorCode, (failureCounts.get(outcome.errorCode) ?? 0) + 1);
      }
      cursor = id;
    }
  }

  if (failureCounts.size) {
    const logger = createLogger({ name: "api" }, stderr);
    for (const [errorCode, count] of failureCounts) {
      logger.warn({ errorCode, count });
    }
  }
  return totals;
}
