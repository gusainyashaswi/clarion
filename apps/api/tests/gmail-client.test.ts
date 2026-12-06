import { beforeEach, expect, test, vi } from "vitest";
import {
  getMessage, gmailBackoffMs, gmailRequest, listMessageIds,
} from "../src/modules/gmail/gmail-client.js";

const { logLines } = vi.hoisted(() => ({ logLines: [] as string[] }));
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return {
    ...shared,
    createLogger: (options?: Parameters<typeof shared.createLogger>[0]) =>
      shared.createLogger({ ...options, level: "warn" }, { write: (line) => logLines.push(line) }),
  };
});

beforeEach(() => { logLines.length = 0; });

const accessToken = "fixture-access-token";
const listInput = { accessToken, afterEpochSeconds: 1_388_552_400, maxResults: 50 };

function mockFetch(...responses: Response[]) {
  const fetchImpl = vi.fn<typeof fetch>();
  for (const response of responses) {
    fetchImpl.mockResolvedValueOnce(response);
  }
  return fetchImpl;
}

function request(
  fetchImpl: typeof fetch,
  sleep = vi.fn<(milliseconds: number) => Promise<void>>().mockResolvedValue(undefined),
) {
  return {
    sleep,
    result: gmailRequest({ accessToken, query: new URLSearchParams() }, fetchImpl, sleep),
  };
}

test("builds the epoch query and paging parameters for the current user", async () => {
  const fetchImpl = mockFetch(Response.json({}));
  await listMessageIds({ ...listInput, pageToken: "page+2" }, fetchImpl);

  const [input, init] = fetchImpl.mock.calls[0];
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    q: "after:1388552400", maxResults: "50", pageToken: "page+2",
  });
  expect(new Headers(init?.headers).get("authorization") === `Bearer ${accessToken}`).toBe(true);
  expect(url.href.includes(accessToken)).toBe(false);
});

test("maps returned message IDs and preserves the next page token", async () => {
  const fetchImpl = mockFetch(Response.json({
    messages: [{ id: "one", threadId: "a" }, { id: "two", threadId: "b" }],
    nextPageToken: "next",
    resultSizeEstimate: 2,
  }));
  await expect(listMessageIds(listInput, fetchImpl)).resolves.toEqual({
    ids: ["one", "two"], nextPageToken: "next",
  });
});

test("gets the parsed message in full format", async () => {
  const raw = { id: "message-id", threadId: "thread-id", payload: { mimeType: "text/plain" } };
  const fetchImpl = mockFetch(Response.json(raw));
  await expect(getMessage({ accessToken, messageId: raw.id }, fetchImpl)).resolves.toEqual(raw);
  const url = new URL(String(fetchImpl.mock.calls[0][0]));
  expect(url.pathname).toBe("/gmail/v1/users/me/messages/message-id");
  expect(url.searchParams.get("format")).toBe("full");
});

test("backs off once after a 429 and returns the successful response", async () => {
  const fetchImpl = mockFetch(new Response(null, { status: 429 }), Response.json({ messages: [] }));
  const { result, sleep } = request(fetchImpl);
  await expect(result).resolves.toEqual({ messages: [] });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(sleep).toHaveBeenCalledTimes(1);
  const [[milliseconds]] = sleep.mock.calls;
  expect(milliseconds).toBeGreaterThanOrEqual(1000);
  expect(milliseconds).toBeLessThan(2000);
});

test("stops after four attempts on repeated server errors", async () => {
  const fetchImpl = mockFetch(...Array.from({ length: 4 }, () =>
    new Response("private fixture", { status: 503 })));
  const { result, sleep } = request(fetchImpl);
  await expect(result).rejects.toMatchObject({
    code: "GMAIL_REQUEST_FAILED", statusCode: 502, expose: false, message: "Gmail HTTP 503",
  });
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  expect(sleep).toHaveBeenCalledTimes(3);
});

