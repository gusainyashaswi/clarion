import { createLogger } from "@clarion/shared";
import { setTimeout as sleep } from "node:timers/promises";
import { AppError } from "../../errors/app-error.js";

const gmailBaseUrl = "https://gmail.googleapis.com/gmail/v1/users/me/";
const maxAttempts = 4;
const maximumBackoffMs = 32_000;

export interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMessagePart[];
}

export interface GmailMessage {
  id: string;
  threadId: string;
  internalDate?: string;
  labelIds?: string[];
  snippet?: string;
  payload?: GmailMessagePart;
}

interface GmailMessageList {
  messages?: { id: string }[];
  nextPageToken?: string;
}

export function gmailBackoffMs(attempt: number): number {
  const base = 1000 * 2 ** (attempt - 1);
  return Math.min(maximumBackoffMs, base + Math.floor(Math.random() * 1000));
}

function retryAfterMs(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }

  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  if (!Number.isFinite(delay)) {
    return undefined;
  }
  return Math.max(0, delay);
}

function requestFailed(status?: number): AppError {
  const message = status === undefined ? "Gmail request failed" : `Gmail HTTP ${status}`;
  return new AppError(message, 502, "GMAIL_REQUEST_FAILED", false);
}

// Keep machine-readable Google reasons only. A short provider string can still
// contain an identifier or secret if treated as free-form text.
const safeReasons = new Set([
  "accessNotConfigured", "authError", "backendError", "badRequest",
  "conditionNotMet", "dailyLimitExceeded", "domainPolicy", "failedPrecondition",
  "forbidden", "insufficientPermissions", "invalid", "invalidArgument",
  "notFound", "quotaExceeded", "rateLimitExceeded", "required",
  "resourceExhausted", "userRateLimitExceeded",
]);

async function logFailure(response: Response, error: AppError): Promise<AppError> {
  let reason: string | undefined;
  try {
    const body: { error?: { errors?: { reason?: unknown }[] } } = await response.json();
    const candidate = body?.error?.errors?.[0]?.reason;
    if (typeof candidate === "string" && candidate.length <= 64 && safeReasons.has(candidate)) {
      reason = candidate;
    }
  } catch {
    // Non-JSON and unreadable responses are logged by status alone.
  }

  const details = reason === undefined ? { status: response.status } : { status: response.status, reason };
  createLogger({ name: "api" }).warn({ event: "gmail_request_failed", ...details });
  Object.defineProperty(error, "gmailFailure", { value: details, enumerable: false });
  return error;
}

/** Internal request helper. Its delay can be replaced in retry tests. */
export async function gmailRequest<T>(
  { accessToken, messageId, query }: { accessToken: string; messageId?: string; query: URLSearchParams },
  fetchImpl: typeof fetch = globalThis.fetch,
  delay: (milliseconds: number) => Promise<void> = sleep,
): Promise<T> {
  const endpoint = messageId === undefined ? "messages" : `messages/${encodeURIComponent(messageId)}`;
  const url = new URL(endpoint, gmailBaseUrl);
  url.search = query.toString();

  for (let attempt = 1; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { authorization: `Bearer ${accessToken}` },
        redirect: "error",
      });
    } catch {
      throw requestFailed();
    }

    if (response.ok) {
      try {
        return await response.json() as T;
      } catch {
        throw requestFailed(response.status);
      }
    }

    if (response.status === 401) {
      throw await logFailure(response, new AppError("Gmail HTTP 401", 401, "GMAIL_UNAUTHORIZED", false));
    }

    const retryable = response.status === 429 || (response.status >= 500 && response.status < 600);
    if (!retryable || attempt === maxAttempts) {
      throw await logFailure(response, requestFailed(response.status));
    }

    await response.body?.cancel().catch(() => undefined);
    await delay(retryAfterMs(response.headers.get("Retry-After")) ?? gmailBackoffMs(attempt));
  }
}

export async function listMessageIds(
  { accessToken, afterEpochSeconds, pageToken, maxResults }: {
    accessToken: string;
    afterEpochSeconds: number;
    pageToken?: string;
    maxResults: number;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
) {
  const query = new URLSearchParams({
    q: `after:${afterEpochSeconds}`,
    maxResults: String(maxResults),
  });
  if (pageToken !== undefined) {
    query.set("pageToken", pageToken);
  }

  const response = await gmailRequest<GmailMessageList>({ accessToken, query }, fetchImpl);
  return { ids: response.messages?.map(({ id }) => id) ?? [], nextPageToken: response.nextPageToken };
}

export async function getMessage(
  { accessToken, messageId }: { accessToken: string; messageId: string },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<GmailMessage> {
  return gmailRequest({ accessToken, messageId, query: new URLSearchParams({ format: "full" }) }, fetchImpl);
}
