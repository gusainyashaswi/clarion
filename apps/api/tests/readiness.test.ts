import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runReadinessChecks, type HealthCheck } from "../src/health/index.js";
import { createApp } from "../src/index.js";

beforeEach(() => vi.stubEnv("DATABASE_URL", "postgresql://localhost:5432/clarion"));
afterEach(() => vi.unstubAllEnvs());

async function request(path: string, healthChecks: HealthCheck[] = []) {
  const server = createServer(createApp({ healthChecks })).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
    return { status: response.status, body: await response.text() };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

const passing = { name: "passing", check: () => Promise.resolve() };
const failing = {
  name: "failing",
  check: () => Promise.reject(new Error("secret-host:5432 refused")),
};

test("reports ready with no checks", async () => {
  const { status, body } = await request("/ready");
  expect(status).toBe(200);
  expect(JSON.parse(body)).toEqual({ status: "ready", checks: {} });
});

test("reports a passing check as up", async () => {
  const { status, body } = await request("/ready", [passing]);
  expect(status).toBe(200);
  expect(JSON.parse(body)).toEqual({ status: "ready", checks: { passing: "up" } });
});

test("reports a failing check as down without its error message", async () => {
  const { status, body } = await request("/ready", [failing]);
  expect(status).toBe(503);
  expect(JSON.parse(body)).toEqual({ status: "not_ready", checks: { failing: "down" } });
  expect(body).not.toContain("secret-host");
});

test("times out a pending check after 50 ms and leaves no timers", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const result = runReadinessChecks([
      { name: "pending", check: () => new Promise<void>(() => {}) },
    ], 50);
    vi.advanceTimersByTime(50);

    expect(await result).toEqual({ ready: false, checks: { pending: "down" } });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("clears the deadline when checks settle early", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await runReadinessChecks([passing, failing]);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("reports both passing and failing checks", async () => {
  const { status, body } = await request("/ready", [passing, failing]);
  expect(status).toBe(503);
  expect(JSON.parse(body)).toEqual({
    status: "not_ready",
    checks: { passing: "up", failing: "down" },
  });
});

test("keeps liveness independent of readiness checks", async () => {
  const check = vi.fn(failing.check);
  const { status, body } = await request("/health", [{ name: "unused", check }]);
  expect(status).toBe(200);
  expect(JSON.parse(body)).toEqual({ status: "ok" });
  expect(check).not.toHaveBeenCalled();
});
