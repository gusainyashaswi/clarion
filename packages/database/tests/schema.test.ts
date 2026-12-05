import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDatabaseUrl)(
  hasDatabaseUrl ? "user and session schema" : "user and session schema (DATABASE_URL is unset)",
  () => {
    let prisma: typeof import("../src/index.js").prisma;
    const emails = new Set<string>();

    beforeAll(async () => {
      ({ prisma } = await import("../src/index.js"));
    });

    afterEach(async () => {
      if (emails.size > 0) {
        await prisma.user.deleteMany({ where: { email: { in: [...emails] } } });
        emails.clear();
      }
    });

    afterAll(async () => {
      await prisma?.$disconnect();
    });

    function createUser() {
      const email = `schema-test-${randomUUID()}@example.test`;
      emails.add(email);
      return prisma.user.create({ data: { email } });
    }

    function sessionData(userId: string) {
      return {
        userId,
        tokenHash: `fixture-hash-${randomUUID()}`,
        expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      };
    }

    test("rejects duplicate email addresses", async () => {
      const { email } = await createUser();
      await expect(prisma.user.create({ data: { email } }))
        .rejects.toMatchObject({ code: "P2002" });
    });

    test("creates a profile only when explicitly requested", async () => {
      const { id } = await createUser();
      await expect(prisma.userProfile.findUnique({ where: { userId: id } })).resolves.toBeNull();
      await expect(prisma.userProfile.create({ data: { userId: id } }))
        .resolves.toMatchObject({ userId: id, timezone: "UTC" });
    });

    test("rejects a profile for a nonexistent user", async () => {
      await expect(prisma.userProfile.create({ data: { userId: randomUUID() } }))
        .rejects.toMatchObject({ code: "P2003" });
    });

    test("cascades user deletion to profiles and sessions", async () => {
      const { id } = await createUser();
      await prisma.userProfile.create({ data: { userId: id } });
      const session = await prisma.session.create({ data: sessionData(id) });

      await prisma.user.delete({ where: { id } });

      await expect(prisma.userProfile.findUnique({ where: { userId: id } })).resolves.toBeNull();
      await expect(prisma.session.findUnique({ where: { id: session.id } })).resolves.toBeNull();
    });

    test("rejects duplicate session token hashes across users", async () => {
      const first = await createUser();
      const second = await createUser();
      const data = sessionData(first.id);
      await prisma.session.create({ data });
      await expect(prisma.session.create({ data: { ...data, userId: second.id } }))
        .rejects.toMatchObject({ code: "P2002" });
    });

    test("preserves the expiration time and defaults revocation to null", async () => {
      const { id } = await createUser();
      const data = sessionData(id);
      const session = await prisma.session.create({ data });
      await expect(prisma.session.findUniqueOrThrow({ where: { id: session.id } }))
        .resolves.toMatchObject({ expiresAt: data.expiresAt, revokedAt: null });
    });
  },
);
