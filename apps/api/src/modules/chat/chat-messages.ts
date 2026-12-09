import { loadEnv } from "@clarion/shared";
import { z } from "zod";
import { AppError } from "../../errors/app-error.js";
import { refreshAccessToken } from "../accounts/google-oauth.js";
import { decryptToken } from "../accounts/token-crypto.js";

const spaceNamePattern = /^spaces\/[A-Za-z0-9_-]+$/;
const pageSchema = z.object({
  messages: z.array(z.object({ type: z.string().optional() }).passthrough()).default([]),
  nextPageToken: z.string().optional(),
});
const messageSchema = z.object({
  name: z.string().min(1),
  createTime: z.iso.datetime({ offset: true }),
  sender: z.object({ name: z.string().min(1), email: z.email().optional() }),
  text: z.string().default(""),
  thread: z.object({ name: z.string().min(1) }).optional(),
  attachment: z.array(z.object({
    name: z.string().optional(),
    contentName: z.string().optional(),
    contentType: z.string().optional(),
  })).default([]),
});
const spaceSchema = z.object({ name: z.string(), spaceType: z.string() });
export type ChatMessage = z.infer<typeof messageSchema>;

async function readChatJson(url: URL, accessToken: string, fetchImpl: typeof fetch): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError("Google Chat request failed", 502, "CHAT_REQUEST_FAILED", true);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new AppError("Google Chat access denied", 403, "CHAT_UNAUTHORIZED", true);
    }
    throw new AppError("Google Chat request failed", 502, "CHAT_REQUEST_FAILED", true);
  }
  try {
    return await response.json();
  } catch {
    throw new AppError("Invalid Google Chat response", 502, "CHAT_RESPONSE_INVALID", true);
  }
}

function spaceUrl(spaceName: string, suffix = "") {
  if (!spaceNamePattern.test(spaceName)) {
    throw new AppError("Invalid Chat space selection", 409, "CHAT_SPACE_INVALID", true);
  }
  return new URL(`https://chat.googleapis.com/v1/${spaceName}${suffix}`);
}

export async function listSpaceMessages(
  { accessToken, spaceName, pageToken, pageSize }: {
    accessToken: string; spaceName: string; pageToken?: string; pageSize: number;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ChatMessage[]> {
  const url = spaceUrl(spaceName, "/messages");
  url.searchParams.set("pageSize", String(Math.max(1, Math.min(100, Math.trunc(pageSize) || 1))));
  const messages: ChatMessage[] = [];
  const seen = new Set<string>();
  do {
    if (pageToken) {
      if (seen.has(pageToken)) {
        throw new AppError("Google Chat pagination did not advance", 502, "CHAT_RESPONSE_INVALID", true);
      }
      seen.add(pageToken);
      url.searchParams.set("pageToken", pageToken);
    }
    const page = pageSchema.safeParse(await readChatJson(new URL(url), accessToken, fetchImpl));
    if (!page.success) {
      throw new AppError("Invalid Google Chat response", 502, "CHAT_RESPONSE_INVALID", true);
    }
    for (const raw of page.data.messages) {
      if (raw.type !== undefined && raw.type !== "USER" && raw.type !== "USER_MESSAGE") continue;
      const message = messageSchema.safeParse(raw);
      if (!message.success || !message.data.name.startsWith(`${spaceName}/messages/`)) {
        throw new AppError("Invalid Google Chat message", 502, "CHAT_RESPONSE_INVALID", true);
      }
      messages.push(message.data);
    }
    pageToken = page.data.nextPageToken;
  } while (pageToken);
  return messages;
}

export async function readEnabledChatSpace(
  { userId, accountId }: { userId: string; accountId: string },
  fetchImpl: typeof fetch = globalThis.fetch,
) {
  const { prisma } = await import("@clarion/database");
  const account = await prisma.connectedAccount.findUnique({
    where: { id: accountId, userId, provider: "chat", status: "active" },
    select: {
      credential: { select: { encryptedRefreshToken: true } },
      chatSpaceSelections: { where: { enabled: true }, take: 2, select: { id: true, externalSpaceId: true, displayName: true } },
    },
  });
  if (account?.chatSpaceSelections.length !== 1) {
    throw new AppError("Exactly one enabled Chat space is required", 409, "CHAT_SPACE_SELECTION_REQUIRED", true);
  }
  let refreshToken: string;
  try {
    refreshToken = decryptToken(
      account.credential?.encryptedRefreshToken ?? "",
      Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64"),
    );
  } catch {
    throw new AppError("Stored Chat credential could not be read", 500, "CREDENTIAL_UNREADABLE", false);
  }
  const { accessToken } = await refreshAccessToken(refreshToken, fetchImpl);
  const [selection] = account.chatSpaceSelections;
  const url = spaceUrl(selection.externalSpaceId);
  url.searchParams.set("fields", "name,spaceType");
  const space = spaceSchema.safeParse(await readChatJson(url, accessToken, fetchImpl));
  if (!space.success || space.data.name !== selection.externalSpaceId || space.data.spaceType !== "SPACE") {
    throw new AppError("Chat selection is not a named space", 409, "CHAT_SPACE_INELIGIBLE", true);
  }
  const messages = await listSpaceMessages({
    accessToken, spaceName: selection.externalSpaceId, pageSize: 100,
  }, fetchImpl);
  return { selection, messages };
}
