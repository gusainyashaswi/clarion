import { currentExtractionVersion } from "../extraction/extractions.repository.js";

export type RecordKind = "event" | "opportunity";
const dayMs = 86_400_000;
const earliestFirst = [{ createdAt: "asc" as const }, { id: "asc" as const }];

function normalizeName(name: string): string {
  return name.toLowerCase().trim().replace(/^(?:(?:fwd|re):\s*)+/, "").replace(/\s+/g, " ").trim();
}

function timeWindow(at: Date) {
  return { gte: new Date(at.getTime() - dayMs), lte: new Date(at.getTime() + dayMs) };
}

function reviewFields(reference?: { id: string }) {
  return reference
    ? { reviewStatus: "possible_duplicate" as const, possibleDuplicateOfId: reference.id }
    : { reviewStatus: "ok" as const, possibleDuplicateOfId: null };
}

export async function storeRecord({
  kind, userId, messageId, extractionId,
}: { kind: RecordKind; userId: string; messageId: string; extractionId: string }): Promise<"created" | "flagged" | "skipped"> {
  const { prisma } = await import("@clarion/database");
  return prisma.$transaction(async (transaction) => {
    // Serialize duplicate detection for the owner so simultaneous builds cannot both miss each other.
    await transaction.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
    const owners = await transaction.$queryRaw<{ user_id: string }[]>`
      SELECT user_id FROM messages WHERE id = ${messageId}::uuid FOR SHARE
    `;
    const extraction = await transaction.messageExtraction.findUnique({
      where: { id: extractionId },
      select: {
        kind: true, status: true, extractorVersion: true, userId: true, messageId: true, name: true, organizer: true,
        startsAt: true, endsAt: true, timezoneName: true, location: true, registrationDeadline: true,
        registrationUrl: true, applicationDeadline: true, applicationDeadlineDate: true,
        eventRecord: { select: { id: true } }, opportunityRecord: { select: { id: true } },
      },
    });
    if (!extraction || owners[0]?.user_id !== userId || extraction.userId !== userId || extraction.messageId !== messageId) {
      throw new Error("RECORD_OWNER_MISMATCH");
    }
    if (extraction.kind !== kind || extraction.status !== "extracted" ||
        extraction.extractorVersion !== currentExtractionVersion() ||
        extraction.eventRecord || extraction.opportunityRecord || !extraction.name?.trim()) {
      return "skipped";
    }

    const {
      name, organizer, timezoneName, registrationUrl, startsAt, endsAt, location, registrationDeadline,
      applicationDeadline, applicationDeadlineDate,
    } = extraction;
    const normalizedName = normalizeName(name);
    const common = { userId, sourceExtractionId: extractionId, sourceMessageId: messageId, name, organizer, timezoneName, registrationUrl };
    const matchUrl = registrationUrl ? [{ registrationUrl }] : [];
    const hasSameUrl = (candidate: { registrationUrl: string | null }) => Boolean(registrationUrl && candidate.registrationUrl === registrationUrl);
    const hasSameName = (candidate: { name: string }) => Boolean(normalizedName && normalizeName(candidate.name) === normalizedName);

    if (kind === "event") {
      if (!startsAt) {
        return "skipped";
      }
      const candidates = await transaction.eventRecord.findMany({
        where: { userId, OR: [{ startsAt: timeWindow(startsAt) }, ...matchUrl] },
        orderBy: earliestFirst,
        select: { id: true, name: true, registrationUrl: true, startsAt: true },
      });
      const reference = candidates.find((candidate) =>
        hasSameUrl(candidate) || (hasSameName(candidate) && Math.abs(candidate.startsAt.getTime() - startsAt.getTime()) <= dayMs),
      );
      await transaction.eventRecord.create({
        data: { ...common, startsAt, endsAt, location, registrationDeadline, ...reviewFields(reference) },
        select: { id: true },
      });
      return reference ? "flagged" : "created";
    }

    if (applicationDeadline && applicationDeadlineDate) {
      return "skipped";
    }
    // A calendar date has no instant. Compare timed deadlines to timed deadlines and dates to dates.
    const deadline = applicationDeadline ?? applicationDeadlineDate;
    const matchTime = applicationDeadline ? [{ applicationDeadline: timeWindow(applicationDeadline) }]
      : applicationDeadlineDate ? [{ applicationDeadlineDate: timeWindow(applicationDeadlineDate) }] : [];
    const candidates = deadline || registrationUrl ? await transaction.opportunityRecord.findMany({
      where: { userId, OR: [...matchTime, ...matchUrl] },
      orderBy: earliestFirst,
      select: { id: true, name: true, registrationUrl: true, applicationDeadline: true, applicationDeadlineDate: true },
    }) : [];
    const reference = candidates.find((candidate) => {
      const candidateDeadline = applicationDeadline ? candidate.applicationDeadline : candidate.applicationDeadlineDate;
      return hasSameUrl(candidate) || Boolean(deadline && candidateDeadline && hasSameName(candidate) &&
        Math.abs(candidateDeadline.getTime() - deadline.getTime()) <= dayMs);
    });
    await transaction.opportunityRecord.create({
      data: { ...common, applicationDeadline, applicationDeadlineDate, ...reviewFields(reference) },
      select: { id: true },
    });
    return reference ? "flagged" : "created";
  });
}

export async function sourceOf(recordId: string, userId: string) {
  const { prisma } = await import("@clarion/database");
  const query = {
    where: { id: recordId, userId, sourceMessage: { userId } },
    select: { sourceMessage: { select: { subject: true, sender: true, sentAt: true } } },
  } as const;
  const event = await prisma.eventRecord.findFirst(query);
  return event?.sourceMessage ?? (await prisma.opportunityRecord.findFirst(query))?.sourceMessage ?? null;
}
