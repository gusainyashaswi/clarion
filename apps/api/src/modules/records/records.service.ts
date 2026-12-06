import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import {
  ownsRecord, readUpcomingEvents, readUpcomingOpportunities, sourceOf, updateRecordReview,
} from "./records.repository.js";

const listQuery = z.object({
  includeDuplicates: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  limit: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).prefault("50"),
});
const recordParams = z.object({ kind: z.enum(["event", "opportunity"]), id: z.uuid() });
const reviewBody = z.strictObject({ action: z.enum(["dismiss_duplicate", "mark_reviewed"]) });

function recordNotFound() {
  return new AppError("Record not found", 404, "RECORD_NOT_FOUND", true);
}

export function listUpcomingEvents(userId: string, query: unknown) {
  return readUpcomingEvents({ ...listQuery.parse(query), userId, now: new Date() });
}

export async function listUpcomingOpportunities(userId: string, query: unknown) {
  const rows = await readUpcomingOpportunities({ ...listQuery.parse(query), userId, now: new Date() });
  return rows.map(({ applicationDeadline, applicationDeadlineDate, ...record }) => applicationDeadline
    ? { ...record, deadlineKind: "timestamp" as const, applicationDeadline }
    : { ...record, deadlineKind: "date" as const, applicationDeadlineDate: applicationDeadlineDate?.toISOString().slice(0, 10) });
}

export async function getRecordSource(userId: string, params: unknown) {
  const { kind, id } = recordParams.parse(params);
  const source = await sourceOf(id, userId, kind);
  if (!source) {
    throw recordNotFound();
  }
  return source;
}

export async function applyReviewAction(userId: string, params: unknown, body: unknown) {
  const { kind, id } = recordParams.parse(params);
  const { action } = reviewBody.parse(body);
  const record = await updateRecordReview(userId, kind, id, action);
  if (record) {
    return record;
  }
  if (!await ownsRecord(userId, kind, id)) {
    throw recordNotFound();
  }
  throw new AppError("Review action is only applicable to flagged duplicates", 409, "REVIEW_NOT_APPLICABLE", true);
}
