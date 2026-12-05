import { expect, test } from "vitest";

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL);

test.skipIf(!hasDatabaseUrl)(
  hasDatabaseUrl ? "connects to PostgreSQL" : "connects to PostgreSQL (DATABASE_URL is unset)",
  async () => {
    const { checkDatabaseConnection, prisma } = await import("../src/index.js");
    try {
      await expect(checkDatabaseConnection()).resolves.toBeUndefined();
    } finally {
      await prisma.$disconnect();
    }
  },
);
