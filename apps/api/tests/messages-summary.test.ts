import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/index.js";
import { generateSessionToken, hashSessionToken } from "../src/modules/auth/session-token.js";

const users: string[] = [];
const server = createServer(createApp());
let baseUrl: string;

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP server address");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await prisma.$disconnect();
});

async function fixture(statuses: ("pending" | "processed" | "failed")[]) {
  const { id: userId } = await prisma.user.create({
    data: { email: `messages-summary-${randomUUID()}@example.test` },
  });
  users.push(userId);
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  if (statuses.length) {
    await prisma.message.createMany({
      data: statuses.map((processingStatus) => ({
        userId, sourceId, processingStatus, externalId: randomUUID(), sentAt: new Date(),
        sender: "sender@example.test", recipients: ["recipient@example.test"],
        subject: "private subject", content: "private content",
      })),
    });
  }
  const token = generateSessionToken();
  await prisma.session.create({
    data: { userId, tokenHash: hashSessionToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });
  return `clarion_session=${token}`;
}

function summary(cookie?: string) {
  return fetch(`${baseUrl}/api/v1/messages/summary`, { headers: cookie ? { cookie } : undefined });
}

test("requires a session to summarize messages", async () => {
  const response = await summary();
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
});

test("returns only the signed-in user's four counts", async () => {
  const [first, second] = await Promise.all([
    fixture(["pending", "pending", "processed"]), fixture(["failed"]),
  ]);
  const firstResponse = await summary(first);
  expect(firstResponse.status).toBe(200);
  expect(await firstResponse.json()).toEqual({ summary: { pending: 2, processed: 1, failed: 0, total: 3 } });
  const secondResponse = await summary(second);
  expect(secondResponse.status).toBe(200);
  expect(await secondResponse.json()).toEqual({ summary: { pending: 0, processed: 0, failed: 1, total: 1 } });
});

test("returns zero for each status when a user has no messages", async () => {
  const response = await summary(await fixture([]));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ summary: { pending: 0, processed: 0, failed: 0, total: 0 } });
});

test("renders the Messages panel through textContent", () => {
  const html = readFileSync(new URL("../public/dev.html", import.meta.url), "utf8");
  expect(html).toContain("<h2>Messages</h2>");
  expect(html).toContain('api("/api/v1/messages/summary")');
  expect(html).toContain("messagesSummary.textContent");
  expect(html).not.toContain("innerHTML");
});
