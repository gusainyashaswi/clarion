import { createLogger } from "@clarion/shared";
import { listEvents, listOpportunities } from "../records/records.service.js";
import type { SearchMessageRow } from "../search/search.repository.js";
import { searchForOwner } from "../search/search.service.js";
import { isQuestionStopWord, normalizeQuestion, type RouteDecision } from "./route-question.js";

type ReviewStatus = Awaited<ReturnType<typeof listEvents>>[number]["reviewStatus"];
type RecordItem = { id: string; name: string; reviewStatus: ReviewStatus };

export type RetrievedItem =
  | (SearchMessageRow & { kind: "message"; excerpt: string })
  | (RecordItem & { kind: "event"; startsAt: Date; location: string | null })
  | (RecordItem & {
    kind: "opportunity";
    deadlineKind: "timestamp" | "date" | null;
    deadline: Date | string | null;
  });

export type Retrieval = {
  reason: "RETRIEVED" | "NO_ROUTE" | "NO_RESULTS";
  items: RetrievedItem[];
};

const sourceLimit = 5;
let logger: ReturnType<typeof createLogger> | undefined;

function reportRetrieval(routeKind: RouteDecision["kind"], reason: Retrieval["reason"], events: number, opportunities: number, messages: number) {
  (logger ??= createLogger({ name: "assistant" })).info({ routeKind, reason, events, opportunities, messages }, "Assistant retrieval");
}

function messageQuery(question: string) {
  const terms = normalizeQuestion(question).split(" ")
    .filter((word) => word.length >= 3 && word.length <= 200 && !isQuestionStopWord(word))
    .slice(0, 6);
  // The search service accepts at most 200 characters. Keep whole terms within that budget.
  return terms.reduce((query, term) => {
    const next = query ? `${query} ${term}` : term;
    return next.length <= 200 ? next : query;
  }, "");
}

export async function retrieveForQuestion({
  userId, decision, question,
}: { userId: string; decision: RouteDecision; question: string }): Promise<Retrieval> {
  if (decision.kind === "unclear") {
    reportRetrieval(decision.kind, "NO_ROUTE", 0, 0, 0);
    return { reason: "NO_ROUTE", items: [] };
  }

  const options = { limit: sourceLimit, timeScope: decision.timeScope, includeReviewedDuplicates: true };
  const query = decision.needs.includes("messages") ? messageQuery(question) : "";
  const [events, opportunities, search] = await Promise.all([
    decision.needs.includes("events") ? listEvents(userId, options) : [],
    decision.needs.includes("opportunities") ? listOpportunities(userId, options) : [],
    query ? searchForOwner(userId, {
      q: query, limit: String(sourceLimit), category: decision.categories.length === 1 ? decision.categories[0] : undefined,
    }) : { results: [] },
  ]);

  const items: RetrievedItem[] = [
    ...events.map(({ id, name, reviewStatus, startsAt, location }) => ({
      kind: "event" as const, id, name, reviewStatus, startsAt, location,
    })),
    ...opportunities.map((record) => ({
      kind: "opportunity" as const, id: record.id, name: record.name, reviewStatus: record.reviewStatus,
      deadlineKind: record.deadlineKind,
      deadline: record.deadlineKind === "timestamp" ? record.applicationDeadline
        : record.deadlineKind === "date" ? record.applicationDeadlineDate : null,
    })),
    ...search.results.map(({ messageId, subject, sentAt, processingStatus, classification, rank, excerpt }) => ({
      kind: "message" as const, messageId, subject, sentAt, processingStatus, classification, rank, excerpt,
    })),
  ];
  const reason = items.length ? "RETRIEVED" : "NO_RESULTS";
  reportRetrieval(decision.kind, reason, events.length, opportunities.length, search.results.length);
  return { reason, items };
}

export function citationSetOf(retrieval: Retrieval): Set<string> {
  return new Set(retrieval.items.map((item) => item.kind === "message" ? item.messageId : item.id));
}
