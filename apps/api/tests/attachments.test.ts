import { randomUUID } from "node:crypto";
import { prisma } from "@clarion/database";
import { afterAll, afterEach, expect, test } from "vitest";
import { normalizeGmailMessage } from "../src/modules/gmail/gmail-normalize.js";
import { insertAttachmentsForMessages } from "../src/modules/messages/messages.repository.js";

const userIds: string[] = [];
const metadata = {
  filename: "fixture.pdf",
  mimeType: "application/pdf",
  sizeBytes: 47,
  externalAttachmentId: "fixture-provider-attachment",
};

async function createUser() {
  const user = await prisma.user.create({ data: { email: `attachments-${randomUUID()}@example.test` } });
  userIds.push(user.id);
  return user.id;
}

async function fixture() {
  const userId = await createUser();
  const { id: sourceId } = await prisma.source.create({
    data: { userId, provider: "gmail", externalAccountId: randomUUID() },
  });
  const { id: messageId } = await prisma.message.create({
    data: { userId, sourceId, externalId: randomUUID(), sentAt: new Date(), sender: "", content: "" },
  });
  return { ...metadata, userId, messageId };
}

afterEach(async () => {
  await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
});

afterAll(() => prisma.$disconnect());

test("normalizes named parts as attachment metadata and skips missing filenames", () => {
  const body = { size: 47, attachmentId: metadata.externalAttachmentId, data: "cHJpdmF0ZQ" };
  const message = normalizeGmailMessage({
    id: "fixture-message", threadId: "fixture-thread", internalDate: "1780000000000",
    payload: { parts: [
      { filename: metadata.filename, mimeType: metadata.mimeType, body },
      { mimeType: metadata.mimeType, body },
    ] },
  }, { connectedAccountId: "fixture-account" });

  expect(message.attachments).toEqual([{
    filename: metadata.filename, mimeType: metadata.mimeType, sizeBytes: 47,
    attachmentId: metadata.externalAttachmentId,
  }]);
});

test("rejects a batch with a foreign owner before inserting any attachments", async () => {
  const row = await fixture();
  const otherUser = await createUser();
  await expect(insertAttachmentsForMessages([row, { ...row, userId: otherUser }]))
    .rejects.toThrow("Attachment user does not match the message owner");
  expect(await prisma.messageAttachment.count({ where: { messageId: row.messageId } })).toBe(0);
});

test("retains repeated null IDs and skips blank filenames", async () => {
  const row = { ...await fixture(), externalAttachmentId: null };
  await expect(insertAttachmentsForMessages([row, { ...row, filename: " " }])).resolves.toBe(1);
  await expect(insertAttachmentsForMessages([row])).resolves.toBe(1);
  expect(await prisma.messageAttachment.count({
    where: { messageId: row.messageId, externalAttachmentId: null },
  })).toBe(2);
});

test("deduplicates non-null IDs within a batch and across concurrent writes", async () => {
  const row = await fixture();
  const counts = await Promise.all([
    insertAttachmentsForMessages([row, row]),
    insertAttachmentsForMessages([row]),
  ]);
  expect(counts.sort()).toEqual([0, 1]);
  expect(await prisma.messageAttachment.count({ where: { messageId: row.messageId } })).toBe(1);
});
