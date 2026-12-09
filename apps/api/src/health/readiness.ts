import { createLogger } from "@clarion/shared";

export interface HealthCheck {
  name: string;
  check: () => Promise<void>;
}

export const databaseReadinessCheck: HealthCheck = {
  name: "database",
  async check() {
    const { prisma } = await import("@clarion/database");
    await prisma.$queryRaw`SELECT 1`;
  },
};

export async function runReadinessChecks(
  checks: HealthCheck[],
  timeoutMs = 2000,
  logger?: ReturnType<typeof createLogger>,
): Promise<{ ready: boolean; checks: Record<string, "up" | "down"> }> {
  const results = await Promise.allSettled(checks.map(async ({ check }) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Readiness check timed out after ${timeoutMs} ms`)), timeoutMs);
      });
      await Promise.race([Promise.resolve().then(check), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }));

  let ready = true;
  const statuses = results.map((result, index) => {
    const { name } = checks[index];
    if (result.status === "rejected") {
      ready = false;
      logger ??= createLogger({ name: "api" });
      logger.warn({ check: name }, "Readiness check failed");
      return [name, "down"] as const;
    }
    return [name, "up"] as const;
  });

  return { ready, checks: Object.fromEntries(statuses) };
}
