import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { oauthTestEnv } from "../../../../tests/oauth-env.mjs";
import { createLogger } from "../index.js";

beforeEach(() => {
  vi.stubEnv("AI_PROVIDER", "local");
  vi.stubEnv("OLLAMA_MODEL", "fixture-local-model");
  vi.stubEnv("DATABASE_URL", "postgresql://localhost:5432/clarion");
  for (const [name, value] of Object.entries(oauthTestEnv)) {
    vi.stubEnv(name, value);
  }
});
afterEach(() => vi.unstubAllEnvs());

test("uses LOG_LEVEL when it is set", () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PORT", "3000");
  vi.stubEnv("LOG_LEVEL", "warn");
  expect(createLogger().level).toBe("warn");
});

test("redacts sensitive fields across object and array depths", () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("PORT", "3000");
  vi.stubEnv("LOG_LEVEL", "info");
  const lines: string[] = [];
  const logger = createLogger(undefined, { write: (line) => lines.push(line) });
  logger.info({
    password: "test-secret-password",
    req: { headers: { authorization: "test-secret-auth", cookie: "test-secret-cookie" } },
    nested: [{ token: "test-secret-token", more: { accessToken: "test-secret-access" } }],
    credentials: { wrapped: { refreshToken: "test-secret-refresh", access_token: "test-secret-oauth" } },
  }, "Test message");
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain("test-secret-");
  expect(JSON.parse(lines[0]).nested[0].more.accessToken).toBe("[Redacted]");
});
