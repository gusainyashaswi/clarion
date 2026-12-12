import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { convertExtractionTimes, defaultZone, kolkataMidnightUtc } from "../extraction/extraction-time.js";
import {
  applyRecordCorrections, changeRecordCorrection, ownsRecord, readRecordCorrections,
  readCalendarEvents, readEvents, readOpportunities, sourceOf, updateRecordInterest, updateRecordReview, type RecordListOptions,
} from "./records.repository.js";

const listQuery = z.object({
  includeNotInterested: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  includeDuplicates: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).prefault("50"),
});
const recordParams = z.object({ kind: z.enum(["event", "opportunity"]), id: z.uuid() });
const interestBody = z.strictObject({ interest: z.enum(["none", "following", "not_interested"]) });
const reviewBody = z.strictObject({ action: z.enum(["dismiss_duplicate", "mark_reviewed"]) });

function recordNotFound() {
  return new AppError("Record not found", 404, "RECORD_NOT_FOUND", true);
}

export function listEvents(userId: string, options: RecordListOptions) {
  // Internal retrieval keeps its existing visibility. Public list queries supply their own default.
  return readEvents({ includeNotInterested: true, ...options, userId, now: new Date() });
}

export function listUpcomingEvents(userId: string, query: unknown) {
  return listEvents(userId, { ...listQuery.parse(query), timeScope: "upcoming" });
}

export async function listOpportunities(userId: string, options: RecordListOptions) {
  const rows = await readOpportunities({ includeNotInterested: true, ...options, userId, now: new Date() });
  return rows.map(({ applicationDeadline, applicationDeadlineDate, effectiveDeadline: _effectiveDeadline, ...record }) => {
    if (applicationDeadline) {
      return { ...record, deadlineKind: "timestamp" as const, applicationDeadline };
    }
    if (applicationDeadlineDate) {
      return { ...record, deadlineKind: "date" as const, applicationDeadlineDate: applicationDeadlineDate.toISOString().slice(0, 10) };
    }
    return { ...record, deadlineKind: null };
  });
}

export function listUpcomingOpportunities(userId: string, query: unknown) {
  return listOpportunities(userId, { ...listQuery.parse(query), timeScope: "upcoming" });
}

const upcomingQuery = listQuery.extend({
  hours: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(168)).prefault("48"),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(100)).prefault("50"),
});

export async function listUpcomingRecords(userId: string, query: unknown) {
  const { hours, ...options } = upcomingQuery.parse(query);
  const now = new Date();
  const until = new Date(now.getTime() + hours * 3_600_000);
  const request = { ...options, userId, now, until, timeScope: "upcoming" as const };
  const [events, opportunities] = await Promise.all([readEvents(request), readOpportunities(request)]);
  const eventItems = events.map(({ id, name, startsAt, reviewStatus, registrationUrl, interest }) => ({
    at: startsAt, kind: "event", id, name, time: startsAt, deadlineKind: "timestamp", reviewStatus, registrationUrl, interest,
  }));
  const opportunityItems = opportunities.flatMap(({
    id, name, applicationDeadline, applicationDeadlineDate, effectiveDeadline, reviewStatus, registrationUrl, interest,
  }) => {
    if (!effectiveDeadline) return [];
    return [{
      at: effectiveDeadline, kind: "opportunity", id, name,
      time: applicationDeadline ?? applicationDeadlineDate?.toISOString().slice(0, 10),
      deadlineKind: applicationDeadline ? "timestamp" : "date", reviewStatus, registrationUrl, interest,
    }];
  });
  return [...eventItems, ...opportunityItems]
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id))
    .slice(0, options.limit)
    .map(({ at: _at, ...item }) => item);
}

const calendarQuery = z.strictObject({
  month: z.string().length(7).regex(/^(?:20\d{2}|2100)-(?:0[1-9]|1[0-2])$/),
});
const calendarDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: defaultZone, year: "numeric", month: "2-digit", day: "2-digit",
});

