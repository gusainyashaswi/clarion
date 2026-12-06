import { stderr } from "node:process";
import { CLASSIFIER_VERSION, ClassifierError, parseExtraction, type ExtractionKind, type Extractor } from "@clarion/ai";
import { createLogger } from "@clarion/shared";
import { convertExtractionTimes, extractionReferenceTime } from "./extraction-time.js";
import { currentExtractionVersion, storeMessageExtraction, type ExtractionOutcome } from "./extractions.repository.js";

export async function extractMessages({ extractor, kind, batchSize = 10, userId }: {
  extractor: Extractor; kind: ExtractionKind; batchSize?: number; userId?: string;
}): Promise<{ scanned: number; extracted: number; skipped: number; failed: number }> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError("INVALID_EXTRACTION_BATCH_SIZE");
  }
  const { prisma } = await import("@clarion/database");
  const totals = { scanned: 0, extracted: 0, skipped: 0, failed: 0 };
  const failures = new Map<string, number>();
  let cursor: string | undefined;

  for (;;) {
    const messages: {
      id: string; userId: string; subject: string | null; sender: string; content: string;
      sentAt: Date; urls: { url: string }[];
    }[] = await prisma.message.findMany({
      where: {
        userId,
        id: cursor ? { gt: cursor } : undefined,
        classifications: { some: { classifierVersion: CLASSIFIER_VERSION, status: "classified", category: kind } },
        extractions: { none: { kind, extractorVersion: currentExtractionVersion(), status: { in: ["extracted", "skipped"] } } },
      },
      orderBy: { id: "asc" },
      take: batchSize,
      select: {
        id: true, userId: true, subject: true, sender: true, content: true, sentAt: true,
        urls: { orderBy: { position: "asc" }, select: { url: true } },
      },
    });
    if (!messages.length) {
      break;
    }

    for (const { id, userId: owner, subject, sender, content, sentAt, urls } of messages) {
      const knownUrls = urls.map(({ url }) => url);
      let outcome: ExtractionOutcome;
      try {
        const result = await extractor.extract({
          kind, subject, sender, content, knownUrls, referenceTimeIso: extractionReferenceTime(sentAt),
        });
        const sanitized = result.status === "extracted" && typeof result.fields?.registrationUrl === "string" &&
          !knownUrls.includes(result.fields.registrationUrl)
          ? { ...result, fields: { ...result.fields, registrationUrl: null } }
          : result;
        const validated = parseExtraction(sanitized, kind, knownUrls);
        outcome = validated.status === "extracted"
          ? {
            status: "extracted",
            fields: {
              ...convertExtractionTimes(validated.fields),
              applicationDeadlineDate: "applicationDeadlineDate" in validated.fields ? validated.fields.applicationDeadlineDate : null,
            },
          }
          : validated;
      } catch (error) {
        outcome = { status: "failed", errorCode: error instanceof ClassifierError ? error.code : "EXTRACTION_UNEXPECTED" };
      }

      const status = await storeMessageExtraction({
        messageId: id, userId: owner, kind, outcome, extractedProvider: extractor.name, extractedModel: extractor.model ?? null,
      });
      totals.scanned += 1;
      totals[status] += 1;
      if (status === "failed" && outcome.status === "failed") {
        failures.set(outcome.errorCode, (failures.get(outcome.errorCode) ?? 0) + 1);
      }
      cursor = id;
    }
  }

  if (failures.size) {
    const logger = createLogger({ name: "api" }, stderr);
    for (const [errorCode, count] of failures) {
      logger.warn({ errorCode, count });
    }
  }
  return totals;
}
