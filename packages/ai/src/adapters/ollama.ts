import { z } from "zod";
import { buildPrompt, type Classifier, type OnParsedModelOutput } from "../classifier.js";
import { ClassifierError } from "../errors.js";
import { parseModelText, requestJson } from "./request.js";

const envelope = z.object({ response: z.string() });

export function createOllamaClassifier(
  { baseUrl, model, think = false }: { baseUrl: string; model: string; think?: boolean },
  fetchImpl: typeof fetch = globalThis.fetch,
  onParsed?: OnParsedModelOutput,
): Classifier {
  const url = URL.parse("/api/generate", baseUrl);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new ClassifierError("AI_NOT_CONFIGURED");
  }

  return {
    name: "local",
    model,
    async classify(input) {
      const data = await requestJson(url, {
        model, prompt: buildPrompt(input), format: "json", stream: false, think,
      }, fetchImpl);
      return parseModelText(envelope.safeParse(data).data?.response, onParsed);
    },
  };
}
