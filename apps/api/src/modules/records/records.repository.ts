import { currentExtractionVersion } from "../extraction/extractions.repository.js";

export type RecordKind = "event" | "opportunity";
type RecordInterest = "none" | "following" | "not_interested";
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

export type RecordListOptions = {
  timeScope: "upcoming" | "past" | "any";
  limit: number;
  includeDuplicates?: boolean;
  includeNotInterested?: boolean;
  includeReviewedDuplicates?: boolean;
  until?: Date | null;
};
type RecordQuery = RecordListOptions & { userId: string; now: Date };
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

type PublicRecord = {
  id: string;
  name: string;
  organizer: string | null;
  timezoneName: string | null;
  registrationUrl: string | null;
  reviewStatus: "ok" | "possible_duplicate" | "dismissed";
};

type EventView = PublicRecord & {
  startsAt: Date;
  endsAt: Date | null;
  registrationDeadline: Date | null;
  location: string | null;
};

type OpportunityView = PublicRecord & {
  applicationDeadline: Date | null;
  applicationDeadlineDate: Date | null;
};

type CorrectionValues = Record<string, string | null>;
type WithCorrections<T> = T & { corrections: CorrectionValues | null };
type ListedRecord<T> = WithCorrections<T & { sourceMessageId: string; interest: RecordInterest }>;

export function mergeActiveCorrections<T extends EventView | OpportunityView>(
  record: T, corrections: CorrectionValues | null,
): T {
  const fields: Record<string, string | Date | null> = {};
  for (const [field, value] of Object.entries(corrections ?? {})) {
    if (!Object.hasOwn(extractedFields, field) || !Object.hasOwn(record, field)) {
      continue;
    }
    fields[field] = value === null || !["startsAt", "endsAt", "registrationDeadline", "applicationDeadline", "applicationDeadlineDate"].includes(field)
      ? value
      : new Date(value);
  }
  // A non-null correction selects the deadline kind, suppressing the other extracted deadline.
  if (fields.applicationDeadline) {
    fields.applicationDeadlineDate = null;
  } else if (fields.applicationDeadlineDate) {
    fields.applicationDeadline = null;
  }
  return { ...record, ...fields };
}

export async function readEvents({
  userId, now, timeScope, limit, includeDuplicates = false, includeReviewedDuplicates = false,
  includeNotInterested = false, until = null, calendarEnd = null,
}: Omit<RecordQuery, "limit"> & { limit: number | null; calendarEnd?: Date | null }) {
  const { prisma } = await import("@clarion/database");
  const rows = await prisma.$queryRaw<ListedRecord<EventView>[]>`
    SELECT r.id, r.name, r.organizer, r.timezone_name AS "timezoneName", r.registration_url AS "registrationUrl",
      r.review_status AS "reviewStatus", r.interest, r.source_message_id AS "sourceMessageId", r.starts_at AS "startsAt",
      r.ends_at AS "endsAt", r.location, r.registration_deadline AS "registrationDeadline", c.values AS corrections
    FROM event_records r
    LEFT JOIN LATERAL (
      SELECT jsonb_object_agg(field, corrected_value) AS values
      FROM record_corrections
      WHERE user_id = r.user_id AND event_record_id = r.id AND kind = 'event' AND is_active
    ) c ON true
    WHERE r.user_id = ${userId}::uuid
      AND (${includeNotInterested} OR r.interest <> 'not_interested')
      AND (${includeDuplicates} OR (r.review_status <> 'possible_duplicate'
        AND (${includeReviewedDuplicates} OR r.possible_duplicate_of_id IS NULL)))
      AND (${timeScope}::text = 'any'
        OR (${timeScope}::text = 'upcoming' AND COALESCE((c.values->>'startsAt')::timestamptz, r.starts_at) >= ${now})
        OR (${timeScope}::text = 'past' AND COALESCE((c.values->>'startsAt')::timestamptz, r.starts_at) < ${now}))
      AND (${until}::timestamptz IS NULL OR COALESCE((c.values->>'startsAt')::timestamptz, r.starts_at) <= ${until})
      AND (${calendarEnd}::timestamptz IS NULL OR (
        r.interest = 'following'
        AND COALESCE((c.values->>'startsAt')::timestamptz, r.starts_at) < ${calendarEnd}
      ))
    ORDER BY COALESCE((c.values->>'startsAt')::timestamptz, r.starts_at), r.id
    LIMIT ${limit}
  `;
  return rows.map(({ corrections, ...record }) => mergeActiveCorrections(record, corrections));
}

