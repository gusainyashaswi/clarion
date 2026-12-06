import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { categorySchema, ClassifierError, createClassifier, type Category, type ClassifierConfig, type ClassificationInput, type Classifier } from "@clarion/ai";
import { loadEnv } from "@clarion/shared";
import { z } from "zod";

const keySchema = z.record(z.string(), z.object({ category: categorySchema, rationale: z.string().trim().min(1) }));
const inputSchema = z.object({ sender: z.string(), subject: z.string().nullable(), content: z.string() });

interface ScoringFixture {
  name: string;
  expected: Category;
  input: ClassificationInput;
}

export async function scoreClassifiers(fixtures: readonly ScoringFixture[], classifier: Classifier) {
  const lines: string[] = [];
  const confusion = new Map<Category, Map<string, number>>();
  let matches = 0;
  let errors = 0;

  for (const { name, expected, input } of fixtures) {
    let predicted: string;
    let confidence = "-";
    let match = false;
    try {
      const result = await classifier.classify(input);
      predicted = result.category;
      confidence = result.confidence.toFixed(2);
      match = predicted === expected;
    } catch (error) {
      predicted = error instanceof ClassifierError ? error.code : "AI_REQUEST_FAILED";
      errors += 1;
    }

    if (match) {
      matches += 1;
    }
    lines.push(`${name} expected=${expected} predicted=${predicted} confidence=${confidence} ${match ? "MATCH" : "MISS"}`);
    const counts = confusion.get(expected) ?? new Map<string, number>();
    counts.set(predicted, (counts.get(predicted) ?? 0) + 1);
    confusion.set(expected, counts);
  }

  const total = fixtures.length;
  const accuracy = total ? 100 * matches / total : 0;
  lines.push(`Accuracy: ${matches}/${total} (${accuracy.toFixed(1)}%)`);
  for (const expected of [...confusion.keys()].sort()) {
    const counts = [...confusion.get(expected)!].sort(([a], [b]) => a.localeCompare(b));
    lines.push(`Confusion ${expected}: ${counts.map(([value, count]) => `${value}=${count}`).join(" ")}`);
  }
  return { lines, errors };
}

export function formatProviderHeader(config: ClassifierConfig): string {
  const model = config.AI_PROVIDER === "gemini" ? config.GEMINI_MODEL : config.OLLAMA_MODEL;
  const modelName = /^(?:[\w.-]+\/)*[\w.-]+(?::[\w.-]+)?$/;
  if (!model || model.trim() !== model || !modelName.test(model) || (config.GEMINI_API_KEY && model.includes(config.GEMINI_API_KEY))) {
    throw new ClassifierError("AI_NOT_CONFIGURED");
  }
  return `provider=${config.AI_PROVIDER} model=${model}`;
}

async function main() {
  const root = resolve(__dirname, "../../tests/fixtures");
  const corpus = join(root, "email");
  const key = keySchema.parse(JSON.parse(await readFile(join(root, "classification-key.json"), "utf8")));
  const names = (await readdir(corpus, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (!names.length || JSON.stringify(names) !== JSON.stringify(Object.keys(key).sort())) {
    throw new Error("Fixture key does not match the corpus");
  }

  const fixtures = await Promise.all(names.map(async (name) => ({
    name, expected: key[name].category,
    input: inputSchema.parse(JSON.parse(await readFile(join(corpus, name, "expected.json"), "utf8"))),
  })));
  const env = loadEnv();
  const header = formatProviderHeader(env);
  const { lines, errors } = await scoreClassifiers(fixtures, createClassifier(env));
  console.log([header, ...lines].join("\n"));
  process.exitCode = errors === fixtures.length ? 1 : 0;
}

if (typeof require !== "undefined" && require.main === module) {
  void main().catch(() => {
    console.error("AI_SCORING_FAILED");
    process.exitCode = 1;
  });
}
