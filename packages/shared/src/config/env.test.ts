import { expect, test } from "vitest";
import { oauthTestEnv } from "../../../../tests/oauth-env.mjs";
import { envSchema, loadEnv } from "../index.js";

const localEnv = { ...oauthTestEnv, DATABASE_URL: "postgresql://localhost:5432/clarion", OLLAMA_MODEL: "fixture-local-model" };

test("defaults to development and port 3000", () => {
  expect(loadEnv(localEnv)).toEqual({
    ...localEnv, NODE_ENV: "development", PORT: 3000, SYNC_INITIAL_WINDOW_DAYS: 30, CHAT_SPACE_NAMES: [],
    AI_PROVIDER: "local", OLLAMA_BASE_URL: "http://localhost:11434", OLLAMA_THINK: "off",
  });
});

test("coerces a valid port to a number", () => {
  expect(loadEnv({ ...localEnv, PORT: "3001" }).PORT).toBe(3001);
});

test("rejects invalid ports", () => {
  for (const PORT of ["0", "70000", "abc"]) {
    expect(envSchema.safeParse({ ...localEnv, PORT }).success).toBe(false);
  }
});

test("rejects unsupported environments", () => {
  expect(envSchema.safeParse({ ...localEnv, NODE_ENV: "staging" }).success).toBe(false);
});

test("reports each invalid variable on its own line", () => {
  expect(() => loadEnv({ ...localEnv, NODE_ENV: "staging", PORT: "abc" })).toThrow(
    /^NODE_ENV: .+\nPORT: .+$/,
  );
});

test("accepts supported log levels and rejects unsupported levels", () => {
  expect(loadEnv({ ...localEnv, LOG_LEVEL: "warn" }).LOG_LEVEL).toBe("warn");
  expect(() => loadEnv({ ...localEnv, LOG_LEVEL: "verbose" })).toThrow(/^LOG_LEVEL:/);
});

test("requires a non-empty DATABASE_URL", () => {
  expect(() => loadEnv({})).toThrow(/^DATABASE_URL:/);
  expect(() => loadEnv({ DATABASE_URL: "" })).toThrow(/^DATABASE_URL:/);
});

test("requires the Google client secret", () => {
  expect(() => loadEnv({ ...localEnv, GOOGLE_CLIENT_SECRET: undefined })).toThrow(/^GOOGLE_CLIENT_SECRET:/);
});

test("rejects a 16-byte encryption key without showing its value", () => {
  const key = Buffer.alloc(16, 7).toString("base64");
  expect(() => loadEnv({ ...localEnv, TOKEN_ENCRYPTION_KEY: key })).toThrow(
    "TOKEN_ENCRYPTION_KEY: Expected a base64-encoded 32-byte key",
  );
});

test("accepts valid OAuth configuration", () => {
  expect(loadEnv(localEnv)).toMatchObject(oauthTestEnv);
});

test("defaults the initial sync window to 30 days", () => {
  expect(loadEnv(localEnv).SYNC_INITIAL_WINDOW_DAYS).toBe(30);
});

test.each(["0", "366"])("rejects the out-of-range initial sync window %s", (days) => {
  expect(() => loadEnv({ ...localEnv, SYNC_INITIAL_WINDOW_DAYS: days }))
    .toThrow(/^SYNC_INITIAL_WINDOW_DAYS:/);
});

test("coerces the initial sync window to a number", () => {
  expect(loadEnv({ ...localEnv, SYNC_INITIAL_WINDOW_DAYS: "45" }).SYNC_INITIAL_WINDOW_DAYS).toBe(45);
});

test("defaults the AI provider and Ollama base URL when unset or blank", () => {
  expect(loadEnv({ ...localEnv, AI_PROVIDER: "", OLLAMA_BASE_URL: "" })).toMatchObject({
    AI_PROVIDER: "local", OLLAMA_BASE_URL: "http://localhost:11434",
  });
});

test("requires OLLAMA_MODEL for the local provider", () => {
  expect(() => loadEnv({ ...localEnv, OLLAMA_MODEL: "" })).toThrow(/^OLLAMA_MODEL:/);
});

test("requires GEMINI_API_KEY for Gemini", () => {
  expect(() => loadEnv({ ...localEnv, AI_PROVIDER: "gemini", GEMINI_MODEL: "fixture-model" })).toThrow(/^GEMINI_API_KEY:/);
});

test("requires GEMINI_MODEL for Gemini without printing the key", () => {
  expect(() => loadEnv({ ...localEnv, AI_PROVIDER: "gemini", GEMINI_API_KEY: "fixture-only-key" }))
    .toThrow(/^GEMINI_MODEL: Required for the selected AI provider$/);
});

test("accepts Gemini with both required values and blank Ollama model", () => {
  expect(loadEnv({
    ...localEnv, AI_PROVIDER: "gemini", OLLAMA_MODEL: "", GEMINI_API_KEY: "fixture-only-key", GEMINI_MODEL: "fixture-model",
  })).toMatchObject({ AI_PROVIDER: "gemini", GEMINI_API_KEY: "fixture-only-key", GEMINI_MODEL: "fixture-model" });
});

test("rejects an invalid AI provider", () => {
  expect(() => loadEnv({ ...localEnv, AI_PROVIDER: "invalid" })).toThrow(/^AI_PROVIDER:/);
});

test("defaults Ollama reasoning to off", () => {
  expect(loadEnv(localEnv).OLLAMA_THINK).toBe("off");
});

test("accepts on for Ollama reasoning", () => {
  expect(loadEnv({ ...localEnv, OLLAMA_THINK: "on" }).OLLAMA_THINK).toBe("on");
});

test("rejects an invalid Ollama reasoning setting by name", () => {
  expect(() => loadEnv({ ...localEnv, OLLAMA_THINK: "maybe" })).toThrow(/^OLLAMA_THINK:/);
});

test.each([
  ["2025 | Section E,2025 | General"],
  [" 2025 | Section E , 2025 | General "],
])("parses the two configured Chat names from %s", (CHAT_SPACE_NAMES) => {
  expect(loadEnv({ ...localEnv, CHAT_SPACE_NAMES }).CHAT_SPACE_NAMES)
    .toEqual(["2025 | Section E", "2025 | General"]);
});
