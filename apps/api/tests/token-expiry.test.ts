import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { createApp } from "../src/app.js";
import { tokenExpiryStatus } from "../src/modules/accounts/token-expiry.js";
import { hashSessionToken } from "../src/modules/auth/session-token.js";

const dayMs = 86_400_000;
const now = new Date("2026-12-10T00:00:00Z");

test.each([
  [0, 7, "ok"],
  [4, 3, "ok"],
  [5, 2, "soon"],
  [6, 1, "soon"],
  [7, 0, "expired"],
  [10, 0, "expired"],
] as const)("reports age %i as %i days remaining (%s)", (age, daysRemaining, state) => {
  const credentialCreatedAt = new Date(now.getTime() - age * dayMs);
  expect(tokenExpiryStatus({ credentialCreatedAt, now })).toEqual({ daysIssued: age, daysRemaining, state });
});

test("keeps the last partial day until the seven-day expiry boundary", () => {
  const credentialCreatedAt = new Date(now.getTime() - 7 * dayMs + 1);
  expect(tokenExpiryStatus({ credentialCreatedAt, now })).toEqual({ daysIssued: 6, daysRemaining: 1, state: "soon" });
});

const app = createApp();
const server = createServer(app);
const userIds: string[] = [];
const localFetch = globalThis.fetch;

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await prisma.$disconnect();
});

async function owner() {
  const email = `token-status-${randomUUID()}@example.test`;
  const { id: userId } = await prisma.user.create({ data: { email } });
  userIds.push(userId);
  const token = randomUUID();
  await prisma.session.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  return { userId, cookie: `clarion_session=${token}` };
}

async function account(userId: string, provider: "gmail" | "chat", credentialCreatedAt?: Date) {
  return prisma.connectedAccount.create({
    data: {
      userId, provider, email: "fixture-private@example.test", externalAccountId: `subject-${randomUUID()}`,
      grantedScopes: ["https://example.test/private-scope"],
      ...(credentialCreatedAt ? { credential: { create: {
        createdAt: credentialCreatedAt, encryptedRefreshToken: "fixture-private-ciphertext",
      } } } : {}),
    },
  });
}

async function request(cookie?: string) {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP server address");
  const response = await localFetch(`http://127.0.0.1:${address.port}/api/v1/accounts/token-status`, {
    headers: cookie ? { cookie } : undefined,
  });
  return { status: response.status, body: await response.json(), cacheControl: response.headers.get("cache-control") };
}

test("requires a session to read token status", async () => {
  expect(await request()).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
});

test("returns only token status fields for the owner's Gmail and Chat connections and logs no personal data", async () => {
  const { userId, cookie } = await owner();
  const other = await owner();
  const recent = new Date(Date.now() - 60_000);
  const gmail = await account(userId, "gmail", new Date(recent.getTime() - 6 * dayMs));
  const chat = await account(userId, "chat", recent);
  const hidden = await account(other.userId, "gmail", new Date(recent.getTime() - 8 * dayMs));
  const network = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", network);
  const info = vi.spyOn(app.locals.logger, "info");
  const warn = vi.spyOn(app.locals.logger, "warn");
  const error = vi.spyOn(app.locals.logger, "error");

  const result = await request(cookie);
  expect(result).toEqual({ status: 200, cacheControl: "no-store", body: { accounts: [
    { provider: "gmail", status: "active", daysIssued: 6, daysRemaining: 1, state: "soon" },
    { provider: "chat", status: "active", daysIssued: 0, daysRemaining: 7, state: "ok" },
  ] } });
  expect(info).toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  const output = JSON.stringify([result.body, info.mock.calls, warn.mock.calls, error.mock.calls]);
  for (const value of [userId, gmail.id, chat.id, hidden.id, gmail.email, gmail.externalAccountId,
    chat.externalAccountId, hidden.externalAccountId, "private-scope", "fixture-private-ciphertext"]) {
    expect(output).not.toContain(value);
  }
});

test("uses an unknown state and null day counts when a credential is absent", async () => {
  const { userId, cookie } = await owner();
  await account(userId, "chat");
  expect(await request(cookie)).toMatchObject({ status: 200, body: { accounts: [
    { provider: "chat", status: "active", daysIssued: null, daysRemaining: null, state: "unknown" },
  ] } });
});
