import pino from "pino";
import { loadEnv } from "../config/index.js";

const sensitiveKeys = new Set(["password", "token", "accessToken", "refreshToken", "access_token"]);

function redactNested(value: unknown, ancestors = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object" || value instanceof Date) {
    return value;
  }
  if (ancestors.has(value)) {
    return "[Circular]";
  }

  ancestors.add(value);
  const safe = Array.isArray(value)
    ? value.map((item) => redactNested(item, ancestors))
    : Object.fromEntries(
        Object.entries(value instanceof Error ? pino.stdSerializers.err(value) : value)
          .map(([key, item]) => [
            key,
            sensitiveKeys.has(key) ? "[Redacted]" : redactNested(item, ancestors),
          ]),
      );
  ancestors.delete(value);
  return safe;
}

function loggingEnv() {
  try {
    return loadEnv();
  } catch {
    // Keep a JSON logger available to report invalid startup configuration.
    return { NODE_ENV: "production", LOG_LEVEL: undefined } as const;
  }
}

export function createLogger(
  options?: { name?: string; level?: string },
  // A custom destination bypasses the development transport for output tests.
  destination?: pino.DestinationStream,
): pino.Logger {
  const env = loggingEnv();
  const settings: pino.LoggerOptions = {
    name: options?.name,
    level: options?.level ?? env.LOG_LEVEL ?? (env.NODE_ENV === "production" ? "info" : "debug"),
    redact: {
      paths: ["req.headers.authorization", "req.headers.cookie", ...sensitiveKeys],
    },
    // Pino paths match specific depths. Cover arbitrarily nested objects and arrays.
    formatters: {
      bindings: (bindings) => redactNested(bindings) as Record<string, unknown>,
      log: (object) => redactNested(object) as Record<string, unknown>,
    },
  };

  if (destination) {
    return pino(settings, destination);
  }
  if (env.NODE_ENV === "development") {
    return pino({ ...settings, transport: { target: "pino-pretty" } });
  }
  return pino(settings);
}
