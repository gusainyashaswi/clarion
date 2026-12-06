import { EXTRACTOR_VERSION, type ExtractionKind, type ExtractionResult, type Extractor } from "@clarion/ai";

import type { convertExtractionTimes } from "./extraction-time.js";

export function currentExtractionVersion(): number {
  return EXTRACTOR_VERSION;
}

export function opportunityDeadlineView(row: { applicationDeadline: Date | null; applicationDeadlineDate: Date | null }) {
  if (row.applicationDeadline) {
    return { kind: "timestamp", value: row.applicationDeadline } as const;
  }
  if (row.applicationDeadlineDate) {
    return { kind: "date", value: row.applicationDeadlineDate.toISOString().slice(0, 10) } as const;
  }
  return null;
}

export type ExtractionOutcome =
  | Extract<ExtractionResult, { status: "skipped" }>
  | { status: "extracted"; fields: ReturnType<typeof convertExtractionTimes> & { applicationDeadlineDate: string | null } }
  | { status: "failed"; errorCode: string };

export async function storeMessageExtraction({
  messageId, userId, kind, outcome, extractedProvider, extractedModel,
}: {
  messageId: string;
  userId: string;
  kind: ExtractionKind;
  outcome: ExtractionOutcome;
  extractedProvider: Extractor["name"];
  extractedModel: string | null;
}): Promise<"extracted" | "skipped" | "failed"> {
  const { prisma } = await import("@clarion/database");
  return prisma.$transaction(async (transaction) => {
    const owners = await transaction.$queryRaw<{ user_id: string }[]>`
      SELECT user_id FROM messages WHERE id = ${messageId}::uuid FOR NO KEY UPDATE
    `;
    if (owners[0]?.user_id !== userId) {
      throw new Error("EXTRACTION_OWNER_MISMATCH");
    }
    const key = { messageId, kind, extractorVersion: currentExtractionVersion() };
    const where = { messageId_kind_extractorVersion: key };
    const current = await transaction.messageExtraction.findUnique({ where, select: { userId: true, status: true } });
    if (current && current.userId !== userId) {
      throw new Error("EXTRACTION_OWNER_MISMATCH");
    }
    if (current && current.status !== "failed") {
      return current.status;
    }

    const fields = outcome.status === "extracted" ? outcome.fields : undefined;
    const registrationUrl = fields?.registrationUrl
      ? await transaction.messageUrl.findFirst({
        where: { messageId, userId, url: fields.registrationUrl }, select: { url: true },
      })
      : null;
    const data = {
      status: outcome.status, extractedProvider, extractedModel,
      name: fields?.name ?? null,
      organizer: fields?.organizer ?? null,
      timezoneName: fields?.timezoneName ?? null,
      startsAt: fields?.startsAt ?? null,
      endsAt: fields?.endsAt ?? null,
      location: fields?.location ?? null,
      registrationDeadline: fields?.registrationDeadline ?? null,
      applicationDeadline: fields?.applicationDeadline ?? null,
      // Prisma carries PostgreSQL DATE values as Date objects. The column stores only the calendar day.
      applicationDeadlineDate: fields?.applicationDeadlineDate
        ? new Date(`${fields.applicationDeadlineDate}T00:00:00.000Z`) : null,
      registrationUrl: registrationUrl?.url ?? null,
      skipReason: outcome.status === "skipped" ? outcome.skipReason : null,
      errorCode: outcome.status === "failed" ? outcome.errorCode : null,
    };
    await transaction.messageExtraction.upsert({ where, create: { ...key, userId, ...data }, update: data });
    return outcome.status;
  });
}
