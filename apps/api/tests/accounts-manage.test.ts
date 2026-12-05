import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";
import { upsertGoogleAccount } from "../src/modules/accounts/accounts.repository.js";
import { getFreshAccessToken } from "../src/modules/accounts/accounts.service.js";
import { encryptToken } from "../src/modules/accounts/token-crypto.js";
import { generateSessionToken, hashSessionToken } from "../src/modules/auth/session-token.js";

const { logLines } = vi.hoisted(() => ({ logLines: [] as string[] }));
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return {
    ...shared,
    createLogger: (options?: Parameters<typeof shared.createLogger>[0]) =>
      shared.createLogger(options, { write: (line) => logLines.push(line) }),
  };
});

const localFetch = globalThis.fetch;
const googleFetch = vi.fn<typeof fetch>();
const emails: string[] = [];
const refreshToken = "fixture-refresh-token";
const accessToken = "fixture-access-token";
const endpoint = "/api/v1/accounts";
const scope = "https://www.googleapis.com/auth/gmail.readonly";

beforeEach(() => {
  logLines.length = 0;
  googleFetch.mockReset();
  googleFetch.mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", googleFetch);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await prisma.user.deleteMany({ where: { email: { in: emails.splice(0) } } });
});

afterAll(() => prisma.$disconnect());

async function userSession() {
  const email = `manage-${randomUUID()}@example.test`;
  emails.push(email);
  const { id } = await prisma.user.create({ data: { email } });
  const token = generateSessionToken();
  await prisma.session.create({
    data: { userId: id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  return { id, cookie: `clarion_session=${token}` };
}

async function account(userId: string) {
  const encryptedRefreshToken = encryptToken(
    refreshToken, Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64"),
  );
  const input = {
    userId, email: `google-${randomUUID()}@example.test`, externalAccountId: randomUUID(),
    grantedScopes: [scope], encryptedRefreshToken,
  };
  const created = await upsertGoogleAccount(input);
  return { ...created, input };
}

async function snapshot(id: string) {
  return prisma.connectedAccount.findUniqueOrThrow({
    where: { id }, include: { source: true, credential: true },
  });
}

async function request(path: string, cookie?: string, method = "GET") {
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }
    const response = await localFetch(`http://127.0.0.1:${address.port}${path}`, {
      method, headers: cookie ? { cookie } : undefined,
    });
    const raw = await response.text();
    return { status: response.status, raw, body: raw ? JSON.parse(raw) : undefined };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function disconnect(id: string, cookie: string) {
  return request(`${endpoint}/${id}`, cookie, "DELETE");
}

function mockRevocation(response: Response) {
  googleFetch.mockImplementationOnce(async (uri, init) => {
    expect(uri).toBe("https://oauth2.googleapis.com/revoke");
    expect(init?.method).toBe("POST");
    expect((init?.body as URLSearchParams).get("token") === refreshToken).toBe(true);
    return response;
  });
}

test("requires a session to list accounts", async () => {
  const result = await request(endpoint);
  expect(result.status).toBe(401);
  expect(result.body.error.code).toBe("UNAUTHENTICATED");
});

test("lists only accounts belonging to the signed-in user", async () => {
  const first = await userSession();
  const second = await userSession();
  const owned = await account(first.id);
  await account(second.id);
  const result = await request(endpoint, first.cookie);
  expect(result.status).toBe(200);
  expect(result.body.accounts.map(({ id }: { id: string }) => id)).toEqual([owned.id]);
});

test("lists only public fields without any credential data", async () => {
  const user = await userSession();
  const owned = await account(user.id);
  const result = await request(endpoint, user.cookie);
  expect(result.body.accounts).toEqual([{
    id: owned.id, email: owned.email, status: "active", grantedScopes: [scope],
    createdAt: expect.any(String), updatedAt: expect.any(String), sourceId: expect.any(String),
  }]);
  for (const secret of [refreshToken, owned.input.encryptedRefreshToken, "encryptedRefreshToken",
    "refreshToken", "credential", "oauth_credentials", "ciphertext"]) {
    expect(result.raw.includes(secret)).toBe(false);
  }
});

test("rejects another user's account ID without changing the account", async () => {
  const owner = await userSession();
  const other = await userSession();
  const { id } = await account(owner.id);
  const before = await snapshot(id);
  const result = await disconnect(id, other.cookie);
  expect(result.status).toBe(404);
  expect(result.body.error.code).toBe("ACCOUNT_NOT_FOUND");
  expect(await snapshot(id)).toEqual(before);
  expect(googleFetch).not.toHaveBeenCalled();
});

test("rejects malformed account IDs", async () => {
  const user = await userSession();
  const result = await disconnect("not-a-uuid", user.cookie);
  expect(result.status).toBe(400);
  expect(result.body.error.code).toBe("VALIDATION_ERROR");
  expect(googleFetch).not.toHaveBeenCalled();
});

test("revokes Google access before atomically disconnecting the account and source", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  mockRevocation(new Response());
  const result = await disconnect(id, user.cookie);
  expect(result.status).toBe(204);
  expect(result.raw).toBe("");
  expect(googleFetch).toHaveBeenCalledTimes(1);
  expect(await snapshot(id)).toMatchObject({
    status: "disconnected", source: { status: "disconnected" }, credential: null,
  });
});

test("disconnects when Google says the token is already invalid", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  mockRevocation(Response.json({ error: "invalid_token" }, { status: 400 }));
  expect((await disconnect(id, user.cookie)).status).toBe(204);
  expect(await snapshot(id)).toMatchObject({
    status: "disconnected", source: { status: "disconnected" }, credential: null,
  });
});

test("keeps the account intact when revocation fails", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  const before = await snapshot(id);
  mockRevocation(new Response(null, { status: 503 }));
  const result = await disconnect(id, user.cookie);
  expect(result.status).toBe(502);
  expect(result.body.error.code).toBe("REVOCATION_FAILED");
  expect(await snapshot(id)).toEqual(before);
});

