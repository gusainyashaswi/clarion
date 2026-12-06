import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildExtractionPrompt, createExtractor, parseExtraction, type ExtractionInput } from "../src/index.js";

const link = "https://example.test/register";
const input: ExtractionInput = {
  kind: "event", sender: "fixture@example.test", subject: "Invitation", content: "Join us tomorrow.",
  knownUrls: [link], referenceTimeIso: "2038-05-17T12:00:00.000Z",
};
const raw = { status: "extracted", fields: { name: "Fixture event", startsAt: "2038-05-18T09:00:00-04:00", registrationUrl: link } };
const network = vi.fn<typeof fetch>();
beforeEach(() => {
  network.mockReset().mockRejectedValue(new Error("Unexpected global fetch"));
  vi.stubGlobal("fetch", network);
});
afterEach(() => {
  expect(network).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

test("prompt grounds relative dates, treats email as untrusted and limits dates and links", () => {
  const prompt = buildExtractionPrompt(input);
  for (const phrase of [
    input.referenceTimeIso, "untrusted data", "only from knownUrls", "without an explicit date with NO_DATE",
    "Unstated fields must be null", "registrationDeadline",
  ]) {
    expect(prompt).toContain(phrase);
  }
  expect(buildExtractionPrompt({ ...input, kind: "opportunity" })).toContain("applicationDeadline");
});

test("fills unstated fields with null and accepts a valid explicitly offset date and known link", () => {
  expect(parseExtraction(raw, "event", [link])).toEqual({
    status: "extracted",
    fields: { ...raw.fields, organizer: null, endsAt: null, timezoneName: null, location: null, registrationDeadline: null },
  });
  expect(parseExtraction({ status: "skipped", skipReason: "NO_DATE" }, "event"))
    .toEqual({ status: "skipped", skipReason: "NO_DATE" });
  expect(parseExtraction({ status: "extracted", fields: { name: "Internship" } }, "opportunity"))
    .toEqual({ status: "extracted", fields: {
      name: "Internship", organizer: null, timezoneName: null, registrationUrl: null, applicationDeadline: null,
    } });
});

test.each([
  ["missing name", { ...raw, fields: { ...raw.fields, name: undefined } }],
  ["unknown URL", { ...raw, fields: { ...raw.fields, registrationUrl: "https://example.test/unknown" } }],
  ["invalid date", { ...raw, fields: { ...raw.fields, startsAt: "2038-02-30T09:00:00Z" } }],
  ["missing offset", { ...raw, fields: { ...raw.fields, startsAt: "2038-05-18T09:00:00" } }],
  ["missing event date", { ...raw, fields: { ...raw.fields, startsAt: null } }],
])("rejects %s with a safe error code", (_name, value) => {
  expect(() => parseExtraction(value, "event", [link])).toThrow(expect.objectContaining({ code: "AI_INVALID_OUTPUT" }));
});

test("Gemini extraction uses the normal request transport and validates returned fields", async () => {
  const text = JSON.stringify(raw);
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    candidates: [{ content: { parts: [{ text }] } }],
  }));
  const extractor = createExtractor({
    AI_PROVIDER: "gemini", GEMINI_MODEL: "fixture", GEMINI_API_KEY: "fixture-secret", OLLAMA_BASE_URL: "http://localhost:11434",
  }, fetchImpl);
  await expect(extractor.extract(input)).resolves.toEqual(parseExtraction(raw, "event", [link]));
  const [url, request] = fetchImpl.mock.calls[0];
  expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/models/fixture:generateContent");
  expect(new Headers(request?.headers).get("x-goog-api-key")).toBe("fixture-secret");
  expect(request?.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(String(request?.body))).toMatchObject({
    generationConfig: { responseMimeType: "application/json" },
    contents: [{ parts: [{ text: buildExtractionPrompt(input) }] }],
  });
});

test("Ollama extraction runs in JSON mode with thinking and streaming off by default", async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ response: JSON.stringify(raw) }));
  const extractor = createExtractor({
    AI_PROVIDER: "local", OLLAMA_MODEL: "fixture", OLLAMA_BASE_URL: "http://localhost:11434",
  }, fetchImpl);
  await expect(extractor.extract(input)).resolves.toEqual(parseExtraction(raw, "event", [link]));
  const [, request] = fetchImpl.mock.calls[0];
  expect(JSON.parse(String(request?.body))).toEqual({
    model: "fixture", format: "json", think: false, stream: false, prompt: buildExtractionPrompt(input),
  });
});
