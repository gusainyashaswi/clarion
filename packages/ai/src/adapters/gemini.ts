import { z } from "zod";
import { CATEGORIES } from "../categories.js";
import { buildPrompt, type Classifier, type OnParsedModelOutput } from "../classifier.js";
import { ClassifierError } from "../errors.js";
import { parseModelText, requestJson } from "./request.js";

const envelope = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })) }),
  })),
});

export function createGeminiClassifier(
  { apiKey, model }: { apiKey: string; model: string }, fetchImpl: typeof fetch = globalThis.fetch,
  onParsed?: OnParsedModelOutput,
): Classifier {
  const modelId = model.replace(/^models\//, "");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(modelId)) {
    throw new ClassifierError("AI_NOT_CONFIGURED");
  }
  const url = new URL(`https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`);
  return {
    name: "gemini",
    async classify(input) {
      const data = await requestJson(url, {
        contents: [{ role: "user", parts: [{ text: buildPrompt(input) }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: {
            type: "object",
            properties: {
              category: { type: "string", enum: CATEGORIES },
              confidence: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["category", "confidence"],
          },
        },
      }, fetchImpl, { "x-goog-api-key": apiKey });
      const parts = envelope.safeParse(data).data?.candidates[0]?.content.parts;
      return parseModelText(parts?.filter((part) => !part.thought).map((part) => part.text ?? "").join(""), onParsed);
    },
  };
}
