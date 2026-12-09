import { randomUUID } from "node:crypto";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import { listSpaceMessages, readEnabledChatSpace } from "../src/modules/chat/chat-messages.js";
import { normalizeChatMessage } from "../src/modules/chat/chat-normalize.js";
import { runChatSync } from "../src/modules/chat/chat-sync.js";

const logs = vi.hoisted(() => [] as string[]);
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return { ...shared, createLogger: () => shared.createLogger({ level: "info" }, { write: (line) => logs.push(line) }) };
});

const userIds: string[] = [];
const spaceName = "spaces/fixture";
const spaceDisplayName = "Private fixture space";
const senderId = "users/fixture-private-sender";
const text = "<b>Fixture private message</b> and *bold*";
const date = "2026-12-06T17:00:00Z";

function message(suffix: string) {
  return {
    name: `${spaceName}/messages/${suffix}`, createTime: date, sender: { name: senderId }, text,
    attachment: [],
  };
}

async function connected(enabled = true) {
  const email = `chat-sync-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  userIds.push(userId);
  const account = await prisma.connectedAccount.create({
    data: {
      userId, provider: "chat", email, externalAccountId: randomUUID(), grantedScopes: [],
      credential: { create: {
        encryptedRefreshToken: encryptToken("fixture-refresh", Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64")),
      } },
      chatSpaceSelections: { create: { externalSpaceId: spaceName, displayName: spaceDisplayName, enabled } },
    },
    include: { chatSpaceSelections: true },
  });
  return { userId, accountId: account.id, selectionId: account.chatSpaceSelections[0].id };
}

function chatFetch(spaceType = "SPACE") {
  return vi.fn<typeof fetch>()
    .mockRejectedValue(new Error("Unexpected outbound request"))
    .mockResolvedValueOnce(Response.json({ access_token: "fixture-access", expires_in: 3600 }))
    .mockResolvedValueOnce(Response.json({ name: spaceName, spaceType }));
}

afterEach(async () => {
  logs.length = 0;
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});
afterAll(() => prisma.$disconnect());

test("lists both pages, caps page size, and excludes system messages", async () => {
  const first = message("first");
  const second = message("second");
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      messages: [{ ...first, type: "USER_MESSAGE" }, { type: "SYSTEM_MESSAGE" }], nextPageToken: "next",
    }))
    .mockResolvedValueOnce(Response.json({ messages: [second] }));
  await expect(listSpaceMessages({ accessToken: "fixture", spaceName, pageSize: 150 }, fetcher))
    .resolves.toEqual([first, second]);
  const urls = fetcher.mock.calls.map(([url]) => new URL(String(url)));
  expect(urls.map((url) => url.pathname)).toEqual([0, 1].map(() => "/v1/spaces/fixture/messages"));
  expect(urls.map((url) => url.searchParams.get("pageSize"))).toEqual(["100", "100"]);
  expect(urls.map((url) => url.searchParams.get("pageToken"))).toEqual([null, "next"]);
});

test("never lists messages in a stored selection that resolves to a direct message", async () => {
  const fixture = await connected();
  const fetcher = chatFetch("DIRECT_MESSAGE");
  await expect(readEnabledChatSpace(fixture, fetcher)).rejects.toMatchObject({ code: "CHAT_SPACE_INELIGIBLE" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(new URL(String(fetcher.mock.calls[1][0])).pathname).toBe("/v1/spaces/fixture");
});

test("never reads a disabled selection", async () => {
  const fixture = await connected(false);
  const fetcher = vi.fn<typeof fetch>();
  await expect(readEnabledChatSpace(fixture, fetcher)).rejects.toMatchObject({ code: "CHAT_SPACE_SELECTION_REQUIRED" });
  expect(fetcher).not.toHaveBeenCalled();
});

test("normalizes Chat text and unresolved senders with only the allowed metadata", () => {
  const raw = message("first");
  const result = normalizeChatMessage(raw, { connectedAccountId: "account", spaceSelectionId: "selection" });
  expect(result).toMatchObject({
    source: "google_chat", externalId: raw.name, conversationId: raw.name,
    sender: senderId, recipients: [], subject: null, content: "Fixture private message and bold",
    timestamp: new Date(date),
  });
  expect(result.metadata).toEqual({ spaceSelectionId: "selection", unresolvedSender: true });
});

test("keeps a supplied sender email and thread name and maps attachment metadata", () => {
  const raw = {
    ...message("first"), sender: { name: senderId, email: "fixture@example.test" },
    thread: { name: `${spaceName}/threads/fixture` },
    attachment: [{ name: "attachment/fixture", contentName: "fixture.pdf", contentType: "application/pdf" }],
  };
  const result = normalizeChatMessage(raw, { connectedAccountId: "account", spaceSelectionId: "selection" });
  expect(result).toMatchObject({
    sender: "fixture@example.test", conversationId: raw.thread.name,
    attachments: [{ filename: "fixture.pdf", mimeType: "application/pdf", sizeBytes: null, attachmentId: "attachment/fixture" }],
    metadata: { spaceSelectionId: "selection", unresolvedSender: false },
  });
});

test("stores one owner-scoped message across two runs and logs only status and counts", async () => {
  const { userId, accountId, selectionId } = await connected();
  const raw = {
    ...message("first"),
    attachment: [{ name: "attachment/fixture", contentName: "fixture.pdf", contentType: "application/pdf" }],
  };
  for (const messagesStored of [1, 0]) {
    const fetcher = chatFetch().mockResolvedValueOnce(Response.json({ messages: [raw] }));
    await expect(runChatSync({ userId, now: new Date() }, fetcher))
      .resolves.toEqual({ status: "succeeded", messagesFetched: 1, messagesStored });
    expect(fetcher).toHaveBeenCalledTimes(3);
  }
  const rows = await prisma.message.findMany({
    where: { userId }, include: { source: true, sourceSpace: true, attachments: true },
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    userId, externalId: raw.name, sender: senderId, subject: null,
    source: { userId, provider: "google_chat" }, sourceSpace: { externalSpaceId: spaceName },
    attachments: [{ filename: "fixture.pdf", mimeType: "application/pdf" }],
    metadata: { spaceSelectionId: selectionId, unresolvedSender: true },
  });
  expect((await prisma.connectedAccount.findUniqueOrThrow({ where: { id: accountId } })).sourceId).toBe(rows[0].sourceId);
  expect(await prisma.syncRun.count({ where: { connectedAccountId: accountId, trigger: "manual", status: "succeeded" } })).toBe(2);
  expect(logs).toHaveLength(2);
  for (const line of logs) {
    const { level, time, pid, hostname, msg, ...fields } = JSON.parse(line);
    expect(fields).toEqual({ status: "succeeded", messagesFetched: 1, messagesStored: expect.any(Number) });
    for (const value of [text, senderId, spaceDisplayName, spaceName, "Fixture private message", raw.name, "fixture-access", "fixture-refresh"]) {
      expect(line).not.toContain(value);
    }
  }
});

test("rolls back the batch and its source if an attachment write fails", async () => {
  const { userId, accountId } = await connected();
  const malformed = {
    ...message("second"),
    attachment: [{ name: "attachment/fixture", contentName: "fixture\u0000file", contentType: "application/pdf" }],
  };
  const fetcher = chatFetch().mockResolvedValueOnce(Response.json({ messages: [message("first"), malformed] }));
  await expect(runChatSync({ userId, now: new Date() }, fetcher)).rejects.toMatchObject({ code: "CHAT_SYNC_FAILED" });
  expect(await prisma.message.count({ where: { userId } })).toBe(0);
  expect(await prisma.source.count({ where: { userId } })).toBe(0);
  expect(await prisma.syncRun.findFirstOrThrow({ where: { connectedAccountId: accountId } })).toMatchObject({
    trigger: "manual", status: "failed", messagesFetched: 2, messagesStored: 0,
  });
});
