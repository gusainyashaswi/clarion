import { categorySchema } from "@clarion/ai";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { searchMessages, type SearchMessageRow } from "./search.repository.js";

const integer = (min: number, max: number) =>
  z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(min).max(max));

const querySchema = z.strictObject({
  q: z.string().trim().min(1),
  category: z.unknown().optional(),
  status: z.unknown().optional(),
  sentAfter: z.unknown().optional(),
  sentBefore: z.unknown().optional(),
  source: z.unknown().optional(),
  includeDuplicates: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  limit: integer(1, 50).prefault("20"),
  offset: integer(0, 1000).prefault("0"),
});

const instant = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
]).transform((value) => new Date(value));

const email = z.email();

const endpointFilters = z.object({
  category: categorySchema.optional(),
  status: z.enum(["pending", "processed", "failed"]).optional(),
  sentAfter: instant.optional(),
  sentBefore: instant.optional(),
  source: z.enum(["message", "event", "opportunity"]).default("message"),
});

export function excerptAround(content: string, terms: readonly string[], maxLength = 300): string {
  const text = content.replace(/<!--[\s\S]*?-->|<\/?[A-Za-z](?:[^<>"']|"[^"]*"|'[^']*')*>|<!doctype\s[^<>]*>/gi, " ")
    .replace(/\s+/gu, " ").trim();
  const limit = Math.max(0, Math.min(300, Math.trunc(maxLength)));
  if (!limit || text.length <= limit) {
    return limit ? text : "";
  }

  let firstMatch = text.length;
  let matchLength = 0;
  for (const term of terms) {
    if (!term.trim()) {
      continue;
    }
    // Match the original string so the offset is valid even for Unicode case folding.
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(literal, "iu").exec(text);
    if (match && match.index < firstMatch) {
      firstMatch = match.index;
      matchLength = match[0].length;
    }
  }
  const matchEnd = matchLength ? firstMatch + Math.min(matchLength, limit) : 0;
  const center = matchLength ? firstMatch + Math.floor(Math.min(matchLength, limit) / 2) : 0;
  let start = Math.max(0, Math.min(center - Math.floor(limit / 2), text.length - limit));
  let end = start + limit;

  if (start > 0 && text[start - 1] !== " " && text[start] !== " ") {
    const boundary = text.indexOf(" ", start);
    if (boundary >= start && boundary < end && boundary < firstMatch) {
      start = boundary + 1;
    }
  }
  if (end < text.length && text[end] !== " " && text[end - 1] !== " ") {
    const boundary = text.lastIndexOf(" ", end - 1);
    if (boundary > start && boundary >= matchEnd) {
      end = boundary;
    }
  }
  return text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "").trim();
}

type SearchResult = SearchMessageRow & {
  sender: string;
  excerpt: string;
  source: { kind: "gmail" | "chat"; spaceName: string | null; recordId?: string };
};

// Only the interactive Search route opts in. Assistant retrieval must not forward Chat content.
export async function searchForOwner(userId: string, input: unknown, { includeChat = false } = {}) {
  const { q, limit, offset, includeDuplicates, ...rawFilters } = querySchema.parse(input);
  if (q.length > 200) {
    throw new AppError("Search query exceeds 200 characters", 400, "SEARCH_QUERY_TOO_LONG", true);
  }
  const filters = endpointFilters.safeParse(rawFilters);
  if (!filters.success) {
    throw new AppError("Invalid search filters", 400, "SEARCH_FILTER_INVALID", true);
  }
  const { source, status, category, sentAfter, sentBefore } = filters.data;
  const matches = await searchMessages({
    userId, query: q, limit, offset, includeChat,
    filters: { source, processingStatus: status, category, sentAfter, sentBefore, includeDuplicates },
  });
  if (!matches.length) {
    return { results: [], limit, offset };
  }

  const { prisma } = await import("@clarion/database");
  const records = {
    where: {
      userId,
      ...(includeDuplicates ? {} : { reviewStatus: { not: "possible_duplicate" as const }, possibleDuplicateOfId: null }),
    },
    orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
    take: 1,
    select: { id: true },
  };
  const messages = await prisma.message.findMany({
    where: {
      userId, id: { in: matches.map(({ messageId }) => messageId) },
      source: { userId, ...(includeChat ? {} : { provider: "gmail" }) },
    },
    select: {
      id: true, sender: true, content: true, sourceId: true, metadata: true,
      source: { select: { provider: true } },
      sourceSpace: { select: { sourceId: true, displayName: true } },
      eventRecords: source === "event" ? records : false,
      opportunityRecords: source === "opportunity" ? records : false,
    },
  });
  const messagesById = new Map(messages.map((message) => [message.id, message]));
  const terms = q.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
  const results = matches.flatMap<SearchResult>((match) => {
    const message = messagesById.get(match.messageId);
    if (!message) {
      return [];
    }
    const excerpt = excerptAround(message.content, terms);
    const isChat = message.source.provider === "google_chat";
    const { metadata } = message;
    const unresolved = metadata !== null && typeof metadata === "object" &&
      "unresolvedSender" in metadata && metadata.unresolvedSender === true;
    const sender = isChat && (unresolved || !email.safeParse(message.sender).success) ? "unresolved" : message.sender;
    const resultSource: SearchResult["source"] = {
      kind: isChat ? "chat" : "gmail",
      spaceName: isChat && message.sourceSpace?.sourceId === message.sourceId ? message.sourceSpace.displayName : null,
    };
    if (source === "message") {
      return [{ ...match, sender, excerpt, source: resultSource }];
    }
    const record = source === "event" ? message.eventRecords?.[0] : message.opportunityRecords?.[0];
    return record ? [{ ...match, sender, excerpt, source: { ...resultSource, recordId: record.id } }] : [];
  });
  return { results, limit, offset };
}