export async function listEventCalendar(userId: string, query: unknown) {
  const { month } = calendarQuery.parse(query);
  const [year, monthNumber] = month.split("-").map(Number);
  const next = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const rows = await readCalendarEvents(userId, kolkataMidnightUtc(`${month}-01`), kolkataMidnightUtc(next));
  const days: { date: string; events: Pick<(typeof rows)[number],
    "id" | "name" | "startsAt" | "endsAt" | "timezoneName" | "location" | "reviewStatus">[] }[] = [];
  for (const { id, name, startsAt, endsAt, timezoneName, location, reviewStatus } of rows) {
    const parts = Object.fromEntries(calendarDate.formatToParts(startsAt).map(({ type, value }) => [type, value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const event = { id, name, startsAt, endsAt, timezoneName, location, reviewStatus };
    const latest = days.at(-1);
    if (latest?.date === date) latest.events.push(event);
    else days.push({ date, events: [event] });
  }
  return { month, days };
}

export async function getRecordSource(userId: string, params: unknown) {
  const { kind, id } = recordParams.parse(params);
  const source = await sourceOf(id, userId, kind);
  if (!source) {
    throw recordNotFound();
  }
  return source;
}

export async function setRecordInterest(userId: string, params: unknown, body: unknown) {
  const { kind, id } = recordParams.parse(params);
  const { interest } = interestBody.parse(body);
  const record = await updateRecordInterest(userId, kind, id, interest);
  if (!record) throw recordNotFound();
  return record;
}

export async function applyReviewAction(userId: string, params: unknown, body: unknown) {
  const { kind, id } = recordParams.parse(params);
  const { action } = reviewBody.parse(body);
  const record = await updateRecordReview(userId, kind, id, action);
  if (record) {
    return applyRecordCorrections({ userId, kind, id }, record);
  }
  if (!await ownsRecord(userId, kind, id)) {
    throw recordNotFound();
  }
  throw new AppError("Review action is only applicable to flagged duplicates", 409, "REVIEW_NOT_APPLICABLE", true);
}

const correctionSchemas = {
  name: z.string().trim().min(1).max(300),
  organizer: z.string().trim().max(300).nullable(),
  location: z.string().trim().nullable(),
  registrationUrl: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && !/^https?:\/\/[^/?#]*@/i.test(value.trim());
  }, "URL must not contain credentials").transform((value) => new URL(value).href).nullable(),
  applicationDeadlineDate: z.iso.date().nullable(),
};

const localTimestamp = z.iso.datetime({ local: true, precision: -1 }).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const timestamp = z.union([
  z.iso.datetime({ offset: true }), z.iso.datetime({ offset: true, precision: -1 }), localTimestamp,
]).transform((value, context) => {
  if (!localTimestamp.safeParse(value).success) {
    return new Date(value).toISOString();
  }
  try {
    // Local corrections use the extraction converter and its default display zone.
    return convertExtractionTimes({
      name: "", organizer: null, registrationUrl: null, timezoneName: null,
      applicationDeadlineLocal: value, applicationDeadlineDate: null,
    }).applicationDeadline!.toISOString();
  } catch {
    context.addIssue({ code: "custom", message: "Invalid local timestamp" });
    return z.NEVER;
  }
});

const eventCorrectionFields = {
  name: correctionSchemas.name,
  organizer: correctionSchemas.organizer,
  startsAt: timestamp,
  endsAt: timestamp.nullable(),
  location: correctionSchemas.location,
  registrationDeadline: timestamp.nullable(),
  registrationUrl: correctionSchemas.registrationUrl,
};
const opportunityCorrectionFields = {
  name: correctionSchemas.name,
  organizer: correctionSchemas.organizer,
  applicationDeadline: timestamp.nullable(),
  applicationDeadlineDate: correctionSchemas.applicationDeadlineDate,
  registrationUrl: correctionSchemas.registrationUrl,
};
const correctionBody = z.strictObject({ field: z.string(), value: z.string().nullable() });

function parseCorrectionField(kind: "event" | "opportunity", field: unknown) {
  return kind === "event"
    ? z.keyof(z.object(eventCorrectionFields)).parse(field)
    : z.keyof(z.object(opportunityCorrectionFields)).parse(field);
}

export async function getRecordCorrections(userId: string, params: unknown) {
  const scope = { userId, ...recordParams.parse(params) };
  const corrections = await readRecordCorrections(scope);
  if (!corrections) {
    throw recordNotFound();
  }
  return corrections;
}

export async function saveRecordCorrection(userId: string, params: unknown, body: unknown) {
  const scope = { userId, ...recordParams.parse(params) };
  const input = correctionBody.parse(body);
  const field = parseCorrectionField(scope.kind, input.field);
  const schemas = { ...eventCorrectionFields, ...opportunityCorrectionFields };
  const value = schemas[field].parse(input.value);
  const competingField = field === "applicationDeadline" ? "applicationDeadlineDate"
    : field === "applicationDeadlineDate" ? "applicationDeadline" : undefined;
  const result = await changeRecordCorrection(scope, {
    action: "save", field, value, competingField: value === null ? undefined : competingField,
  });
  if (result.status !== "updated") {
    throw recordNotFound();
  }
  return result.record;
}

export async function revertRecordCorrection(userId: string, params: unknown) {
  const scope = { userId, ...recordParams.parse(params) };
  const field = parseCorrectionField(scope.kind, z.object({ field: z.string() }).parse(params).field);
  const result = await changeRecordCorrection(scope, { action: "revert", field });
  if (result.status === "not_found") {
    throw recordNotFound();
  }
  if (result.status === "no_correction") {
    throw new AppError("No active correction for this field", 409, "CORRECTION_NOT_FOUND", true);
  }
  return result.record;
}
