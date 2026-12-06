import { z } from "zod";
import { buildPrompt, type Classifier, type OnParsedModelOutput } from "../classifier.js";
import { ClassifierError } from "../errors.js";
import { buildExtractionPrompt, parseExtraction, type Extractor } from "../extractor.js";
import { decodeModelText, parseModelText, requestJson } from "./request.js";

const envelope = z.object({ response: z.string() });

type OllamaOptions = { baseUrl: string; model: string; think?: boolean };

function createOllamaGenerate({ baseUrl, model, think = false }: OllamaOptions, fetchImpl: typeof fetch) {
  const url = URL.parse("/api/generate", baseUrl);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new ClassifierError("AI_NOT_CONFIGURED");
  }
  return async (prompt: string) => {
    const data = await requestJson(url, { model, prompt, format: "json", stream: false, think }, fetchImpl);
    return envelope.safeParse(data).data?.response;
  };
}

export function createOllamaClassifier(
  options: OllamaOptions, fetchImpl: typeof fetch = globalThis.fetch, onParsed?: OnParsedModelOutput,
): Classifier {
  const generate = createOllamaGenerate(options, fetchImpl);
  return {
    name: "local",
    model: options.model,
    async classify(input) {
      return parseModelText(await generate(buildPrompt(input)), onParsed);
    },
  };
}

export function createOllamaExtractor(options: OllamaOptions, fetchImpl: typeof fetch = globalThis.fetch): Extractor {
  const generate = createOllamaGenerate(options, fetchImpl);
  return {
    name: "local",
    model: options.model,
    async extract(input) {
      const raw = decodeModelText(await generate(buildExtractionPrompt(input)));
      return parseExtraction(raw, input.kind, input.knownUrls);
    },
  };
}
