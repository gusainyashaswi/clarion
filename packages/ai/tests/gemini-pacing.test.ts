import { stderr } from "node:process";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createGeminiClassifier, createOllamaClassifier } from "../src/index.js";

const input = { sender: "fixture@example.test", subject: "Fixture", content: "private synthetic text" };
const config = { model: "gemini-fixture-model", apiKey: "fixture-private-api-key" };
const classification = { category: "event", confidence: 0.9 };

function setup(...replies: (() => Response)[]) {
  let time = 0;
  const starts: number[] = [];
  const sleep = vi.fn(async (milliseconds: number) => { time += milliseconds; });
  const fetchImpl = vi.fn<typeof fetch>(async () => {
    const reply = replies[starts.length];
    starts.push(time);
    if (!reply) {
      throw new Error("Unexpected fetch");
    }
    return reply();
  });
  const classifier = createGeminiClassifier(config, fetchImpl, undefined, { now: () => time, sleep });
  return { classifier, fetchImpl, sleep, starts };
}

function success() {
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(classification) }] } }] });
}

function tooManyRequests() {
  return new Response(config.apiKey, { status: 429 });
}

let log: ReturnType<typeof vi.spyOn>;
const globalFetch = vi.fn<typeof fetch>();

beforeEach(() => {
  globalFetch.mockReset().mockRejectedValue(new Error("Unexpected global fetch"));
  vi.stubGlobal("fetch", globalFetch);
  log = vi.spyOn(stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  expect(globalFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("paces concurrent classifications at least 5000 milliseconds apart", async () => {
  const { classifier, starts, sleep } = setup(success, success);
  await expect(Promise.all([classifier.classify(input), classifier.classify(input)]))
    .resolves.toEqual([classification, classification]);
  expect(starts).toEqual([0, 5000]);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(5000);
});

test("retries one 429 and uses the 20-second fallback when no retry hint is present", async () => {
  const { classifier, starts, fetchImpl, sleep } = setup(tooManyRequests, success);
  await expect(classifier.classify(input)).resolves.toEqual(classification);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(starts).toEqual([0, 20_000]);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(20_000);
  expect(log).toHaveBeenCalledExactlyOnceWith("gemini retry delaySource=fixed_backoff\n");
});

test("caps the Google RetryInfo body delay at 60 seconds", async () => {
  const { classifier, starts, sleep } = setup(() => Response.json({
    error: { details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "90s" }] },
  }, { status: 429 }), success);
  await expect(classifier.classify(input)).resolves.toEqual(classification);
  expect(starts).toEqual([0, 60_000]);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(60_000);
  expect(log).toHaveBeenCalledExactlyOnceWith("gemini retry delaySource=retry_info\n");
});

test("honors Retry-After while maintaining the minimum start interval", async () => {
  const { classifier, starts, sleep } = setup(() => new Response(null, {
    status: 429, headers: { "retry-after": "2" },
  }), success);
  await expect(classifier.classify(input)).resolves.toEqual(classification);
  expect(starts).toEqual([0, 5000]);
  expect(sleep.mock.calls).toEqual([[2000], [3000]]);
  expect(log).toHaveBeenCalledExactlyOnceWith("gemini retry delaySource=retry_after\n");
});

test("supports the HTTP-date form of Retry-After", async () => {
  const { classifier, starts, sleep } = setup(() => new Response(null, {
    status: 429, headers: { "retry-after": new Date(8000).toUTCString() },
  }), success);
  await expect(classifier.classify(input)).resolves.toEqual(classification);
  expect(starts).toEqual([0, 8000]);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(8000);
});

test("maps the fourth 429 to the original safe error and logs delay sources only", async () => {
  const { classifier, fetchImpl, sleep } = setup(...Array.from({ length: 4 }, () => tooManyRequests));
  const error = await classifier.classify(input).catch((failure: unknown) => failure);
  expect(error).toMatchObject({ code: "AI_REQUEST_FAILED", message: "429" });
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  expect(sleep.mock.calls).toEqual([[20_000], [20_000], [20_000]]);
  expect(log.mock.calls).toEqual(Array.from({ length: 3 }, () => ["gemini retry delaySource=fixed_backoff\n"]));
  const output = String(error) + JSON.stringify(error) + JSON.stringify(log.mock.calls);
  expect(output).not.toContain(config.apiKey);
  expect(output).not.toContain(input.content);
});

test.each([400, 403, 404, 500])("does not retry HTTP %i", async (status) => {
  const { classifier, fetchImpl, sleep } = setup(() => new Response(config.apiKey, { status }), success);
  await expect(classifier.classify(input)).rejects.toMatchObject({ code: "AI_REQUEST_FAILED", message: String(status) });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});

test("Ollama still sends one request without a pacing timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ response: JSON.stringify(classification) }));
    await expect(createOllamaClassifier({ baseUrl: "http://localhost:11434", model: "fixture" }, fetchImpl).classify(input))
      .resolves.toEqual(classification);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
