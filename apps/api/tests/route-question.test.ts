import { readFileSync } from "node:fs";
import type { Category } from "@clarion/ai";
import { expect, expectTypeOf, test } from "vitest";
import { routeQuestion, type RouteDecision } from "../src/modules/assistant/route-question.js";

const messageFallback = {
  kind: "routed", needs: ["messages"], categories: [], timeScope: "any", reason: "KEYWORD_MESSAGE",
} as const;

test.each([
  ["What events are coming up?", ["events"], ["event"], "upcoming", "KEYWORD_EVENT"],
  ["Show upcoming hackathons", ["events", "opportunities"], ["event", "opportunity"], "upcoming", "KEYWORD_EVENT"],
  ["Any internship deadlines this month?", ["opportunities"], ["opportunity"], "upcoming", "KEYWORD_DEADLINE"],
  ["What did I get in the last week for fees?", ["messages"], ["financial"], "past", "KEYWORD_CATEGORY"],
  ["eventually", ["messages"], [], "any", "KEYWORD_MESSAGE"],
] as const)('routes example "%s"', (question, needs, categories, timeScope, reason) => {
  expect(routeQuestion(question)).toEqual({ kind: "routed", needs, categories, timeScope, reason });
});

test.each([
  ["the is", "NO_MATCH"],
  ["", "EMPTY_QUESTION"],
  [" \n\t ", "EMPTY_QUESTION"],
  ["x".repeat(501), "QUESTION_TOO_LONG"],
  ["?!", "NO_MATCH"],
] as const)("returns a fixed unclear reason for unusable input (%#)", (question, reason) => {
  expect(routeQuestion(question)).toEqual({ kind: "unclear", reason });
});

test.each(["WEBINAR", "webinar?!", "…webinar…"] as const)("matches whole words regardless of case and punctuation (%s)", (question) => {
  expect(routeQuestion(question)).toEqual({
    kind: "routed", needs: ["events"], categories: ["event"], timeScope: "any", reason: "KEYWORD_EVENT",
  });
});

test.each([
  "Did ops-event@example.com send anything?",
  "Did https://example.com/upcoming-event?topic=hackathon send anything?",
  "Did example.com/workshop send anything?",
  "Did mailto:ops+scholarship@example.com send anything?",
])("ignores email and URL keywords (%#)", (question) => {
  expect(routeQuestion(question)).toEqual(messageFallback);
});

test("does not match a keyword inside a Unicode word", () => {
  expect(routeQuestion("réevent")).toEqual(messageFallback);
});

test("deduplicates categories in rule order and keeps structured sources", () => {
  expect(routeQuestion("Newsletter for the webinar and internship deadlines: event, payment, fee, submit form, schedule update, exam assignment, scholarship"))
    .toEqual({
      kind: "routed", needs: ["events", "opportunities"],
      categories: ["event", "opportunity", "scholarship", "academic", "action_required", "important_update", "financial", "promotional"],
      timeScope: "any", reason: "KEYWORD_EVENT",
    });
});

test("routes scholarships to opportunities and leaves ambiguous time precedence deterministic", () => {
  expect(routeQuestion("Previous scholarships and upcoming scholarships")).toEqual({
    kind: "routed", needs: ["opportunities"], categories: ["scholarship"], timeScope: "upcoming", reason: "KEYWORD_OPPORTUNITY",
  });
  expect(routeQuestion("Find information from yesterday")).toEqual(messageFallback);
});

test("uses a fixed set of reasons and exposes the classifier category type", () => {
  const codes = [
    "EMPTY_QUESTION", "QUESTION_TOO_LONG", "NO_MATCH", "KEYWORD_EVENT", "KEYWORD_OPPORTUNITY",
    "KEYWORD_DEADLINE", "KEYWORD_CATEGORY", "KEYWORD_MESSAGE",
  ];
  for (const question of ["", "x".repeat(501), "the is", "event", "internship", "deadline", "invoice", "garden"]) {
    const { reason } = routeQuestion(question);
    expect(codes).toContain(reason);
  }
  expectTypeOf<Extract<RouteDecision, { kind: "routed" }>["categories"]>().toEqualTypeOf<Category[]>();
});

test("has no imports, database or network access, or logging", () => {
  const source = readFileSync(new URL("../src/modules/assistant/route-question.ts", import.meta.url), "utf8");
  expect(source).not.toMatch(/^\s*import\b|\bimport\s*\(|\brequire\s*\(/m);
  expect(source).not.toMatch(/\b(?:logger|console|prisma|fetch)\b/);
});
