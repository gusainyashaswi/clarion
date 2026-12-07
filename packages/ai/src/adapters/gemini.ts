import { stderr } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { buildAnswerPrompt, parseAnswer, type Answerer } from "../answerer.js";
import { CATEGORIES } from "../categories.js";
import { buildPrompt, type Classifier, type OnParsedModelOutput } from "../classifier.js";
import { ClassifierError } from "../errors.js";
import { buildExtractionPrompt, parseExtraction, type Extractor } from "../extractor.js";
import { decodeModelText, parseModelText, requestJson } from "./request.js";

const envelope = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() })) }),
  })),
});

// Five seconds between starts keeps one classifier below the 15 RPM target.
const minimumIntervalMs = 5000;
const maxRetries = 3;
const maxRetryDelayMs = 60_000;
const defaultRetryDelayMs = 20_000;

interface GeminiTiming {
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
}

interface RetryWait {
  milliseconds: number;
  source: "retry_after" | "retry_info" | "fixed_backoff";
}

const retryDetails = z.object({
  error: z.object({ details: z.array(z.unknown()) }),
});
const retryInfo = z.object({
  "@type": z.literal("type.googleapis.com/google.rpc.RetryInfo"),
  retryDelay: z.string().regex(/^\d+(?:\.\d+)?s$/),
});

async function readRetryWait(response: Response, now: () => number): Promise<RetryWait> {
  const header = response.headers.get("retry-after")?.trim();
  if (header) {
    const milliseconds = /^\d+$/.test(header) ? Number(header) * 1000
      : /^[a-z]/i.test(header) ? Date.parse(header) - now() : NaN;
    if (!Number.isNaN(milliseconds)) {
      return { milliseconds: Math.min(maxRetryDelayMs, Math.max(0, milliseconds)), source: "retry_after" };
    }
  }

  const raw: unknown = await response.json().catch(() => undefined);
  const details = retryDetails.safeParse(raw).data?.error.details ?? [];
  for (const detail of details) {
    const info = retryInfo.safeParse(detail);
    if (info.success) {
      return { milliseconds: Math.min(maxRetryDelayMs, Number.parseFloat(info.data.retryDelay) * 1000), source: "retry_info" };
    }
  }
  return { milliseconds: defaultRetryDelayMs, source: "fixed_backoff" };
}

type GeminiOptions = { apiKey: string; model: string };

function createGeminiGenerate(
  { apiKey, model }: GeminiOptions, fetchImpl: typeof fetch,
  timing: GeminiTiming = { now: () => performance.timeOrigin + performance.now(), sleep },
) {
  const modelId = model.replace(/^models\//, "");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(modelId)) {
    throw new ClassifierError("AI_NOT_CONFIGURED");
  }
  const url = new URL(`https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`);
  let lastStart = -Infinity;
  // Keep concurrent callers on this instance behind the same pacing and retry waits.
  let pending = Promise.resolve();

  async function generate(body: object) {
    for (let attempt = 0; ; attempt += 1) {
      const interval = lastStart + minimumIntervalMs - timing.now();
      if (interval > 0) {
        await timing.sleep(Math.ceil(interval));
      }
      let wait: RetryWait | undefined;
      const observeRateLimit: typeof fetch = async (...args) => {
        lastStart = timing.now();
        const response = await fetchImpl(...args);
        if (response.status === 429 && attempt < maxRetries) {
          wait = await readRetryWait(response, timing.now);
        }
        return response;
      };
      try {
        return await requestJson(url, body, observeRateLimit, { "x-goog-api-key": apiKey });
      } catch (error) {
        if (!wait || !(error instanceof ClassifierError) || error.code !== "AI_REQUEST_FAILED" || error.message !== "429") {
          throw error;
        }
        stderr.write(`gemini retry delaySource=${wait.source}\n`);
        if (wait.milliseconds > 0) {
          await timing.sleep(Math.ceil(wait.milliseconds));
        }
      }
    }
  }

  return async (prompt: string, responseJsonSchema?: object) => {
    const body = {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema },
    };
    const request = pending.then(() => generate(body));
    pending = request.then(() => undefined, () => undefined);
    const data = await request;
    const parts = envelope.safeParse(data).data?.candidates[0]?.content.parts;
    return parts?.filter((part) => !part.thought).map((part) => part.text ?? "").join("");
  };
}

const classificationSchema = {
  type: "object",
  properties: {
    category: { type: "string", enum: CATEGORIES },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["category", "confidence"],
};

export function createGeminiClassifier(
  options: GeminiOptions, fetchImpl: typeof fetch = globalThis.fetch,
  onParsed?: OnParsedModelOutput, timing?: GeminiTiming,
): Classifier {
  const generate = createGeminiGenerate(options, fetchImpl, timing);
  return {
    name: "gemini",
    model: options.model,
    async classify(input) {
      return parseModelText(await generate(buildPrompt(input), classificationSchema), onParsed);
    },
  };
}

export function createGeminiExtractor(options: GeminiOptions, fetchImpl: typeof fetch = globalThis.fetch): Extractor {
  const generate = createGeminiGenerate(options, fetchImpl);
  return {
    name: "gemini",
    model: options.model,
    async extract(input) {
      const raw = decodeModelText(await generate(buildExtractionPrompt(input)));
      return parseExtraction(raw, input.kind, input.knownUrls);
    },
  };
}


export function createGeminiAnswerer(options: GeminiOptions, fetchImpl: typeof fetch = globalThis.fetch): Answerer {
  const generate = createGeminiGenerate(options, fetchImpl);
  return {
    name: "gemini",
    async answer(input) {
      const raw = decodeModelText(await generate(buildAnswerPrompt(input)));
      return parseAnswer(raw, new Set(input.items.map(({ id }) => id)));
    },
  };
}
