import { readdirSync, readFileSync } from "node:fs";
import { CATEGORIES, ClassifierError, type Category, type ClassificationInput, type Classifier } from "@clarion/ai";
import { expect, test, vi } from "vitest";
import { formatProviderHeader, scoreClassifiers } from "../src/scripts/score-classifiers.js";

const root = new URL("./fixtures/", import.meta.url);
const corpus = new URL("email/", root);
const names = readdirSync(corpus, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  .map((entry) => entry.name).sort();
const key: Record<string, { category: Category; rationale: string }> =
  JSON.parse(readFileSync(new URL("classification-key.json", root), "utf8"));

test("answer key covers exactly the fixture folders", () => {
  expect(Object.keys(key).sort()).toEqual(names);
});

test("every key entry has an allowed category and a non-empty rationale", () => {
  for (const { category, rationale } of Object.values(key)) {
    expect(CATEGORIES).toContain(category);
    expect(rationale.trim().length).toBeGreaterThan(0);
  }
});

function readFixture(name: string) {
  const { sender, subject, content }: ClassificationInput =
    JSON.parse(readFileSync(new URL(`${name}/expected.json`, corpus), "utf8"));
  return { name, expected: key[name].category, input: { sender, subject, content } };
}

test("scores matches, misses, and a safe error without stopping the remaining fixtures", async () => {
  const fixtures = ["attachment-only", "newsletter-tracking", "bounce", "reply-chain"].map(readFixture);
  const classify = vi.fn<Classifier["classify"]>()
    .mockResolvedValueOnce({ category: "general", confidence: 0 })
    .mockResolvedValueOnce({ category: "academic", confidence: 0.4 })
    .mockRejectedValueOnce(new ClassifierError("AI_TIMEOUT"))
    .mockResolvedValueOnce({ category: "general", confidence: 0.95 });
  const { lines, errors } = await scoreClassifiers(fixtures, { name: "local", classify });
  expect(lines).toEqual([
    "attachment-only expected=general predicted=general confidence=0.00 MATCH",
    "newsletter-tracking expected=promotional predicted=academic confidence=0.40 MISS",
    "bounce expected=general predicted=AI_TIMEOUT confidence=- MISS",
    "reply-chain expected=general predicted=general confidence=0.95 MATCH",
    "Accuracy: 2/4 (50.0%)",
    "Confusion general: AI_TIMEOUT=1 general=2",
    "Confusion promotional: academic=1",
  ]);
  expect(errors).toBe(1);
  expect(classify.mock.calls).toEqual(fixtures.map(({ input }) => [input]));
});

test("formats only fixture names, categories, confidence and safe counts", async () => {
  const fixtures = names.map(readFixture);
  const responseText = "private response fixture";
  const classify = vi.fn<Classifier["classify"]>()
    .mockResolvedValue({ category: "general", confidence: 0.36, responseText })
    .mockRejectedValueOnce(new Error(responseText));
  const { lines } = await scoreClassifiers(fixtures, { name: "local", classify });
  for (const line of lines.slice(0, fixtures.length)) {
    expect(line).toMatch(/^[\w-]+ expected=[a-z_]+ predicted=(?:[a-z_]+|AI_REQUEST_FAILED) confidence=(?:[01]\.\d{2}|-) (?:MATCH|MISS)$/);
  }
  const output = lines.join("\n");
  expect(output).not.toContain(responseText);
  for (const { input } of fixtures) {
    for (const text of [input.sender, input.subject, ...input.content.split("\n")]) {
      if (text) {
        expect(output).not.toContain(text);
      }
    }
  }
});

test("provider header reports the selected model without a key or URL", () => {
  const config = {
    AI_PROVIDER: "gemini" as const,
    OLLAMA_BASE_URL: "http://private.example.test:11434",
    OLLAMA_MODEL: "qwen3:8b",
    GEMINI_MODEL: "gemini-2.5-flash",
    GEMINI_API_KEY: "fake-private-key",
  };
  const header = formatProviderHeader(config);
  expect(header).toBe("provider=gemini model=gemini-2.5-flash");
  expect(header).not.toContain(config.GEMINI_API_KEY);
  expect(header).not.toContain(config.OLLAMA_BASE_URL);
  expect(formatProviderHeader({ ...config, AI_PROVIDER: "local" })).toBe("provider=local model=qwen3:8b");
  expect(() => formatProviderHeader({ ...config, GEMINI_MODEL: config.OLLAMA_BASE_URL })).toThrow("AI_NOT_CONFIGURED");
});
