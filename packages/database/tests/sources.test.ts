import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDatabaseUrl)(
  hasDatabaseUrl ? "source schema" : "source schema (DATABASE_URL is unset)",
  () => {
    let prisma: typeof import("../src/index.js").prisma;
    const emails = new Set<string>();

    beforeAll(async () => {
      ({ prisma } = await import("../src/index.js"));
    });

    afterEach(async () => {
      await prisma.user.deleteMany({ where: { email: { in: [...emails] } } });
      emails.clear();
    });

    afterAll(async () => {
      await prisma?.$disconnect();
    });

    function createUser() {
      const email = `sources-test-${randomUUID()}@example.test`;
      emails.add(email);
      return prisma.user.create({ data: { email } });
    }

    function createSource(userId: string, externalAccountId: string = randomUUID()) {
      return prisma.source.create({ data: { userId, provider: "google_chat", externalAccountId } });
    }

    function createSpace(sourceId: string, externalSpaceId: string = randomUUID()) {
      return prisma.sourceSpace.create({ data: { sourceId, externalSpaceId } });
    }

    test("defaults a new source to active and never synced", async () => {
      const user = await createUser();
      await expect(createSource(user.id)).resolves.toMatchObject({
        userId: user.id,
        status: "active",
        lastSyncedAt: null,
      });
    });

    test("rejects a duplicate provider account for the same user", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      await expect(createSource(user.id, source.externalAccountId))
        .rejects.toMatchObject({ code: "P2002" });
    });

    test("allows two users to connect the same provider account", async () => {
      const first = await createUser();
      const second = await createUser();
      const source = await createSource(first.id);
      await expect(createSource(second.id, source.externalAccountId)).resolves.toMatchObject({
        userId: second.id,
        provider: source.provider,
        externalAccountId: source.externalAccountId,
      });
    });

    test("PostgreSQL rejects a source provider outside the enum", async () => {
      const user = await createUser();
      const invalidProvider = "outlook";
      await expect(prisma.$executeRaw`
        INSERT INTO sources (user_id, provider, external_account_id)
        VALUES (${user.id}::uuid, ${invalidProvider}::"SourceProvider", ${randomUUID()})
      `).rejects.toMatchObject({
        code: "P2010",
        meta: { driverAdapterError: { cause: { originalCode: "22P02" } } },
      });
    });

    test("rejects a duplicate external space within one source", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const space = await createSpace(source.id);
      await expect(createSpace(source.id, space.externalSpaceId))
        .rejects.toMatchObject({ code: "P2002" });
    });

    test("allows different sources to contain the same external space", async () => {
      const user = await createUser();
      const first = await createSource(user.id);
      const second = await createSource(user.id);
      const space = await createSpace(first.id);
      await expect(createSpace(second.id, space.externalSpaceId)).resolves.toMatchObject({
        sourceId: second.id,
        externalSpaceId: space.externalSpaceId,
      });
    });

    test("deleting a source removes its spaces", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const space = await createSpace(source.id);
      await prisma.source.delete({ where: { id: source.id } });
      await expect(prisma.sourceSpace.findUnique({ where: { id: space.id } })).resolves.toBeNull();
    });

    test("deleting a user removes their sources and spaces", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const space = await createSpace(source.id);
      await prisma.user.delete({ where: { id: user.id } });
      await expect(prisma.source.findUnique({ where: { id: source.id } })).resolves.toBeNull();
      await expect(prisma.sourceSpace.findUnique({ where: { id: space.id } })).resolves.toBeNull();
    });
  },
);
