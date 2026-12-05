import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { loadEnv } from "@clarion/shared";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";
import { decryptToken, encryptToken } from "../src/modules/accounts/token-crypto.js";
import { hashSessionToken, generateSessionToken } from "../src/modules/auth/session-token.js";

const localFetch = globalThis.fetch;
const googleFetch = vi.fn<typeof fetch>();
const scope = "https://www.googleapis.com/auth/gmail.readonly";
const connect = "/api/v1/accounts/google/connect";
const callback = "/api/v1/accounts/google/callback";
const accessToken = "fixture-access-token";
const emails: string[] = [];
let subject: string;

beforeEach(() => {
  subject = randomUUID();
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
  const email = `oauth-${randomUUID()}@example.test`;
  emails.push(email);
  const { id } = await prisma.user.create({ data: { email } });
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
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }
    const response = await localFetch(`http://127.0.0.1:${address.port}${path}`, {
      headers: cookie ? { cookie } : undefined, redirect: "manual",
    });
    const body = await response.text();
    return {
      status: response.status,
      location: response.headers.get("location"),
      setCookie: response.headers.get("set-cookie"),
      body: body && response.headers.get("content-type")?.includes("application/json")
        ? JSON.parse(body)
        : undefined,
    };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

async function begin(sessionCookie: string) {
  const response = await request(connect, sessionCookie);
  if (!response.location || !response.setCookie) {
    throw new Error("Expected an OAuth redirect and state cookie");
  }
  const url = new URL(response.location);
  const state = url.searchParams.get("state") ?? "";
  const oauthCookie = response.setCookie.split(";")[0];
  return { ...response, url, state, oauthCookie, cookies: `${sessionCookie}; ${oauthCookie}` };
}

function finish(state: string, cookies?: string) {
  return request(`${callback}?${new URLSearchParams({ code: "fixture-code", state })}`, cookies);
}

function mockGoogle({
  refresh = "fixture-refresh-token", granted = scope, verified = true,
}: { refresh?: string | null; granted?: string; verified?: boolean } = {}) {
  googleFetch.mockImplementation(async (input, init) => {
    if (input === "https://oauth2.googleapis.com/token") {
      expect(init?.method).toBe("POST");
      expect(new Headers(init?.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
      const params = init?.body as URLSearchParams;
      expect(params.get("grant_type")).toBe("authorization_code");
      expect(params.get("code")).toBe("fixture-code");
      expect(params.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      return Response.json({
        access_token: accessToken, refresh_token: refresh ?? undefined, scope: granted,
      });
    }
    if (input === "https://openidconnect.googleapis.com/v1/userinfo") {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${accessToken}`);
      return Response.json({ sub: subject, email: "Google.User@Example.Test", email_verified: verified });
    }
    throw new Error("Unexpected outbound request");
  });
}

async function counts(userId: string) {
  const [accounts, credentials, sources] = await Promise.all([
    prisma.connectedAccount.count({ where: { userId } }),
    prisma.oAuthCredential.count({ where: { connectedAccount: { userId } } }),
    prisma.source.count({ where: { userId } }),
  ]);
  return { accounts, credentials, sources };
}

const noRows = { accounts: 0, credentials: 0, sources: 0 };
const connectedRows = { accounts: 1, credentials: 1, sources: 1 };
const encryptionKey = () => Buffer.from(loadEnv().TOKEN_ENCRYPTION_KEY, "base64");

test("requires a session before connecting", async () => {
  const response = await request(connect);
  expect(response.status).toBe(401);
  expect(response.body.error.code).toBe("UNAUTHENTICATED");
  expect(googleFetch).not.toHaveBeenCalled();
});

test("redirects with offline Gmail consent and PKCE parameters", async () => {
  const user = await userSession();
  const result = await begin(user.cookie);
  const env = loadEnv();
  expect(result.status).toBe(302);
  expect(result.url.origin + result.url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  const params = result.url.searchParams;
  expect(params.get("client_id")).toBe(env.GOOGLE_CLIENT_ID);
  expect(params.get("redirect_uri")).toBe(env.GOOGLE_REDIRECT_URI);
  expect(params.get("scope")?.split(" ")).toContain(scope);
  expect(Object.fromEntries(params)).toMatchObject({
    response_type: "code", access_type: "offline", prompt: "consent", code_challenge_method: "S256",
  });
  expect(result.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(googleFetch).not.toHaveBeenCalled();
});

test("sets an encrypted, path-restricted OAuth cookie with a ten-minute lifetime", async () => {
  const user = await userSession();
  const result = await begin(user.cookie);
  expect(result.setCookie).toMatch(/Max-Age=600/);
  expect(result.setCookie).toContain("HttpOnly");
  expect(result.setCookie).toContain("SameSite=Lax");
  expect(result.setCookie).toContain("Path=/api/v1/accounts/google");
  const value = decodeURIComponent(result.oauthCookie.slice("clarion_oauth=".length));
  const stored = JSON.parse(decryptToken(value, encryptionKey()));
  expect(stored.userId).toBe(user.id);
  expect(stored.state).toBe(result.state);
  expect(stored.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(value.includes(result.state)).toBe(false);
  expect(value.includes(stored.codeVerifier)).toBe(false);
  expect(result.url.searchParams.get("code_challenge"))
    .toBe(createHash("sha256").update(stored.codeVerifier).digest("base64url"));
});

test.each(["mismatch", "missing", "wrong user", "no session"] as const)(
  "rejects callback with %s before calling Google",
  async (scenario) => {
    const user = await userSession();
    const { state, cookies, oauthCookie } = await begin(user.cookie);
    const otherUser = scenario === "wrong user" ? await userSession() : undefined;
    const response = await finish(
      scenario === "mismatch" ? "wrong-state" : state,
      scenario === "missing" ? user.cookie
        : otherUser ? `${otherUser.cookie}; ${oauthCookie}`
        : scenario === "no session" ? oauthCookie : cookies,
    );
    expect(response.status).toBe(scenario === "no session" ? 401 : 400);
    expect(response.body.error.code)
      .toBe(scenario === "no session" ? "UNAUTHENTICATED" : "OAUTH_STATE_INVALID");
    expect(await counts(user.id)).toEqual(noRows);
    if (otherUser) {
      expect(await counts(otherUser.id)).toEqual(noRows);
    }
    expect(googleFetch).not.toHaveBeenCalled();
  },
);

test("clears the state cookie on Google denial", async () => {
  const response = await request(`${callback}?error=access_denied`);
  expect(response.status).toBe(400);
  expect(response.body.error.code).toBe("OAUTH_DENIED");
  expect(response.setCookie).toMatch(/^clarion_oauth=;/);
  expect(googleFetch).not.toHaveBeenCalled();
});

test("stores a Gmail source and a decryptable refresh token", async () => {
  const user = await userSession();
  const { state, cookies, oauthCookie } = await begin(user.cookie);
  mockGoogle();

  const response = await finish(state, cookies);
  expect(response.status).toBe(200);
  expect(response.setCookie).toMatch(/^clarion_oauth=;/);
  expect(response.body).toEqual({
    account: { id: expect.any(String), email: "google.user@example.test", status: "active", grantedScopes: [scope] },
  });
  expect(await counts(user.id)).toEqual(connectedRows);

  const account = await prisma.connectedAccount.findUniqueOrThrow({
    where: { id: response.body.account.id }, include: { credential: true, source: true },
  });
  expect(account.source).toMatchObject({ id: account.sourceId, provider: "gmail", externalAccountId: subject });
  expect(account.credential?.keyVersion).toBe(1);
  const stored = account.credential?.encryptedRefreshToken ?? "";
  expect(stored.startsWith("v1:")).toBe(true);
  expect(stored.includes("fixture-refresh-token")).toBe(false);
  expect(decryptToken(stored, encryptionKey()) === "fixture-refresh-token").toBe(true);
  expect(googleFetch).toHaveBeenCalledTimes(2);
  const stateCookie = decodeURIComponent(oauthCookie.slice("clarion_oauth=".length));
  const { codeVerifier } = JSON.parse(decryptToken(stateCookie, encryptionKey()));
  const tokenRequest = googleFetch.mock.calls[0][1]?.body as URLSearchParams;
  expect(tokenRequest.get("code_verifier") === codeVerifier).toBe(true);
});

test.each([
  [{ refresh: null }, "OAUTH_NO_REFRESH_TOKEN", 1],
  [{ granted: "openid" }, "OAUTH_SCOPE_MISSING", 1],
  [{ verified: false }, "OAUTH_EMAIL_UNVERIFIED", 2],
] as const)("rejects incomplete Google authorization (%j)", async (options, code, calls) => {
  const user = await userSession();
  const { state, cookies } = await begin(user.cookie);
  mockGoogle(options);
  const response = await finish(state, cookies);
  expect(response.status).toBe(400);
  expect(response.body.error.code).toBe(code);
  expect(await counts(user.id)).toEqual(noRows);
  expect(googleFetch).toHaveBeenCalledTimes(calls);
});

test("reconnects in place and replaces the encrypted refresh token", async () => {
  const user = await userSession();
  mockGoogle();
  const first = await begin(user.cookie);
  const connected = await finish(first.state, first.cookies);
  expect(connected.status).toBe(200);
  expect(await counts(user.id)).toEqual(connectedRows);
  const original = await prisma.connectedAccount.findUniqueOrThrow({
    where: { id: connected.body.account.id }, include: { credential: true },
  });

  mockGoogle({ refresh: "replacement-fixture-token" });
  const second = await begin(user.cookie);
  const reconnected = await finish(second.state, second.cookies);
  expect(reconnected.status).toBe(200);
  expect(reconnected.body.account.id).toBe(connected.body.account.id);
  expect(await counts(user.id)).toEqual(connectedRows);
  const updated = await prisma.connectedAccount.findUniqueOrThrow({
    where: { id: original.id }, include: { credential: true },
  });
  expect(updated.sourceId).toBe(original.sourceId);
  expect(updated.credential?.id).toBe(original.credential?.id);
  expect(decryptToken(updated.credential?.encryptedRefreshToken ?? "", encryptionKey()) ===
    "replacement-fixture-token").toBe(true);
  expect(googleFetch).toHaveBeenCalledTimes(4);
});

test("isolates connections to the same Google account by user", async () => {
  mockGoogle();
  const first = await userSession();
  const second = await userSession();
  for (const user of [first, second]) {
    const { state, cookies } = await begin(user.cookie);
    expect((await finish(state, cookies)).status).toBe(200);
    expect(await counts(user.id)).toEqual(connectedRows);
  }
  expect(await prisma.connectedAccount.count({
    where: { externalAccountId: subject, userId: { in: [first.id, second.id] } },
  })).toBe(2);
  expect(googleFetch).toHaveBeenCalledTimes(4);
});

test("round-trips encryption with fresh IVs", () => {
  const key = encryptionKey();
  const first = encryptToken("fixture-token", key);
  const second = encryptToken("fixture-token", key);
  expect(first !== second).toBe(true);
  expect(decryptToken(first, key) === "fixture-token").toBe(true);
  expect(decryptToken(second, key) === "fixture-token").toBe(true);
});

test("rejects tampered ciphertext and unknown versions with a generic error", () => {
  const key = encryptionKey();
  const encrypted = encryptToken("fixture-token", key);
  const parts = encrypted.split(":");
  const ciphertext = Buffer.from(parts[3], "base64");
  ciphertext[0] ^= 1;
  parts[3] = ciphertext.toString("base64");
  for (const invalid of [parts.join(":"), encrypted.replace(/^v1:/, "v2:"), "v1:invalid"]) {
    expect(() => decryptToken(invalid, key)).toThrow(/^Unable to decrypt token$/);
  }
});
