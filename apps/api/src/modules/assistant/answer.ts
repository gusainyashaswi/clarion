import { InvalidCitationError, parseAnswer, type Answerer, type AnswerResult, type GroundingItem } from "@clarion/ai";
import { createLogger } from "@clarion/shared";
import { citationSetOf, retrieveForQuestion, type Retrieval, type RetrievedItem } from "./retrieve.js";
import type { RouteDecision } from "./route-question.js";

type NoAnswerReason = "NO_ROUTE" | "NO_RESULTS" | "MODEL_DECLINED" | "CITATION_REJECTED";

export type AnswerOutcome =
  | { status: "no_answer"; reason: NoAnswerReason }
  | { status: "answered"; sentences: Extract<AnswerResult, { status: "answered" }>["sentences"]; sources: GroundingItem[] };

let logger: ReturnType<typeof createLogger> | undefined;

function reportOutcome(routeKind: RouteDecision["kind"], status: AnswerOutcome["status"], reason: NoAnswerReason | "ANSWERED", retrieved: number, cited: number) {
  (logger ??= createLogger({ name: "assistant" })).info({ routeKind, status, reason, retrieved, cited }, "Assistant answer");
}

function toGroundingItem(item: RetrievedItem): GroundingItem {
  switch (item.kind) {
    case "message": {
      const { messageId, subject, sentAt, excerpt, rank, processingStatus, classification } = item;
      return { id: messageId, kind: item.kind, subject, sentAt, excerpt, rank, processingStatus, classification };
    }
    case "event": {
      const { id, name, startsAt, location, reviewStatus } = item;
      return { id, kind: item.kind, name, startsAt, location, reviewStatus };
    }
    case "opportunity": {
      const { id, name, deadlineKind, deadline, reviewStatus } = item;
      return { id, kind: item.kind, name, deadlineKind, deadline, reviewStatus };
    }
  }
}

export function groundingForRetrieval(retrieval: Retrieval) {
  return { items: retrieval.items.map(toGroundingItem), allowedIds: citationSetOf(retrieval) };
}

export async function answerFromGrounding({
  question, items, allowedIds, answerer,
}: { question: string; items: GroundingItem[]; allowedIds: Set<string>; answerer: Answerer }): Promise<AnswerOutcome> {
  try {
    const answer = parseAnswer(await answerer.answer({ question, items }), allowedIds);
    if (answer.status === "no_supported_answer") {
      return { status: "no_answer", reason: "MODEL_DECLINED" };
    }
    const citedIds = new Set(answer.sentences.flatMap(({ citations }) => citations));
    return { status: "answered", sentences: answer.sentences, sources: items.filter(({ id }) => citedIds.has(id)) };
  } catch (error) {
    if (error instanceof InvalidCitationError) {
      return { status: "no_answer", reason: "CITATION_REJECTED" };
    }
    throw error;
  }
}

export async function answerQuestion({
  userId, question, decision, answerer,
}: { userId: string; question: string; decision: RouteDecision; answerer: Answerer }): Promise<AnswerOutcome> {
  const retrieval = await retrieveForQuestion({ userId, question, decision });
  const outcome = retrieval.reason === "RETRIEVED"
    ? await answerFromGrounding({ ...groundingForRetrieval(retrieval), question, answerer })
    : { status: "no_answer" as const, reason: retrieval.reason };
  reportOutcome(
    decision.kind, outcome.status, outcome.status === "answered" ? "ANSWERED" : outcome.reason,
    retrieval.items.length, outcome.status === "answered" ? outcome.sources.length : 0,
  );
  return outcome;
}