export function readCalendarEvents(userId: string, start: Date, end: Date) {
  return readEvents({ userId, now: start, timeScope: "upcoming", limit: null, calendarEnd: end });
}

export async function readOpportunities({
  userId, now, timeScope, limit, includeDuplicates = false, includeReviewedDuplicates = false,
  includeNotInterested = false, until = null,
}: RecordQuery) {
  const { prisma } = await import("@clarion/database");
  const rows = await prisma.$queryRaw<(ListedRecord<OpportunityView> & { effectiveDeadline: Date | null })[]>`
    WITH candidates AS (
      SELECT r.id, r.name, r.organizer, r.timezone_name AS "timezoneName", r.registration_url AS "registrationUrl",
        r.review_status AS "reviewStatus", r.interest, r.source_message_id AS "sourceMessageId",
        r.application_deadline AS "applicationDeadline", r.application_deadline_date AS "applicationDeadlineDate",
        c.values AS corrections,
        CASE WHEN c.values->>'applicationDeadlineDate' IS NOT NULL THEN NULL
          WHEN c.values ? 'applicationDeadline' THEN (c.values->>'applicationDeadline')::timestamptz
          ELSE r.application_deadline END AS effective_timestamp,
        CASE WHEN c.values->>'applicationDeadline' IS NOT NULL THEN NULL
          WHEN c.values ? 'applicationDeadlineDate' THEN (c.values->>'applicationDeadlineDate')::date
          ELSE r.application_deadline_date END AS effective_date
      FROM opportunity_records r
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(field, corrected_value) AS values
        FROM record_corrections
        WHERE user_id = r.user_id AND opportunity_record_id = r.id AND kind = 'opportunity' AND is_active
      ) c ON true
      WHERE r.user_id = ${userId}::uuid
        AND (${includeNotInterested} OR r.interest <> 'not_interested')
        AND (${includeDuplicates} OR (r.review_status <> 'possible_duplicate'
        AND (${includeReviewedDuplicates} OR r.possible_duplicate_of_id IS NULL)))
    ),
    dated AS (
      SELECT *, COALESCE(effective_timestamp,
        ((effective_date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') - INTERVAL '1 millisecond'
      ) AS deadline
      FROM candidates
    )
    SELECT id, name, organizer, "timezoneName", "registrationUrl", "reviewStatus", interest, "sourceMessageId",
      "applicationDeadline", "applicationDeadlineDate", corrections, deadline AS "effectiveDeadline"
    FROM dated
    WHERE (${timeScope}::text = 'any'
      OR (${timeScope}::text = 'upcoming' AND deadline >= ${now})
      OR (${timeScope}::text = 'past' AND deadline < ${now}))
      AND (${until}::timestamptz IS NULL OR deadline <= ${until})
    ORDER BY deadline ASC NULLS LAST, id
    LIMIT ${limit}
  `;
  return rows.map(({ corrections, ...record }) => mergeActiveCorrections(record, corrections));
}

