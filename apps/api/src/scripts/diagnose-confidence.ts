import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { categorySchema, ClassifierError, createClassifier, type ClassificationInput } from "@clarion/ai";
import { loadEnv } from "@clarion/shared";
import { formatProviderHeader } from "./score-classifiers.js";

export function summarizeConfidence(parsed: unknown, elapsedMs: number): string[] {
  const fields = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : {};
  // Unexpected keys can themselves contain message text or secrets.
  const names = Object.keys(fields).map((name) => name === "category" || name === "confidence" ? name : "[redacted]");
  const confidence = fields.confidence;
  const type = confidence === undefined ? "missing" : confidence === null ? "null"
    : typeof confidence === "number" ? "number" : typeof confidence === "string" ? "string" : "other";
  const category = categorySchema.safeParse(fields.category);
  return [
    `parsed as JSON: ${parsed === undefined ? "no" : "yes"}`,
    `fields: ${names.join(", ") || "(none)"}`,
    `confidence type: ${type}`,
    ...(typeof confidence === "number" ? [`confidence: ${confidence.toFixed(2)}`] : []),
    `category: ${category.success ? category.data : "invalid"}`,
    `elapsed milliseconds: ${Math.round(elapsedMs)}`,
  ];
}

async function main() {
  const env = loadEnv();
  const header = formatProviderHeader(env);
  const path = resolve(__dirname, "../../tests/fixtures/email/newsletter-tracking/expected.json");
  const { sender, subject, content } = JSON.parse(await readFile(path, "utf8")) as ClassificationInput;
  let parsed: unknown;
  const classifier = createClassifier(env, undefined, (value) => { parsed = value; });
  const started = performance.now();
  try {
    await classifier.classify({ sender, subject, content });
  } catch (error) {
    // A validation failure is diagnostic data, while a failed request leaves no output to inspect.
    if (!(error instanceof ClassifierError) || error.code !== "AI_INVALID_OUTPUT") {
      process.exitCode = 1;
    }
  }
  console.log([header, ...summarizeConfidence(parsed, performance.now() - started)].join("\n"));
}

if (typeof require !== "undefined" && require.main === module) {
  void main().catch(() => { process.exitCode = 1; });
}
