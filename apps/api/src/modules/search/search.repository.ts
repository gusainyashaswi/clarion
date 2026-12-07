import { AppError } from "../../errors/app-error.js";

type ProcessingStatus = "pending" | "processed" | "failed";

export type SearchMessageRow = {
  messageId: string;
  subject: string | null;
  sentAt: Date;
  processingStatus: ProcessingStatus;
  rank: number;
};

type MessageSearch = {
  userId: string;
  query: string;
  limit: number;
  offset?: number;
  filters?: {
    processingStatus?: ProcessingStatus;
    sentAfter?: Date;
    sentBefore?: Date;
  };
};

export async function searchMessages({
  userId, query, limit, offset = 0, filters = {},
}: MessageSearch): Promise<SearchMessageRow[]> {
  if (query.length > 200) {
    throw new AppError("Search query exceeds 200 characters", 400, "SEARCH_QUERY_TOO_LONG", true);
  }
  if (!query.trim()) {
    return [];
  }

  const boundedLimit = Math.max(0, Math.min(50, Math.trunc(limit)));
  const boundedOffset = Math.max(0, Math.min(1000, Math.trunc(offset)));
  const { processingStatus = null, sentAfter = null, sentBefore = null } = filters;
  const { prisma } = await import("@clarion/database");

  return prisma.$queryRaw<SearchMessageRow[]>`
    SELECT m.id AS "messageId", m.subject, m.sent_at AS "sentAt", m.processing_status AS "processingStatus",
      ts_rank(to_tsvector('english', coalesce(m.subject, '') || ' ' || coalesce(m.content, '')), search.query) AS rank
    FROM messages m
    CROSS JOIN (SELECT websearch_to_tsquery('english', ${query}) AS query) search
    WHERE m.user_id = ${userId}::uuid
      AND to_tsvector('english', coalesce(m.subject, '') || ' ' || coalesce(m.content, '')) @@ search.query
      AND (${processingStatus}::"MessageProcessingStatus" IS NULL OR m.processing_status = ${processingStatus}::"MessageProcessingStatus")
      AND (${sentAfter}::timestamptz IS NULL OR m.sent_at >= ${sentAfter}::timestamptz)
      AND (${sentBefore}::timestamptz IS NULL OR m.sent_at <= ${sentBefore}::timestamptz)
    ORDER BY rank DESC, m.sent_at DESC, m.id
    LIMIT ${boundedLimit} OFFSET ${boundedOffset}
  `;
}
