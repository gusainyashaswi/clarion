import { expect, test } from "vitest";
import { envSchema, loadEnv } from "../index.js";

const localEnv = { DATABASE_URL: "postgresql://localhost:5432/clarion" };

test("defaults to development and port 3000", () => {
  expect(loadEnv(localEnv)).toEqual({ ...localEnv, NODE_ENV: "development", PORT: 3000 });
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
