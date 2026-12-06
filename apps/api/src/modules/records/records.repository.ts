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

export async function sourceOf(recordId: string, userId: string, kind?: RecordKind) {
  const { prisma } = await import("@clarion/database");
  const query = {
    where: { id: recordId, userId, sourceMessage: { userId } },
    select: { sourceMessage: { select: { subject: true, sender: true, sentAt: true } } },
  } as const;
  const event = kind === "opportunity" ? null : await prisma.eventRecord.findFirst(query);
  if (event || kind === "event") {
    return event?.sourceMessage ?? null;
  }
  return (await prisma.opportunityRecord.findFirst(query))?.sourceMessage ?? null;
}

type UpcomingQuery = { userId: string; now: Date; includeDuplicates: boolean; limit: number };
export type ReviewAction = "dismiss_duplicate" | "mark_reviewed";

const publicFields = {
  id: true, name: true, organizer: true, timezoneName: true, registrationUrl: true, reviewStatus: true,
} as const;
const eventFields = {
  ...publicFields, startsAt: true, endsAt: true, location: true, registrationDeadline: true,
} as const;
const opportunityFields = {
  ...publicFields, applicationDeadline: true, applicationDeadlineDate: true,
} as const;

export async function readUpcomingEvents({ userId, now, includeDuplicates, limit }: UpcomingQuery) {
  const { prisma } = await import("@clarion/database");
  return prisma.eventRecord.findMany({
    where: {
      userId,
      startsAt: { gte: now },
      ...(includeDuplicates ? {} : { reviewStatus: { not: "possible_duplicate" }, possibleDuplicateOfId: null }),
    },
    orderBy: [{ startsAt: "asc" }, { id: "asc" }],
    take: limit,
    select: { ...eventFields, sourceMessageId: true },
  });
}

type OpportunityListRow = {
  id: string;
  name: string;
  organizer: string | null;
  timezoneName: string | null;
  registrationUrl: string | null;
  reviewStatus: "ok" | "possible_duplicate" | "dismissed";
  sourceMessageId: string;
  applicationDeadline: Date | null;
  applicationDeadlineDate: Date | null;
};

export async function readUpcomingOpportunities({ userId, now, includeDuplicates, limit }: UpcomingQuery) {
  const { prisma } = await import("@clarion/database");
  return prisma.$queryRaw<OpportunityListRow[]>`
    WITH upcoming AS (
      SELECT id, name, organizer, timezone_name AS "timezoneName", registration_url AS "registrationUrl",
        review_status AS "reviewStatus", source_message_id AS "sourceMessageId",
        application_deadline AS "applicationDeadline", application_deadline_date AS "applicationDeadlineDate",
        COALESCE(application_deadline,
          ((application_deadline_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') - INTERVAL '1 millisecond'
        ) AS deadline
      FROM opportunity_records
      WHERE user_id = ${userId}::uuid
        AND (${includeDuplicates} OR (review_status <> 'possible_duplicate' AND possible_duplicate_of_id IS NULL))
    )
    SELECT id, name, organizer, "timezoneName", "registrationUrl", "reviewStatus", "sourceMessageId",
      "applicationDeadline", "applicationDeadlineDate"
    FROM upcoming
    WHERE deadline >= ${now}
    ORDER BY deadline, id
    LIMIT ${limit}
  `;
}

export async function updateRecordReview(userId: string, kind: RecordKind, id: string, action: ReviewAction) {
  const { prisma } = await import("@clarion/database");
  const where = { id, userId, reviewStatus: "possible_duplicate" as const };
  const data = action === "dismiss_duplicate"
    ? { reviewStatus: "dismissed" as const, possibleDuplicateOfId: null }
    : { reviewStatus: "ok" as const };
  return kind === "event"
    ? (await prisma.eventRecord.updateManyAndReturn({ where, data, select: eventFields }))[0]
    : (await prisma.opportunityRecord.updateManyAndReturn({ where, data, select: opportunityFields }))[0];
}

export async function ownsRecord(userId: string, kind: RecordKind, id: string) {
  const { prisma } = await import("@clarion/database");
  const query = { where: { id, userId }, select: { id: true } };
  return Boolean(await (kind === "event"
    ? prisma.eventRecord.findFirst(query)
    : prisma.opportunityRecord.findFirst(query)));
}
