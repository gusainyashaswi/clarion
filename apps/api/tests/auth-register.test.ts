import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";
import { createUserWithProfile } from "../src/modules/auth/auth.repository.js";
import { verifyPassword } from "../src/modules/auth/password.js";

const password = "correct-horse-battery";
let email: string;

beforeEach(() => {
  email = `registration-${randomUUID()}@example.test`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { email } });
});

afterAll(() => prisma.$disconnect());

async function register(overrides: Record<string, unknown> = {}) {
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, ...overrides }),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text), text };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("returns the public user and trims the display name", async () => {
  const { status, body } = await register({ displayName: "  Example User  " });
  expect(status).toBe(201);
  expect(body).toEqual({
    user: { id: expect.any(String), email, displayName: "Example User", createdAt: expect.any(String) },
  });
  expect(Number.isNaN(Date.parse(body.user.createdAt))).toBe(false);
});

test("normalizes email before storage and response", async () => {
  const { status, body } = await register({ email: `  ${email.toUpperCase()}  ` });

  expect(status).toBe(201);
  expect(body.user.email).toBe(email);
  expect(await prisma.user.findUnique({ where: { id: body.user.id }, select: { email: true } }))
    .toEqual({ email });
});

test("stores a scrypt hash that verifies only the original password", async () => {
  const { status } = await register();
  expect(status).toBe(201);
  const { passwordHash } = await prisma.user.findUniqueOrThrow({
    where: { email }, select: { passwordHash: true },
  });
  if (!passwordHash) {
    throw new Error("Expected a stored password hash");
  }
  expect(passwordHash).not.toBe(password);
  expect(passwordHash.startsWith("scrypt$")).toBe(true);
  expect(await verifyPassword(password, passwordHash)).toBe(true);
  expect(await verifyPassword("different-password", passwordHash)).toBe(false);
});

test("returns EMAIL_TAKEN for duplicates", async () => {
  expect((await register()).status).toBe(201);
  const { status, body } = await register();
  expect(status).toBe(409);
  expect(body.error.code).toBe("EMAIL_TAKEN");
});

test("handles concurrent duplicate registrations", async () => {
  const results = await Promise.all([register(), register()]);
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(results.find(({ status }) => status === 409)?.body.error.code).toBe("EMAIL_TAKEN");
  expect(await prisma.user.count({ where: { email } })).toBe(1);
});

test("returns validation details for short passwords", async () => {
  const { status, body } = await register({ password: "too-short" });
  expect(status).toBe(400);
  expect(body.error.code).toBe("VALIDATION_ERROR");
  expect(body.error.details).toContainEqual(expect.objectContaining({ path: "password" }));
});

test("rejects unknown registration fields", async () => {
  const { status, body } = await register({ role: "admin" });
  expect(status).toBe(400);
  expect(body.error.code).toBe("VALIDATION_ERROR");
});

test("creates the default UTC profile", async () => {
  const { status, body } = await register();
  expect(status).toBe(201);
  expect(await prisma.userProfile.findUnique({ where: { userId: body.user.id } }))
    .toMatchObject({ timezone: "UTC" });
});

test("omits credential fields and stored hash from the response", async () => {
  const { status, body, text } = await register();
  expect(status).toBe(201);
  const { passwordHash } = await prisma.user.findUniqueOrThrow({
    where: { email }, select: { passwordHash: true },
  });
  if (!passwordHash) {
    throw new Error("Expected a stored password hash");
  }
  expect(text.includes(passwordHash)).toBe(false);
  expect(text.includes("passwordHash")).toBe(false);
  expect(body.user).not.toHaveProperty("passwordHash");
});

test("rolls back the user when profile creation fails", async () => {
  const transaction = prisma.$transaction.bind(prisma);
  const failure = new Error("Fixture profile creation failed");
  vi.spyOn(prisma, "$transaction").mockImplementationOnce((operation) => {
    if (typeof operation !== "function") {
      throw new Error("Expected an interactive transaction");
    }
    return transaction(async (client) => {
      const profileCreate = vi.spyOn(client.userProfile, "create").mockRejectedValueOnce(failure);
      try {
        return await operation(client);
      } finally {
        profileCreate.mockRestore();
      }
    });
  });

  await expect(createUserWithProfile({ email, passwordHash: "fixture-value" })).rejects.toBe(failure);
  expect(await prisma.user.findUnique({ where: { email } })).toBeNull();
});
