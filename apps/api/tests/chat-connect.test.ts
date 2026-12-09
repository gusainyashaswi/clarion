import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";
import { decryptToken } from "../src/modules/accounts/token-crypto.js";
import { generateSessionToken, hashSessionToken } from "../src/modules/auth/session-token.js";
import { chatReadScopes, chatRedirectUri } from "../src/modules/chat/chat-connect.js";

const logs = vi.hoisted(() => [] as string[]);
vi.mock("@clarion/shared", async (importOriginal) => {
  const shared = await importOriginal<typeof import("@clarion/shared")>();
  return { ...shared, createLogger: () => shared.createLogger({ level: "info" }, { write: (line) => logs.push(line) }) };
});

const localFetch = globalThis.fetch;
const googleFetch = vi.fn<typeof fetch>();
const userIds: string[] = [];
const accessToken = "fixture-chat-access-token";
const refreshToken = "fixture-chat-refresh-token";
const email = "fixture-chat@example.test";
const names = ["Fixture Section", "Fixture General"];

beforeEach(() => {
  logs.length = 0;
  googleFetch.mockReset().mockRejectedValue(new Error("Unexpected outbound request"));
  vi.stubGlobal("fetch", googleFetch);
  vi.stubEnv("CHAT_SPACE_NAMES", names.join(","));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});
afterAll(() => prisma.$disconnect());

async function userSession() {
  const { id } = await prisma.user.create({ data: { email: `chat-${randomUUID()}@example.test` } });
  userIds.push(id);
  const token = generateSessionToken();
  await prisma.session.create({
    data: { userId: id, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  return { id, cookie: `clarion_session=${token}` };
}

async function request(path: string, cookie?: string) {
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP server address");
    const response = await localFetch(`http://127.0.0.1:${address.port}/api/v1/chat${path}`, {
      headers: cookie ? { cookie } : undefined, redirect: "manual",
    });
    return {
      status: response.status,
      location: response.headers.get("location"),
      setCookie: response.headers.get("set-cookie"),
      body: response.headers.get("content-type")?.includes("application/json") ? await response.json() : await response.text(),
    };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function begin(cookie: string) {
  const response = await request("/connect", cookie);
  expect(response.status).toBe(302);
  expect(response.setCookie).toMatch(/^clarion_chat_oauth=/);
  const params = new URL(response.location!).searchParams;
  return { params, cookie: `${cookie}; ${response.setCookie!.split(";")[0]}` };
}

test("requires a session on both Chat routes", async () => {
  for (const path of ["/connect", "/callback"]) {
    expect(await request(path)).toMatchObject({ status: 401, body: { error: { code: "UNAUTHENTICATED" } } });
  }
  expect(googleFetch).not.toHaveBeenCalled();
});

test("requests Chat-only consent with the existing client, registered redirect, and PKCE", async () => {
  const { cookie } = await userSession();
  const { params } = await begin(cookie);
  expect(params.get("client_id")).toBe(loadEnv().GOOGLE_CLIENT_ID);
  expect(params.get("redirect_uri")).toBe(chatRedirectUri);
  expect(params.get("scope")?.split(" ")).toEqual([
    "openid", "https://www.googleapis.com/auth/userinfo.email", ...chatReadScopes,
  ]);
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("access_type")).toBe("offline");
  expect(params.get("prompt")).toBe("consent");
});

test("stores a separate, encrypted Chat connection and logs only selection counts", async () => {
  const { id, cookie } = await userSession();
  const subject = randomUUID();
  const gmail = await prisma.connectedAccount.create({
    data: { userId: id, provider: "gmail", externalAccountId: subject, email, grantedScopes: ["gmail-fixture"],
      credential: { create: { encryptedRefreshToken: "unchanged-gmail-ciphertext" } } },
    include: { credential: true },
  });
  const started = await begin(cookie);
  googleFetch.mockResolvedValueOnce(Response.json({
    access_token: accessToken, refresh_token: refreshToken, scope: chatReadScopes.join(" "),
  })).mockResolvedValueOnce(Response.json({ sub: subject, email: email.toUpperCase(), email_verified: true }))
    .mockResolvedValueOnce(Response.json({ spaces: names.map((displayName, index) => ({
      name: `spaces/fixture-private-${index}`, spaceType: "SPACE", displayName,
    })) }));
  const result = await request(`/callback?code=fixture-code&state=${started.params.get("state")}`, started.cookie);
  expect(result).toMatchObject({ status: 200, body: { grantedScopeCount: 2, configured: 2, matched: 2, notFound: 0, ambiguous: 0 } });
  const exchange = googleFetch.mock.calls[0][1]!.body as URLSearchParams;
  expect(exchange.get("redirect_uri")).toBe(chatRedirectUri);
  expect(exchange.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const chat = await prisma.connectedAccount.findUniqueOrThrow({
    where: { userId_provider_externalAccountId: { userId: id, provider: "chat", externalAccountId: subject } },
    include: { credential: true, chatSpaceSelections: true, syncCheckpoint: true },
  });
  expect(chat.email).toBe(email);
  expect(chat.grantedScopes).toEqual([...chatReadScopes]);
  expect(chat.syncCheckpoint).not.toBeNull();
  expect(chat.credential!.encryptedRefreshToken).not.toBe(refreshToken);
  expect(decryptToken(chat.credential!.encryptedRefreshToken, Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64"))).toBe(refreshToken);
  expect(chat.chatSpaceSelections).toEqual(expect.arrayContaining(names.map((displayName, index) =>
    expect.objectContaining({ displayName, externalSpaceId: `spaces/fixture-private-${index}`, enabled: true }),
  )));
  expect(chat.chatSpaceSelections).toHaveLength(2);
  expect(await prisma.connectedAccount.findUnique({ where: { id: gmail.id }, include: { credential: true } })).toEqual(gmail);
  const entry = logs.map((line) => JSON.parse(line)).find((line) => line.msg === "Google Chat space selection resolved");
  const { level, time, pid, hostname, msg, ...counts } = entry;
  expect(counts).toEqual({ configured: 2, matched: 2, notFound: 0, ambiguous: 0 });
  for (const value of [...names, "spaces/fixture-private-", email, accessToken, refreshToken]) {
    expect(logs.join("\n")).not.toContain(value);
  }
});

test.each(chatReadScopes)("rejects a grant missing the other Chat scope", async (granted) => {
  const { id, cookie } = await userSession();
  const started = await begin(cookie);
  googleFetch.mockResolvedValueOnce(Response.json({
    access_token: accessToken, refresh_token: refreshToken, scope: granted,
  }));
  expect(await request(`/callback?code=fixture-code&state=${started.params.get("state")}`, started.cookie))
    .toMatchObject({ status: 400, body: { error: { code: "OAUTH_SCOPE_MISSING" } } });
  expect(await prisma.connectedAccount.count({ where: { userId: id } })).toBe(0);
  expect(googleFetch).toHaveBeenCalledTimes(1);
});
