type Category = "event" | "opportunity" | "scholarship" | "action_required" | "important_update"
  | "academic" | "financial" | "promotional" | "general";
type Source = "events" | "opportunities" | "messages";
type TimeScope = "upcoming" | "past" | "any";
type RoutedReason = "KEYWORD_EVENT" | "KEYWORD_OPPORTUNITY" | "KEYWORD_DEADLINE" | "KEYWORD_CATEGORY" | "KEYWORD_MESSAGE";

export type RouteDecision =
  | { kind: "routed"; needs: Source[]; categories: Category[]; timeScope: TimeScope; reason: RoutedReason }
  | { kind: "unclear"; reason: "EMPTY_QUESTION" | "QUESTION_TOO_LONG" | "NO_MATCH" };

const eventKeywords = /(?:^| )(?:events?|webinars?|workshops?|talks?|sessions?|meetups?|hackathons?|seminars?|conferences?|invitations?|invites?)(?= |$)/u;
const hackathonKeyword = /(?:^| )hackathons?(?= |$)/u;
const opportunityKeywords = /(?:^| )(?:opportunit(?:y|ies)|internships?|jobs?|fellowships?|grants?|competitions?|deadlines?|apply|applications?|closes|closing)(?= |$)/u;
const deadlineKeyword = /(?:^| )deadlines?(?= |$)/u;
const scholarshipKeyword = /(?:^| )scholarships?(?= |$)/u;
const upcomingKeywords = /(?:^| )(?:upcoming|next|coming|soon|this week|this month|tomorrow|today)(?= |$)/u;
const pastKeywords = /(?:^| )(?:past|last|previous|ago|earlier|was)(?= |$)/u;

const categoryRules: readonly [Category, RegExp][] = [
  ["academic", /(?:^| )(?:academic|exams?|assignments?)(?= |$)/u],
  ["action_required", /(?:^| )(?:actions?|action required|forms?|submit)(?= |$)/u],
  ["important_update", /(?:^| )(?:updates?|changes?|schedules?|cancelled|canceled|results?)(?= |$)/u],
  ["financial", /(?:^| )(?:invoices?|fees?|payments?|receipts?)(?= |$)/u],
  ["promotional", /(?:^| )(?:promotions?|sales?|offers?|newsletters?)(?= |$)/u],
];

const stopWords = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could", "did", "do", "does", "for", "from",
  "had", "has", "have", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "should", "that",
  "the", "their", "them", "then", "there", "these", "they", "this", "those", "to", "was", "we", "were", "what",
  "when", "where", "which", "who", "will", "with", "would", "you", "your",
]);

export function normalizeQuestion(question: string): string {
  return question.toLowerCase()
    .replace(/(?:\b[a-z][a-z\d+.-]*:\/\/|\bwww\.)[^\s<>]+/gu, " ")
    .replace(/(?:mailto:)?[^\s<>()\[\]{},;:"@]+@[^\s<>()\[\]{},;:"@]+/gu, " ")
    .replace(/\b(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s<>]*)?(?![\w-])/gu, " ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

export function isQuestionStopWord(word: string): boolean {
  return stopWords.has(word);
}

export function routeQuestion(question: string): RouteDecision {
  if (!question.trim()) {
    return { kind: "unclear", reason: "EMPTY_QUESTION" };
  }
  if (question.length > 500) {
    return { kind: "unclear", reason: "QUESTION_TOO_LONG" };
  }

  const normalized = normalizeQuestion(question);
  const needs: Source[] = [];
  const categories: Category[] = [];
  const event = eventKeywords.test(normalized);
  const opportunity = opportunityKeywords.test(normalized) || hackathonKeyword.test(normalized);
  const scholarship = scholarshipKeyword.test(normalized);

  if (event) {
    needs.push("events");
    categories.push("event");
  }
  if (opportunity || scholarship) {
    needs.push("opportunities");
  }
  if (opportunity) {
    categories.push("opportunity");
  }
  if (scholarship) {
    categories.push("scholarship");
  }
  for (const [category, pattern] of categoryRules) {
    if (pattern.test(normalized)) {
      categories.push(category);
    }
  }

  if (categories.length) {
    if (!needs.length) {
      needs.push("messages");
    }
    const timeScope = upcomingKeywords.test(normalized) ? "upcoming" : pastKeywords.test(normalized) ? "past" : "any";
    const reason = event ? "KEYWORD_EVENT" : deadlineKeyword.test(normalized) ? "KEYWORD_DEADLINE"
      : opportunity || scholarship ? "KEYWORD_OPPORTUNITY" : "KEYWORD_CATEGORY";
    return { kind: "routed", needs, categories, timeScope, reason };
  }
  if (normalized.split(" ").some((word) => word.length >= 3 && !isQuestionStopWord(word))) {
    return { kind: "routed", needs: ["messages"], categories: [], timeScope: "any", reason: "KEYWORD_MESSAGE" };
  }
  return { kind: "unclear", reason: "NO_MATCH" };
}
