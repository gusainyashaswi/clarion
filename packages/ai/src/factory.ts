import { createGeminiAnswerer, createGeminiClassifier, createGeminiExtractor } from "./adapters/gemini.js";
import { createOllamaClassifier, createOllamaExtractor } from "./adapters/ollama.js";
import type { Answerer } from "./answerer.js";
import type { Classifier, OnParsedModelOutput } from "./classifier.js";
import type { Extractor } from "./extractor.js";
import { ClassifierError } from "./errors.js";

export interface ClassifierConfig {
  AI_PROVIDER: Classifier["name"];
  OLLAMA_BASE_URL: string;
  OLLAMA_MODEL?: string;
  OLLAMA_THINK?: "on" | "off";
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

function providerOptions(config: ClassifierConfig) {
  if (config.AI_PROVIDER === "local" && config.OLLAMA_MODEL) {
    return { name: "local", options: {
      baseUrl: config.OLLAMA_BASE_URL, model: config.OLLAMA_MODEL, think: config.OLLAMA_THINK === "on",
    } } as const;
  }
  if (config.AI_PROVIDER === "gemini" && config.GEMINI_API_KEY && config.GEMINI_MODEL) {
    return { name: "gemini", options: { apiKey: config.GEMINI_API_KEY, model: config.GEMINI_MODEL } } as const;
  }
  throw new ClassifierError("AI_NOT_CONFIGURED");
}

export function createClassifier(
  config: ClassifierConfig, fetchImpl: typeof fetch = globalThis.fetch, onParsed?: OnParsedModelOutput,
): Classifier {
  const { name, options } = providerOptions(config);
  return name === "local"
    ? createOllamaClassifier(options, fetchImpl, onParsed)
    : createGeminiClassifier(options, fetchImpl, onParsed);
}

export function createExtractor(config: ClassifierConfig, fetchImpl: typeof fetch = globalThis.fetch): Extractor {
  const { name, options } = providerOptions(config);
  return name === "local" ? createOllamaExtractor(options, fetchImpl) : createGeminiExtractor(options, fetchImpl);
}


export function createAnswerer(config: ClassifierConfig, fetchImpl: typeof fetch = globalThis.fetch): Answerer {
  const { name, options } = providerOptions(config);
  if (name !== "gemini") {
    throw new ClassifierError("AI_NOT_CONFIGURED");
  }
  return createGeminiAnswerer(options, fetchImpl);
}
