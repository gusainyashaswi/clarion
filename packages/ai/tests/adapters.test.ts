import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildPrompt, ClassifierError, createClassifier, createGeminiClassifier, createOllamaClassifier } from "../src/index.js";

const input = { subject: "Fixture invitation", sender: "sender@example.test", content: "Private fixture email text" };
const result = { category: "event", confidence: 0.91 };
const apiKey = "fake-key-do-not-print";
const model = "gemini-3.8-flash";
const local = { baseUrl: "http://localhost:11434/", model: "fixture-local-model" };
const badBody = "private provider response " + apiKey;
const network = vi.fn<typeof fetch>();

beforeEach(() => {
  network.mockReset().mockRejectedValue(new Error("Unexpected fetch without the injected seam"));
  vi.stubGlobal("fetch", network);
});

afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("Ollama requests nonstreaming JSON classification and validates the response", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ response: JSON.stringify(result) }));
  await expect(createOllamaClassifier(local, transport).classify(input)).resolves.toEqual(result);
  expect(transport).toHaveBeenCalledTimes(1);
  const [url, request] = transport.mock.calls[0];
  expect(String(url)).toBe("http://localhost:11434/api/generate");
  expect(request).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
  expect(JSON.parse(String(request?.body))).toEqual({
    model: local.model, prompt: buildPrompt(input), format: "json", stream: false, think: false,
  });
});

test("Ollama exposes only the HTTP status for a provider error", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(badBody, { status: 500 }));
  await expect(createOllamaClassifier(local, transport).classify(input)).rejects.toMatchObject({
    code: "AI_REQUEST_FAILED", message: "500",
  });
});

test("Ollama maps an aborted request to AI_TIMEOUT", async () => {
  const transport = vi.fn<typeof fetch>().mockRejectedValue(new DOMException(badBody, "AbortError"));
  await expect(createOllamaClassifier(local, transport).classify(input)).rejects.toMatchObject({
    code: "AI_TIMEOUT", message: "AI_TIMEOUT",
  });
});

test("Gemini sends the API key in the header and validates structured candidate text", async () => {
  const [first, second] = [JSON.stringify(result).slice(0, 10), JSON.stringify(result).slice(10)];
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    candidates: [{ content: { parts: [{ text: "internal reasoning", thought: true }, { text: first }, { text: second }] } }],
  }));
  await expect(createGeminiClassifier({ apiKey, model }, transport).classify(input)).resolves.toEqual(result);
  expect(transport).toHaveBeenCalledTimes(1);
  const [url, request] = transport.mock.calls[0];
  expect(String(url)).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`);
  expect(new Headers(request?.headers).get("x-goog-api-key")).toBe(apiKey);
  expect(String(request?.body)).not.toContain(apiKey);
  expect(JSON.parse(String(request?.body))).toMatchObject({
    contents: [{ role: "user", parts: [{ text: buildPrompt(input) }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseJsonSchema: { required: ["category", "confidence"] },
    },
  });
});

const geminiFailures: { label: string; reply: () => Promise<Response>; code: string; message: string }[] = [
  { label: "HTTP failure", reply: async () => new Response(badBody, { status: 403 }), code: "AI_REQUEST_FAILED", message: "403" },
  { label: "network failure", reply: async () => { throw new Error(badBody); }, code: "AI_REQUEST_FAILED", message: "AI_REQUEST_FAILED" },
  { label: "timeout", reply: async () => { throw new DOMException(badBody, "TimeoutError"); }, code: "AI_TIMEOUT", message: "AI_TIMEOUT" },
  { label: "invalid JSON", reply: async () => new Response(badBody), code: "AI_INVALID_OUTPUT", message: "AI_INVALID_OUTPUT" },
  { label: "no candidate", reply: async () => Response.json({ candidates: [] }), code: "AI_INVALID_OUTPUT", message: "AI_INVALID_OUTPUT" },
  {
    label: "invalid classification", reply: async () => Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ category: apiKey, confidence: 1 }) }] } }],
    }), code: "AI_INVALID_OUTPUT", message: "AI_INVALID_OUTPUT",
  },
];

test.each(geminiFailures)("Gemini sanitizes $label", async ({ reply, code, message }) => {
  const transport = vi.fn<typeof fetch>(reply);
  const error: unknown = await createGeminiClassifier({ apiKey, model }, transport).classify(input).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(ClassifierError);
  expect(error).toMatchObject({ code, message });
  expect(String(error) + JSON.stringify(error)).not.toContain(apiKey);
  expect(String(error) + JSON.stringify(error)).not.toContain(input.content);
});

test("factory chooses local or Gemini and refuses a missing local model", () => {
  const base = { OLLAMA_BASE_URL: local.baseUrl };
  const transport = vi.fn<typeof fetch>();
  expect(createClassifier({ ...base, AI_PROVIDER: "local", OLLAMA_MODEL: local.model }, transport).name).toBe("local");
  expect(createClassifier({ ...base, AI_PROVIDER: "gemini", GEMINI_MODEL: model, GEMINI_API_KEY: apiKey }, transport).name)
    .toBe("gemini");
  expect(() => createClassifier({ ...base, AI_PROVIDER: "local" }, transport)).toThrow(
    expect.objectContaining({ code: "AI_NOT_CONFIGURED" }),
  );
});

test("Ollama sends think true when enabled and keeps nonstreaming JSON", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ response: JSON.stringify(result) }));
  await createOllamaClassifier({ ...local, think: true }, transport).classify(input);
  expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toMatchObject({
    format: "json", stream: false, think: true,
  });
});

test.each([
  ["on", true], ["off", false],
] as const)("factory passes Ollama reasoning %s to the request", async (setting, think) => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ response: JSON.stringify(result) }));
  const classifier = createClassifier({
    AI_PROVIDER: "local", OLLAMA_BASE_URL: local.baseUrl, OLLAMA_MODEL: local.model, OLLAMA_THINK: setting,
  }, transport);
  await classifier.classify(input);
  expect(JSON.parse(String(transport.mock.calls[0][1]?.body))).toMatchObject({ think });
});

test.each(["local", "gemini"] as const)("observes %s parsed model fields before validation", async (AI_PROVIDER) => {
  const raw = { category: "general", confidence: "0.5" };
  const text = JSON.stringify(raw);
  const body = AI_PROVIDER === "local"
    ? { response: text }
    : { candidates: [{ content: { parts: [{ text }] } }] };
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
  const onParsed = vi.fn();
  const classifier = createClassifier({
    AI_PROVIDER, OLLAMA_BASE_URL: local.baseUrl, OLLAMA_MODEL: local.model, GEMINI_MODEL: model, GEMINI_API_KEY: apiKey,
  }, transport, onParsed);
  await expect(classifier.classify(input)).rejects.toMatchObject({ code: "AI_INVALID_OUTPUT" });
  expect(onParsed).toHaveBeenCalledExactlyOnceWith(raw);
});
