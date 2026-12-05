import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";

beforeEach(() => vi.stubEnv("DATABASE_URL", "postgresql://localhost:5432/clarion"));
afterEach(() => vi.unstubAllEnvs());

test("GET /health returns 200 and an ok status", async () => {
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