export async function updateRecordInterest(userId: string, kind: RecordKind, id: string, interest: RecordInterest) {
  const { prisma } = await import("@clarion/database");
  // Preserve updatedAt as well as the record data. Prisma's update would set it automatically.
  const rows = kind === "event"
    ? await prisma.$queryRaw<{ id: string; interest: RecordInterest }[]>`
        UPDATE event_records SET interest = ${interest}::"RecordInterest"
        WHERE id = ${id}::uuid AND user_id = ${userId}::uuid
        RETURNING id, interest
      `
    : await prisma.$queryRaw<{ id: string; interest: RecordInterest }[]>`
        UPDATE opportunity_records SET interest = ${interest}::"RecordInterest"
        WHERE id = ${id}::uuid AND user_id = ${userId}::uuid
        RETURNING id, interest
      `;
  const [record] = rows;
  return record ? { ...record, kind } : undefined;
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

const correctionFields = { field: true, correctedValue: true, originalValue: true, isActive: true } as const;
const extractedFields = {
  name: true, organizer: true, startsAt: true, endsAt: true, location: true, registrationDeadline: true,
  registrationUrl: true, applicationDeadline: true, applicationDeadlineDate: true,
} as const;

export type CorrectionField = keyof typeof extractedFields;
type RecordScope = { userId: string; kind: RecordKind; id: string };
type CorrectionChange = { field: CorrectionField } & (
  { action: "save"; value: string | null; competingField?: CorrectionField } | { action: "revert" }
);

function correctionScope({ userId, kind, id }: RecordScope) {
  return kind === "event"
    ? { userId, kind, eventRecordId: id, opportunityRecordId: null }
    : { userId, kind, eventRecordId: null, opportunityRecordId: id };
}

export async function readRecordCorrections(scope: RecordScope) {
  const { prisma } = await import("@clarion/database");
  const query = {
    where: { id: scope.id, userId: scope.userId },
    select: {
      corrections: {
        where: correctionScope(scope),
        select: correctionFields,
        orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
      },
    },
  };
  const record = await (scope.kind === "event"
    ? prisma.eventRecord.findFirst(query)
    : prisma.opportunityRecord.findFirst(query));
  return record?.corrections ?? null;
}

function correctedValues(rows: { field: string; correctedValue: string | null }[]) {
  return Object.fromEntries(rows.map(({ field, correctedValue }) => [field, correctedValue]));
}

export async function changeRecordCorrection(scope: RecordScope, change: CorrectionChange) {
  const { prisma } = await import("@clarion/database");
  const { userId, kind, id } = scope;
  const identity = correctionScope(scope);
  return prisma.$transaction(async (transaction) => {
    // Serialize writes for this record, including when no correction exists yet.
    const locked = await (kind === "event"
      ? transaction.$queryRaw<{ id: string }[]>`SELECT id FROM event_records WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`
      : transaction.$queryRaw<{ id: string }[]>`SELECT id FROM opportunity_records WHERE id = ${id}::uuid AND user_id = ${userId}::uuid FOR UPDATE`);
    if (!locked.length) {
      return { status: "not_found" } as const;
    }

    const sourceExtraction = { select: extractedFields } as const;
    const where = { id, userId };
    const { sourceExtraction: extracted, ...record } = kind === "event"
      ? await transaction.eventRecord.findFirstOrThrow({ where, select: { ...eventFields, sourceExtraction } })
      : await transaction.opportunityRecord.findFirstOrThrow({ where, select: { ...opportunityFields, sourceExtraction } });

    const fieldScope = { ...identity, field: change.field };
    const active = await transaction.recordCorrection.updateMany({
      where: { ...fieldScope, isActive: true },
      data: { isActive: false },
    });
    if (change.action === "revert") {
      if (!active.count) {
        return { status: "no_correction" } as const;
      }
    } else {
      const previous = await transaction.recordCorrection.findFirst({
        where: fieldScope,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { originalValue: true },
      });
      const value = extracted[change.field];
      const snapshot = value instanceof Date
        ? change.field === "applicationDeadlineDate" ? value.toISOString().slice(0, 10) : value.toISOString()
        : value;
      if (change.competingField) {
        await transaction.recordCorrection.updateMany({
          where: { ...identity, field: change.competingField, isActive: true },
          data: { isActive: false },
        });
      }
      await transaction.recordCorrection.create({
        data: { ...fieldScope, correctedValue: change.value, originalValue: previous ? previous.originalValue : snapshot },
        select: { id: true },
      });
    }

    const rows = await transaction.recordCorrection.findMany({
      where: { ...identity, isActive: true },
      select: { field: true, correctedValue: true },
    });
    return { status: "updated", record: mergeActiveCorrections(record, correctedValues(rows)) } as const;
  });
}

export async function applyRecordCorrections<T extends EventView | OpportunityView>(scope: RecordScope, record: T) {
  const { prisma } = await import("@clarion/database");
  const rows = await prisma.recordCorrection.findMany({
    where: { ...correctionScope(scope), isActive: true },
    select: { field: true, correctedValue: true },
  });
  return mergeActiveCorrections(record, correctedValues(rows));
}
