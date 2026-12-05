import { once } from "node:events";
import { createServer } from "node:http";
import { createLogger } from "@clarion/shared";
import express from "express";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { errorHandler } from "../src/errors/error-handler.js";
import { createApp } from "../src/index.js";

beforeEach(() => vi.stubEnv("DATABASE_URL", "postgresql://localhost:5432/clarion"));
afterEach(() => vi.unstubAllEnvs());

async function request(
  app: express.Express,
  path: string,
  options?: RequestInit,
) {
  const server = createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }

    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, options);
    return { status: response.status, body: await response.json() };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("returns a JSON 404 for an unknown route", async () => {
  expect(await request(createApp(), "/missing")).toEqual({
    status: 404,
    body: { error: { code: "NOT_FOUND", message: "Route not found" } },
  });
});

test("returns INVALID_JSON for malformed JSON", async () => {
  expect(await request(createApp(), "/health", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{bad",
  })).toEqual({
    status: 400,
    body: { error: { code: "INVALID_JSON", message: "Malformed JSON body" } },
  });
});

test("returns validation issue paths and messages", async () => {
  vi.stubEnv("NODE_ENV", "test");
  expect(await request(createApp(), "/__test__/validate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  })).toEqual({
    status: 400,
    body: {
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid request",
        details: [{ path: "name", message: expect.any(String) }],
      },
    },
  });
});

test("does not register the throwing route in production", async () => {
  vi.stubEnv("NODE_ENV", "production");
  expect(await request(createApp(), "/__test__/throw", { method: "POST" })).toEqual({
    status: 404,
    body: { error: { code: "NOT_FOUND", message: "Route not found" } },
  });
});

test("returns an internal error with its message in test mode", async () => {
  vi.stubEnv("NODE_ENV", "test");
  expect(await request(createApp(), "/__test__/throw", { method: "POST" })).toEqual({
    status: 500,
    body: { error: { code: "INTERNAL_ERROR", message: "boom" } },
  });
});

test("logs a production exception with its stack and returns a generic error", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const lines: string[] = [];
  const app = express();
  app.locals.logger = createLogger({ name: "api", level: "error" }, {
    write: (line) => lines.push(line),
  });
  app.get("/fixture", () => {
    throw new Error("production fixture");
  });
  app.use(errorHandler);

  expect(await request(app, "/fixture")).toEqual({
    status: 500,
    body: { error: { code: "INTERNAL_ERROR", message: "Internal server error" } },
  });
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0])).toMatchObject({
    level: 50,
    name: "api",
    err: { message: "production fixture", stack: expect.stringContaining("Error: production fixture") },
  });
});
