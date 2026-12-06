import { createGeminiClassifier } from "./adapters/gemini.js";
import { createOllamaClassifier } from "./adapters/ollama.js";
import type { Classifier, OnParsedModelOutput } from "./classifier.js";
import { ClassifierError } from "./errors.js";

export interface ClassifierConfig {
  AI_PROVIDER: Classifier["name"];
  OLLAMA_BASE_URL: string;
  OLLAMA_MODEL?: string;
  OLLAMA_THINK?: "on" | "off";
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

export function createClassifier(
  config: ClassifierConfig, fetchImpl: typeof fetch = globalThis.fetch, onParsed?: OnParsedModelOutput,
): Classifier {
  if (config.AI_PROVIDER === "local" && config.OLLAMA_MODEL) {
    return createOllamaClassifier({
      baseUrl: config.OLLAMA_BASE_URL, model: config.OLLAMA_MODEL, think: config.OLLAMA_THINK === "on",
    }, fetchImpl, onParsed);
  }
  if (config.AI_PROVIDER === "gemini" && config.GEMINI_API_KEY && config.GEMINI_MODEL) {
    return createGeminiClassifier({ apiKey: config.GEMINI_API_KEY, model: config.GEMINI_MODEL }, fetchImpl, onParsed);
  }
  throw new ClassifierError("AI_NOT_CONFIGURED");
}
