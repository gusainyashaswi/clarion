import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildExtractionPrompt, createExtractor, parseExtraction, type ExtractionInput } from "../src/index.js";

const link = "https://example.test/register";
const input: ExtractionInput = {
  kind: "event", sender: "fixture@example.test", subject: "Invitation", content: "Join us tomorrow.",
  knownUrls: [link], referenceTimeIso: "2038-05-17T17:30:00.000+05:30",
};
const raw = { status: "extracted", fields: { name: "Fixture event", startLocal: "2038-05-18T09:00", registrationUrl: link } };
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
    input.referenceTimeIso, "untrusted data", "only from knownUrls", "without an explicit or resolvable date with NO_DATE",
    "Unstated fields must be null", "Do not convert to UTC", "Do not add an offset", "NO_TIME", "registrationDeadlineLocal",
  ]) {
    expect(prompt).toContain(phrase);
  }
  expect(buildExtractionPrompt({ ...input, kind: "opportunity" })).toContain("applicationDeadlineLocal");
});

test("fills unstated fields with null and accepts a valid local time and known link", () => {
  expect(parseExtraction(raw, "event", [link])).toEqual({
    status: "extracted",
    fields: { ...raw.fields, organizer: null, endLocal: null, timezoneName: null, location: null, registrationDeadlineLocal: null },
  });
  expect(parseExtraction({ status: "skipped", skipReason: "NO_DATE" }, "event"))
    .toEqual({ status: "skipped", skipReason: "NO_DATE" });
  expect(parseExtraction({ status: "extracted", fields: { name: "Internship" } }, "opportunity"))
    .toEqual({ status: "extracted", fields: {
      name: "Internship", organizer: null, timezoneName: null, registrationUrl: null, applicationDeadlineLocal: null, applicationDeadlineDate: null,
    } });
});

test.each([
  ["missing name", { ...raw, fields: { ...raw.fields, name: undefined } }],
  ["unknown URL", { ...raw, fields: { ...raw.fields, registrationUrl: "https://example.test/unknown" } }],
  ["invalid date", { ...raw, fields: { ...raw.fields, startLocal: "2038-02-30T09:00" } }],
  ["seconds", { ...raw, fields: { ...raw.fields, startLocal: "2038-05-18T09:00:00" } }],
  ["Z suffix", { ...raw, fields: { ...raw.fields, startLocal: "2038-05-18T09:00Z" } }],
  ["positive offset", { ...raw, fields: { ...raw.fields, startLocal: "2038-05-18T09:00+05:30" } }],
  ["negative offset", { ...raw, fields: { ...raw.fields, startLocal: "2038-05-18T09:00-04:00" } }],
  ["date-only value", { ...raw, fields: { ...raw.fields, startLocal: "2038-05-18" } }],
  ["missing event date", { ...raw, fields: { ...raw.fields, startLocal: null } }],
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

test("opportunity prompt separates date-only and timed deadlines", () => {
  const prompt = buildExtractionPrompt({ ...input, kind: "opportunity" });
  expect(prompt).toContain("When the message gives a day but no time, set applicationDeadlineDate");
  expect(prompt).toContain("Set exactly one deadline field");
  expect(prompt).toContain("Do not convert either deadline to UTC or add an offset");
});

test("parses a date-only opportunity deadline as a calendar date", () => {
  expect(parseExtraction({
    status: "extracted", fields: { name: "Fixture", applicationDeadlineDate: "2026-11-27" },
  }, "opportunity")).toMatchObject({
    status: "extracted", fields: { applicationDeadlineLocal: null, applicationDeadlineDate: "2026-11-27" },
  });
});

test.each([
  ["both deadline fields", { applicationDeadlineLocal: "2026-11-27T17:00", applicationDeadlineDate: "2026-11-27" }],
  ["date in local field", { applicationDeadlineLocal: "2026-11-27" }],
  ["February 30", { applicationDeadlineDate: "2026-02-30" }],
  ["month 13", { applicationDeadlineDate: "2026-13-01" }],
  ["Zulu suffix", { applicationDeadlineLocal: "2026-11-27T17:00Z" }],
  ["offset", { applicationDeadlineLocal: "2026-11-27T17:00+05:30" }],
  ["unlisted registration URL", { registrationUrl: "https://example.test/unlisted" }],
])("rejects opportunity output with %s", (_case, fields) => {
  expect(() => parseExtraction({ status: "extracted", fields: { name: "Fixture", ...fields } }, "opportunity", [link]))
    .toThrow(expect.objectContaining({ code: "AI_INVALID_OUTPUT" }));
});
