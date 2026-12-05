import { expect, test } from "vitest";
import { envSchema, loadEnv } from "../index.js";

test("defaults to development and port 3000", () => {
  expect(loadEnv({})).toEqual({ NODE_ENV: "development", PORT: 3000 });
});

test("coerces a valid port to a number", () => {
  expect(loadEnv({ PORT: "3001" }).PORT).toBe(3001);
});

test("rejects invalid ports", () => {
  for (const PORT of ["0", "70000", "abc"]) {
    expect(envSchema.safeParse({ PORT }).success).toBe(false);
  }
});

test("rejects unsupported environments", () => {
  expect(envSchema.safeParse({ NODE_ENV: "staging" }).success).toBe(false);
});

test("reports each invalid variable on its own line", () => {
  expect(() => loadEnv({ NODE_ENV: "staging", PORT: "abc" })).toThrow(
    /^NODE_ENV: .+\nPORT: .+$/,
  );
});

test("accepts supported log levels and rejects unsupported levels", () => {
  expect(loadEnv({ LOG_LEVEL: "warn" }).LOG_LEVEL).toBe("warn");
  expect(() => loadEnv({ LOG_LEVEL: "verbose" })).toThrow(/^LOG_LEVEL:/);
});
