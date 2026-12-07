import { ClassifierError, createAnswerer, type Answerer, type GroundingItem } from "@clarion/ai";
import { loadEnv } from "@clarion/shared";
import { Router, type ErrorRequestHandler } from "express";
import { z, ZodError } from "zod";
import { AppError } from "../../errors/app-error.js";
import { requireSession } from "../auth/require-session.js";
import { answerFromGrounding, groundingForRetrieval, type AnswerOutcome } from "./answer.js";
import { createConversationMemory } from "./memory.js";
import { retrieveForQuestion } from "./retrieve.js";
import { routeQuestion } from "./route-question.js";

const answerBody = z.strictObject({
  question: z.string().trim().min(1).max(500),
  followUp: z.boolean().default(false),
});

type Outcome = AnswerOutcome | { status: "no_answer"; reason: "NO_MEMORY" | "MEMORY_EXHAUSTED" };

export function createAssistantRouter(): Router {
  const router = Router();
  const memory = createConversationMemory();
  let answerer: Answerer | undefined;

  router.post("/answer", requireSession, async (request, response) => {
    const { question, followUp } = answerBody.parse(request.body);
    const userId: string = response.locals.user.id;
    const sessionId: string = response.locals.sessionId;
    const decision = routeQuestion(question);
    let turns = 0;
    let retrieved = 0;

    function reply(outcome: Outcome) {
      const answered = outcome.status === "answered";
      request.app.locals.logger.info({
        routeKind: decision.kind, status: outcome.status, reason: answered ? "ANSWERED" : outcome.reason,
        followUp, turns, retrieved, cited: answered ? outcome.sources.length : 0,
      }, "Assistant request");
      response.json(answered
        ? { outcome: "answered", sentences: outcome.sentences, sources: outcome.sources }
        : { outcome: "no_answer", reason: outcome.reason });
    }

    if (!followUp) {
      memory.clear(sessionId);
    }
    if (decision.kind === "unclear") {
      return reply({ status: "no_answer", reason: "NO_ROUTE" });
    }

    let items: GroundingItem[];
    let allowedIds: Set<string>;
    if (followUp) {
      const result = memory.takeFollowUp(sessionId, userId);
      if (result.status === "missing") {
        return reply({ status: "no_answer", reason: "NO_MEMORY" });
      }
      if (result.status === "exhausted") {
        turns = result.turns;
        retrieved = result.count;
        return reply({ status: "no_answer", reason: "MEMORY_EXHAUSTED" });
      }
      turns = result.entry.turns;
      allowedIds = result.entry.allowedIds;
      // Message text is intentionally absent from memory. Restore only the answerer's shape.
      items = result.entry.items.map((item) => item.kind === "message" ? { ...item, subject: null, excerpt: "" } : item);
    } else {
      const retrieval = await retrieveForQuestion({ userId, decision, question });
      if (retrieval.reason !== "RETRIEVED") {
        return reply({ status: "no_answer", reason: retrieval.reason });
      }
      ({ items, allowedIds } = groundingForRetrieval(retrieval));
      memory.remember(sessionId, userId, items, allowedIds);
    }

    retrieved = items.length;
    answerer ??= createAnswerer(loadEnv());
    return reply(await answerFromGrounding({ question, items, allowedIds, answerer }));
  });

  const protectAssistantErrors: ErrorRequestHandler = (error: unknown, _request, _response, next) => {
    if (error instanceof ClassifierError) {
      const status = error.code === "AI_NOT_CONFIGURED" ? 503 : error.code === "AI_TIMEOUT" ? 504 : 502;
      next(new AppError("Assistant answer unavailable", status, error.code, true));
    } else {
      next(error instanceof AppError || error instanceof ZodError
        ? error
        : new AppError("Assistant request failed", 500, "INTERNAL_ERROR", false));
    }
  };
  router.use(protectAssistantErrors);
  return router;
}