test("does not call Google for an already disconnected account", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  mockRevocation(new Response());
  expect((await disconnect(id, user.cookie)).status).toBe(204);
  expect((await disconnect(id, user.cookie)).status).toBe(204);
  expect(googleFetch).toHaveBeenCalledTimes(1);
});

test("refreshes an access token without writing it to the database", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  const before = await snapshot(id);
  googleFetch.mockImplementationOnce(async (uri, init) => {
    expect(uri).toBe("https://oauth2.googleapis.com/token");
    expect(init?.method).toBe("POST");
    const body = init?.body as URLSearchParams;
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token") === refreshToken).toBe(true);
    return Response.json({ access_token: accessToken, expires_in: 3600, token_type: "Bearer" });
  });
  const now = new Date("2026-12-06T00:00:00Z");
  const result = await getFreshAccessToken(user.id, id, now);
  expect(result.accessToken === accessToken).toBe(true);
  expect(result.expiresAt).toEqual(new Date("2026-12-06T01:00:00Z"));
  const after = await snapshot(id);
  expect(after).toEqual(before);
  expect(JSON.stringify(after).includes(accessToken)).toBe(false);
  expect(googleFetch).toHaveBeenCalledTimes(1);
});

test("rejects refreshing a disconnected account before calling Google", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  await prisma.connectedAccount.update({ where: { id }, data: { status: "disconnected" } });
  await expect(getFreshAccessToken(user.id, id, new Date()))
    .rejects.toMatchObject({ statusCode: 409, code: "ACCOUNT_INACTIVE" });
  expect(googleFetch).not.toHaveBeenCalled();
});

test("logs only the error code when Google revocation fails", async () => {
  const user = await userSession();
  const { id, input } = await account(user.id);
  mockRevocation(Response.json({ refresh_token: refreshToken, access_token: accessToken }, { status: 502 }));
  expect((await disconnect(id, user.cookie)).status).toBe(502);
  const warnings = logLines.map((line) => JSON.parse(line)).filter(({ level }) => level === 40);
  expect(warnings.map(({ msg }) => msg)).toEqual(["REVOCATION_FAILED"]);
  expect(warnings[0]).not.toHaveProperty("err");
  for (const secret of [refreshToken, accessToken, input.encryptedRefreshToken]) {
    expect(logLines.join("").includes(secret)).toBe(false);
  }
});

test("reports an unreadable credential before calling Google", async () => {
  const user = await userSession();
  const { id } = await account(user.id);
  await prisma.oAuthCredential.update({
    where: { connectedAccountId: id }, data: { encryptedRefreshToken: "invalid-fixture" },
  });
  const result = await disconnect(id, user.cookie);
  expect(result.status).toBe(500);
  expect(result.body.error.code).toBe("CREDENTIAL_UNREADABLE");
  expect(googleFetch).not.toHaveBeenCalled();
  expect(await snapshot(id)).toMatchObject({ status: "active" });
});

test("preserves a replacement credential when reconnect races with disconnect", async () => {
  const user = await userSession();
  const { id, input } = await account(user.id);
  const replacement = encryptToken(
    "replacement-fixture", Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64"),
  );
  googleFetch.mockImplementationOnce(async () => {
    await upsertGoogleAccount({ ...input, encryptedRefreshToken: replacement });
    return new Response();
  });
  expect((await disconnect(id, user.cookie)).status).toBe(500);
  const current = await snapshot(id);
  expect(current).toMatchObject({ status: "active", source: { status: "active" } });
  expect(current.credential?.encryptedRefreshToken === replacement).toBe(true);
});
