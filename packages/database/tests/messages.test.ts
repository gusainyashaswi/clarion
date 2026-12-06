import { randomUUID } from "node:crypto";
import type { Source as SourceProvider } from "@clarion/shared";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";

const hasDatabaseUrl = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDatabaseUrl)(
  hasDatabaseUrl ? "message schema" : "message schema (DATABASE_URL is unset)",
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
      const email = `messages-test-${randomUUID()}@example.test`;
      emails.add(email);
      return prisma.user.create({ data: { email } });
    }

    function createSource(userId: string, provider: SourceProvider = "gmail") {
      return prisma.source.create({ data: { userId, provider, externalAccountId: randomUUID() } });
    }

    function messageData(source: { id: string; userId: string }) {
      return {
        userId: source.userId,
        sourceId: source.id,
        externalId: randomUUID(),
        sender: "sender@example.test",
        content: "",
        sentAt: new Date("2026-01-01T00:00:00.000Z"),
      };
    }

    function createAttachment(messageId: string) {
      return prisma.messageAttachment.create({
        data: { messageId, filename: "notes.txt", mimeType: "text/plain" },
      });
    }

    test("defaults omitted recipients to an empty array and preserves supplied recipients", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const first = await prisma.message.create({ data: messageData(source) });
      const recipients = ["first@example.test", "second@example.test"];
      const second = await prisma.message.create({ data: { ...messageData(source), recipients } });

      expect(first).toMatchObject({ recipients: [], sourceSpaceId: null, content: "" });
      expect(second).toMatchObject({ recipients, sourceSpaceId: null, content: "" });
    });

    test("rejects an explicit SQL NULL for recipients", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const data = messageData(source);

      await expect(prisma.$executeRaw`
        INSERT INTO messages (user_id, source_id, external_id, sender, recipients, content, sent_at)
        VALUES (
          ${data.userId}::uuid, ${data.sourceId}::uuid, ${data.externalId},
          ${data.sender}, NULL, ${data.content}, ${data.sentAt}
        )
      `).rejects.toMatchObject({
        code: "P2010",
        meta: { driverAdapterError: { cause: { originalCode: "23502" } } },
      });
    });

    test("stores an empty array when SQL omits recipients", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const data = messageData(source);

      await expect(prisma.$queryRaw`
        INSERT INTO messages (user_id, source_id, external_id, sender, content, sent_at)
        VALUES (
          ${data.userId}::uuid, ${data.sourceId}::uuid, ${data.externalId},
          ${data.sender}, ${data.content}, ${data.sentAt}
        )
        RETURNING recipients
      `).resolves.toEqual([{ recipients: [] }]);
    });

    test("defaults message processing state and accepts processed and failed", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const message = await prisma.message.create({ data: messageData(source) });
      expect(message).toMatchObject({ processingStatus: "pending", normalizerVersion: 1, processedAt: null });

      const processedAt = new Date("2026-01-01T01:00:00.137Z");
      await expect(prisma.message.update({
        where: { id: message.id }, data: { processingStatus: "processed", processedAt },
      })).resolves.toMatchObject({ processingStatus: "processed", processedAt });
      await expect(prisma.message.create({
        data: { ...messageData(source), processingStatus: "failed" },
      })).resolves.toMatchObject({ processingStatus: "failed" });
    });

    test("rejects an invalid message processing status in PostgreSQL", async () => {
      await expect(prisma.$queryRaw`SELECT 'unknown'::"MessageProcessingStatus"`).rejects.toMatchObject({
        code: "P2010",
        meta: { driverAdapterError: { cause: { originalCode: "22P02" } } },
      });
    });

    test("rejects duplicate external IDs within the same source", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const data = messageData(source);
      await prisma.message.create({ data });
      await expect(prisma.message.create({ data })).rejects.toMatchObject({ code: "P2002" });
    });

    test("allows the same external ID in different sources", async () => {
      const user = await createUser();
      const first = await createSource(user.id);
      const second = await createSource(user.id);
      const { externalId } = await prisma.message.create({ data: messageData(first) });
      await expect(prisma.message.create({ data: { ...messageData(second), externalId } }))
        .resolves.toMatchObject({ sourceId: second.id, externalId });
    });

    // Known gap: application code must verify source ownership before writing messages.
    test("independent foreign keys currently allow a mismatched source owner", async () => {
      const owner = await createUser();
      const otherUser = await createUser();
      const source = await createSource(owner.id);
      await expect(prisma.message.create({ data: { ...messageData(source), userId: otherUser.id } }))
        .resolves.toMatchObject({ userId: otherUser.id, sourceId: source.id });
    });

    test("deleting a source removes its messages and attachments", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const message = await prisma.message.create({ data: messageData(source) });
      const attachment = await createAttachment(message.id);

      await prisma.source.delete({ where: { id: source.id } });

      await expect(prisma.message.findUnique({ where: { id: message.id } })).resolves.toBeNull();
      await expect(prisma.messageAttachment.findUnique({ where: { id: attachment.id } })).resolves.toBeNull();
    });

    test("deleting a source space clears the space ID and keeps the message", async () => {
      const user = await createUser();
      const source = await createSource(user.id, "google_chat");
      const space = await prisma.sourceSpace.create({
        data: { sourceId: source.id, externalSpaceId: randomUUID() },
      });
      const message = await prisma.message.create({
        data: { ...messageData(source), sourceSpaceId: space.id },
      });

      await prisma.sourceSpace.delete({ where: { id: space.id } });

      await expect(prisma.message.findUnique({ where: { id: message.id } }))
        .resolves.toMatchObject({ id: message.id, sourceSpaceId: null });
    });

    test("deleting a user removes their messages", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const message = await prisma.message.create({ data: messageData(source) });

      await prisma.user.delete({ where: { id: user.id } });

      await expect(prisma.message.findUnique({ where: { id: message.id } })).resolves.toBeNull();
    });

    test("stores attachments with optional size and external ID omitted", async () => {
      const user = await createUser();
      const source = await createSource(user.id);
      const message = await prisma.message.create({ data: messageData(source) });
      const { id } = await createAttachment(message.id);

      await expect(prisma.messageAttachment.findUniqueOrThrow({ where: { id } }))
        .resolves.toMatchObject({ messageId: message.id, sizeBytes: null, externalAttachmentId: null });
    });
  },
);
