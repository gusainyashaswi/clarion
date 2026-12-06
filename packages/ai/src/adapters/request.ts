import { parseClassification, type OnParsedModelOutput } from "../classifier.js";
import { ClassifierError } from "../errors.js";

function decodeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ClassifierError("AI_INVALID_OUTPUT");
  }
}

export async function requestJson(
  url: URL, body: object, fetchImpl: typeof fetch, headers: Record<string, string> = {},
): Promise<unknown> {
  const signal = AbortSignal.timeout(30_000);
  let response: Response | undefined;
  let text: string;
  try {
    response = await fetchImpl(url, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body), signal, redirect: "error",
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new ClassifierError("AI_REQUEST_FAILED", response.status);
    }
    text = await response.text();
  } catch (error) {
    const name = error instanceof Error ? error.name : undefined;
    if (signal.aborted || name === "TimeoutError" || name === "AbortError") {
      throw new ClassifierError("AI_TIMEOUT");
    }
    throw new ClassifierError("AI_REQUEST_FAILED", response?.status);
  }
  return decodeJson(text);
}

export function decodeModelText(text: string | undefined): unknown {
  if (text === undefined) {
    throw new ClassifierError("AI_INVALID_OUTPUT");
  }
  return decodeJson(text);
}

export function parseModelText(text: string | undefined, onParsed?: OnParsedModelOutput) {
  const parsed = decodeModelText(text);
  onParsed?.(parsed);
  return parseClassification(parsed);
}
