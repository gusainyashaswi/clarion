import { categorySchema, type Category } from "@clarion/ai";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";

const processingStatusSchema = z.enum(["pending", "processed", "failed"]);
const filterSchema = z.strictObject({
  category: categorySchema.optional(),
  processingStatus: processingStatusSchema.optional(),
  sentAfter: z.date().optional(),
  sentBefore: z.date().optional(),
  source: z.enum(["event", "opportunity", "message"]).default("message"),
  includeDuplicates: z.boolean().default(false),
}).refine(({ sentAfter, sentBefore }) => !sentAfter || !sentBefore || sentAfter <= sentBefore);

function validateSearchFilters(filters: unknown) {
  const result = filterSchema.safeParse(filters);
  if (!result.success) {
    throw new AppError("Invalid search filters", 400, "SEARCH_FILTER_INVALID", true);
  }
  return result.data;
}

export type SearchMessageRow = {
  messageId: string;
  subject: string | null;
  sentAt: Date;
  processingStatus: z.infer<typeof processingStatusSchema>;
  classification: { category: Category; confidence: number } | null;
  rank: number;
};

type MessageSearch = {
  userId: string;
  query: string;
  limit: number;
  offset?: number;
  filters?: z.input<typeof filterSchema>;
  includeChat?: boolean;
};

export async function searchMessages({
  userId, query, limit, offset = 0, filters = {}, includeChat = true,
}: MessageSearch): Promise<SearchMessageRow[]> {
  if (query.length > 200) {
    throw new AppError("Search query exceeds 200 characters", 400, "SEARCH_QUERY_TOO_LONG", true);
  }
  const {
    category = null, processingStatus = null, sentAfter = null, sentBefore = null, source, includeDuplicates,
  } = validateSearchFilters(filters);
  if (!query.trim()) {
    return [];
  }

  const boundedLimit = Math.max(0, Math.min(50, Math.trunc(limit)));
  const boundedOffset = Math.max(0, Math.min(1000, Math.trunc(offset)));
  const { prisma } = await import("@clarion/database");

  return prisma.$queryRaw<SearchMessageRow[]>`
    SELECT m.id AS "messageId", m.subject, m.sent_at AS "sentAt", m.processing_status AS "processingStatus",
      ts_rank(to_tsvector('english', coalesce(m.subject, '') || ' ' || coalesce(m.content, '')), search.query) AS rank,
      CASE WHEN c.id IS NOT NULL THEN jsonb_build_object('category', c.category, 'confidence', c.confidence) END AS classification
    FROM messages m
    JOIN sources s ON s.id = m.source_id AND s.user_id = m.user_id
    LEFT JOIN message_classifications c ON c.message_id = m.id AND c.user_id = m.user_id
      AND c.classifier_version = 1 AND c.status = 'classified'
    CROSS JOIN (SELECT websearch_to_tsquery('english', ${query}) AS query) search
    WHERE m.user_id = ${userId}::uuid
      AND (${includeChat} OR s.provider <> 'google_chat')
      AND to_tsvector('english', coalesce(m.subject, '') || ' ' || coalesce(m.content, '')) @@ search.query
      AND (${processingStatus}::"MessageProcessingStatus" IS NULL OR m.processing_status = ${processingStatus}::"MessageProcessingStatus")
      AND (${sentAfter}::timestamptz IS NULL OR m.sent_at >= ${sentAfter}::timestamptz)
      AND (${sentBefore}::timestamptz IS NULL OR m.sent_at <= ${sentBefore}::timestamptz)
      AND (${category}::text IS NULL OR c.category = ${category}::text)
      AND (
        ${source}::text = 'message'
        OR (${source}::text = 'event' AND EXISTS (
          SELECT 1 FROM event_records r
          WHERE r.source_message_id = m.id AND r.user_id = m.user_id
            AND (${includeDuplicates} OR (r.review_status <> 'possible_duplicate' AND r.possible_duplicate_of_id IS NULL))
        ))
        OR (${source}::text = 'opportunity' AND EXISTS (
          SELECT 1 FROM opportunity_records r
          WHERE r.source_message_id = m.id AND r.user_id = m.user_id
            AND (${includeDuplicates} OR (r.review_status <> 'possible_duplicate' AND r.possible_duplicate_of_id IS NULL))
        ))
      )
    ORDER BY rank DESC, m.sent_at DESC, m.id
    LIMIT ${boundedLimit} OFFSET ${boundedOffset}
  `;
}