test("does not retry or expose an unauthorized response", async () => {
  const fetchImpl = mockFetch(new Response(accessToken, { status: 401 }));
  const { result, sleep } = request(fetchImpl);
  await expect(result).rejects.toMatchObject({
    code: "GMAIL_UNAUTHORIZED", statusCode: 401, expose: false, message: "Gmail HTTP 401",
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();
});

test("does not retry a 400 response", async () => {
  const fetchImpl = mockFetch(new Response("private fixture", { status: 400 }));
  const { result, sleep } = request(fetchImpl);
  await expect(result).rejects.toMatchObject({
    code: "GMAIL_REQUEST_FAILED", statusCode: 502, expose: false, message: "Gmail HTTP 400",
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(sleep).not.toHaveBeenCalled();
});

test.each(["7", "date"])("respects Retry-After (%s) over backoff", async (value) => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-12-06T01:00:00Z"));
    const retryAfter = value === "date" ? "Sun, 06 Dec 2026 01:00:07 GMT" : value;
    const fetchImpl = mockFetch(
      new Response(null, { status: 503, headers: { "retry-after": retryAfter } }), Response.json({}),
    );
    const { result, sleep } = request(fetchImpl);
    await expect(result).resolves.toEqual({});
    expect(sleep).toHaveBeenCalledExactlyOnceWith(7000);
  } finally {
    vi.useRealTimers();
  }
});

test("increases the jittered backoff up to the maximum cap", () => {
  const values = Array.from({ length: 12 }, (_, index) => gmailBackoffMs(index + 1));
  expect(values[0]).toBeGreaterThanOrEqual(1000);
  expect(values[0]).toBeLessThan(values[1]);
  expect(values[1]).toBeLessThan(values[2]);
  expect(values.every((delay, index) => delay <= 32_000 && (index === 0 || delay >= values[index - 1])))
    .toBe(true);
  expect(values.at(-1)).toBe(32_000);
});

test("logs only HTTP status and the first safe Gmail reason for a terminal 403", async () => {
  const privateValue = "private-fixture-body";
  const fetchImpl = mockFetch(Response.json({
    error: { message: privateValue, errors: [{ reason: "userRateLimitExceeded", message: privateValue }] },
  }, { status: 403 }));
  const result = getMessage({ accessToken, messageId: "private-message-id" }, fetchImpl);
  await expect(result).rejects.toMatchObject({ code: "GMAIL_REQUEST_FAILED", message: "Gmail HTTP 403" });
  const error = await result.catch((failure: Error) => failure);
  expect(Object.getOwnPropertyDescriptor(error, "gmailFailure")).toMatchObject({
    enumerable: false, value: { status: 403, reason: "userRateLimitExceeded" },
  });
  expect(logLines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({
    level: 40, event: "gmail_request_failed", status: 403, reason: "userRateLimitExceeded",
  })]);
  for (const secret of [accessToken, privateValue, "private-message-id", "https://", "format=full"]) {
    expect(logLines[0].includes(secret)).toBe(false);
  }
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test("logs a non-JSON 404 without a reason", async () => {
  const { result } = request(mockFetch(new Response("private response", { status: 404 })));
  await expect(result).rejects.toMatchObject({ code: "GMAIL_REQUEST_FAILED", message: "Gmail HTTP 404" });
  expect(logLines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({
    level: 40, event: "gmail_request_failed", status: 404,
  })]);
  expect(JSON.parse(logLines[0])).not.toHaveProperty("reason");
  expect(logLines[0].includes("private response")).toBe(false);
});

test("logs a single warning when 503 retries are exhausted", async () => {
  const fetchImpl = mockFetch(...Array.from({ length: 4 }, () =>
    Response.json({ error: { errors: [{ reason: "backendError" }] } }, { status: 503 })));
  const { result, sleep } = request(fetchImpl);
  await expect(result).rejects.toMatchObject({ code: "GMAIL_REQUEST_FAILED" });
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  expect(sleep).toHaveBeenCalledTimes(3);
  expect(logLines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({
    level: 40, event: "gmail_request_failed", status: 503, reason: "backendError",
  })]);
});

test("omits unrecognized or oversized reason strings", async () => {
  for (const reason of [accessToken, "x".repeat(65)]) {
    const { result } = request(mockFetch(Response.json({ error: { errors: [{ reason }] } }, { status: 403 })));
    await expect(result).rejects.toMatchObject({ code: "GMAIL_REQUEST_FAILED" });
  }
  expect(logLines).toHaveLength(2);
  for (const line of logLines) {
    expect(JSON.parse(line)).not.toHaveProperty("reason");
  }
});
