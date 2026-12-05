import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";
import { createSession, revokeSession } from "../src/modules/auth/auth.repository.js";
import * as passwords from "../src/modules/auth/password.js";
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

const password = "correct-horse-battery";
const wrongPassword = "an-incorrect-password";
let passwordHash: string;
let email: string;

beforeAll(async () => {
  passwordHash = await passwords.hashPassword(password);
});

beforeEach(() => {
  email = `session-${randomUUID()}@example.test`;
  logLines.length = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await prisma.user.deleteMany({ where: { email } });
});

afterAll(() => prisma.$disconnect());

async function request(path: string, options?: RequestInit) {
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/auth${path}`, options);
    const text = await response.text();
    return {
      status: response.status,
      setCookie: response.headers.get("set-cookie"),
      text,
      body: text ? JSON.parse(text) : undefined,
    };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function createUser() {
  return prisma.user.create({ data: { email, passwordHash } });
}

function login(candidatePassword = password, candidateEmail = email) {
  return request("/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: candidateEmail, password: candidatePassword }),
  });
}

function me(cookie?: string) {
  return request("/me", cookie ? { headers: { cookie } } : undefined);
}

function logout(cookie: string) {
  return request("/logout", { method: "POST", headers: { cookie } });
}

function sessionCookie(header: string | null) {
  const match = /^clarion_session=([A-Za-z0-9_-]{43});/.exec(header ?? "");
  if (!match) {
    throw new Error("Expected a session cookie");
  }
  return { value: match[1], requestHeader: `clarion_session=${match[1]}` };
}

test("logs in with a normalized email and returns a public user and a cookie", async () => {
  const user = await createUser();
  const response = await login(password, `  ${email.toUpperCase()}  `);
  expect(response.status).toBe(200);
  expect(response.body).toEqual({
    user: { id: user.id, email, displayName: null, createdAt: user.createdAt.toISOString() },
  });
  const { value } = sessionCookie(response.setCookie);
  const header = response.setCookie ?? "";
  expect(header).toContain("HttpOnly");
  expect(header).toContain("SameSite=Lax");
  expect(header).toContain("Path=/");
  expect(header).not.toContain("; Secure");
  expect(response.text.includes(value)).toBe(false);
  expect(response.body.user).not.toHaveProperty("passwordHash");
});

test("stores only the SHA-256 hash and matches the cookie expiry to 30 days", async () => {
  const user = await createUser();
  const before = Date.now();
  const response = await login();
  const { value } = sessionCookie(response.setCookie);
  const [session, ...extra] = await prisma.session.findMany({ where: { userId: user.id } });
  expect(extra).toHaveLength(0);
  expect(session.tokenHash === createHash("sha256").update(value).digest("hex")).toBe(true);
  expect(session.tokenHash === value).toBe(false);
  const expiry = session.expiresAt.getTime();
  expect(expiry).toBeGreaterThanOrEqual(before + 30 * 86_400_000);
  expect(expiry).toBeLessThanOrEqual(Date.now() + 30 * 86_400_000);
  expect(response.setCookie).toContain(`Expires=${session.expiresAt.toUTCString()}`);
});

test("adds Secure to both production cookie headers", async () => {
  vi.stubEnv("NODE_ENV", "production");
  await createUser();
  const response = await login();
  expect(response.setCookie).toContain("; Secure");
  const cleared = await logout(sessionCookie(response.setCookie).requestHeader);
  expect(cleared.setCookie).toContain("; Secure");
});

test("returns INVALID_CREDENTIALS for the wrong password", async () => {
  await createUser();
  const response = await login(wrongPassword);
  expect(response.status).toBe(401);
  expect(response.body.error.code).toBe("INVALID_CREDENTIALS");
});

test("returns the same response for an unknown email and a wrong password", async () => {
  const unknown = await login();
  await createUser();
  const wrong = await login(wrongPassword);

  expect(unknown.status).toBe(401);
  expect(wrong.status).toBe(401);
  expect(unknown.text).toBe(wrong.text);
  expect(unknown.body.error).toEqual({
    code: "INVALID_CREDENTIALS", message: "Invalid email or password",
  });
});

test("returns the current user for a valid session cookie", async () => {
  await createUser();
  const response = await login();
  const cookie = sessionCookie(response.setCookie);
  const current = await me(`unrelated=1; ${cookie.requestHeader}`);
  expect(current.status).toBe(200);
  expect(current.body).toEqual(response.body);
});

test("rejects a request without a session cookie", async () => {
  const response = await me();
  expect(response.status).toBe(401);
  expect(response.body.error.code).toBe("UNAUTHENTICATED");
});

test("rejects a forged session cookie", async () => {
  const response = await me(`clarion_session=${generateSessionToken()}`);
  expect(response.status).toBe(401);
  expect(response.body.error.code).toBe("UNAUTHENTICATED");
});

test("revokes the session, expires the cookie, and rejects the old cookie", async () => {
  const user = await createUser();
  const response = await login();
  const { requestHeader } = sessionCookie(response.setCookie);
  const cleared = await logout(requestHeader);

  expect(cleared.status).toBe(204);
  expect(cleared.text).toBe("");
  expect(cleared.setCookie).toMatch(/^clarion_session=;/);
  expect(cleared.setCookie).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  expect(cleared.setCookie).toContain("Path=/");
  expect(cleared.setCookie).toContain("HttpOnly");
  expect(cleared.setCookie).toContain("SameSite=Lax");
  expect(await prisma.session.findFirst({ where: { userId: user.id } }))
    .toMatchObject({ revokedAt: expect.any(Date) });
  const current = await me(requestHeader);
  expect(current.status).toBe(401);
  expect(current.body.error.code).toBe("UNAUTHENTICATED");
});

test("allows repeated logout with the same cookie", async () => {
  await createUser();
  const response = await login();
  const { requestHeader } = sessionCookie(response.setCookie);
  expect((await logout(requestHeader)).status).toBe(204);
  expect((await logout(requestHeader)).status).toBe(204);
});

test("rejects an expired session", async () => {
  const { id: userId } = await createUser();
  const token = generateSessionToken();
  await createSession({ userId, tokenHash: hashSessionToken(token), expiresAt: new Date(0) });
  const response = await me(`clarion_session=${token}`);
  expect(response.status).toBe(401);
  expect(response.body.error.code).toBe("UNAUTHENTICATED");
});

test("rejects a revoked session", async () => {
  const { id: userId } = await createUser();
  const token = generateSessionToken();
  const now = new Date();
  const { id } = await createSession({
    userId, tokenHash: hashSessionToken(token), expiresAt: new Date(now.getTime() + 60_000),
  });
  await revokeSession(id, now);
  const response = await me(`clarion_session=${token}`);
  expect(response.status).toBe(401);
  expect(response.body.error.code).toBe("UNAUTHENTICATED");
});

test("runs password verification exactly once for an unknown email", async () => {
  const verify = vi.spyOn(passwords, "verifyPassword");
  try {
    expect((await login()).status).toBe(401);
    expect(verify).toHaveBeenCalledTimes(1);
  } finally {
    verify.mockRestore();
  }
});

test("logs only the failed login outcome and omits credentials", async () => {
  await createUser();
  expect((await login(wrongPassword)).status).toBe(401);
  const logs = logLines.map((line) => JSON.parse(line));
  expect(logs.filter(({ level }) => level === 40)).toEqual([
    expect.objectContaining({ msg: "Login failed" }),
  ]);
  const output = logLines.join("");
  expect(output.includes(email)).toBe(false);
  expect(output.includes(wrongPassword)).toBe(false);
});
