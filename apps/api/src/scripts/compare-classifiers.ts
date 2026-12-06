import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ClassifierError, createClassifier, type ClassificationInput } from "@clarion/ai";
import { loadEnv } from "@clarion/shared";

async function main() {
  const corpus = resolve(__dirname, "../../tests/fixtures/email");
  const fixtures = (await readdir(corpus, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const classifier = createClassifier(loadEnv());
  let succeeded = 0;
  for (const name of fixtures) {
    try {
      const { sender, subject, content } = JSON.parse(
        await readFile(join(corpus, name, "expected.json"), "utf8"),
      ) as ClassificationInput;
      const result = await classifier.classify({ sender, subject, content });
      console.log(`${name} ${result.category} ${result.confidence.toFixed(2)}`);
      succeeded += 1;
    } catch (error) {
      const code = error instanceof ClassifierError ? error.code : "AI_REQUEST_FAILED";
      console.log(`${name} ${code}`);
    }
  }
  process.exitCode = succeeded ? 0 : 1;
}

void main().catch(() => {
  console.error("AI_NOT_CONFIGURED");
  process.exitCode = 1;
});
