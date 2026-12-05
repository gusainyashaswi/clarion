import { expect, test } from "vitest";
import type { GmailMessage, GmailMessagePart } from "../src/modules/gmail/gmail-client.js";
import { normalizeGmailMessage } from "../src/modules/gmail/gmail-normalize.js";

const connectedAccountId = "fixture-account";
const timestamp = new Date("2026-12-06T02:00:00.000Z");

function textPart(content: string, mimeType = "text/plain"): GmailMessagePart {
  return { mimeType, body: { data: Buffer.from(content).toString("base64url") } };
}

function message(payload: GmailMessagePart = textPart("Hello"), overrides: Partial<GmailMessage> = {}): GmailMessage {
  return { id: "message-id", threadId: "conversation-id", internalDate: String(timestamp.getTime()), payload, ...overrides };
}

function normalize(raw: GmailMessage) {
  return normalizeGmailMessage(raw, { connectedAccountId });
}

test("normalizes a plain-text message using case-insensitive headers and internalDate", () => {
  const raw = message({
    ...textPart("  Hello   world \r\n  See you  "),
    headers: [
      { name: "fRoM", value: " Sender@Example.Test " },
      { name: "TO", value: "Recipient@Example.Test" },
      { name: "subject", value: "  Updates  " },
      { name: "DATE", value: "Mon, 01 Jan 2024 00:00:00 +0000" },
    ],
  });
  expect(normalize(raw)).toEqual({
    source: "gmail", connectedAccountId, externalId: "message-id", conversationId: "conversation-id",
    sender: "sender@example.test", recipients: ["recipient@example.test"], subject: "Updates",
    timestamp, content: "Hello world\nSee you", attachments: [],
    metadata: { labelIds: [], snippetLength: 0 },
  });
});

test("extracts a lowercase address from a named sender", () => {
  const raw = message({ headers: [{ name: "From", value: "Name <Person@EXAMPLE.Test>" }] });
  expect(normalize(raw).sender).toBe("person@example.test");
});

test("falls back to the trimmed sender when parsing fails", () => {
  const raw = message({ headers: [{ name: "From", value: "  Mail Delivery System  " }] });
  expect(normalize(raw).sender).toBe("Mail Delivery System");
});

test("combines and deduplicates To and Cc addresses in order", () => {
  const raw = message({
    headers: [
      { name: "To", value: '"Last, First" <First@Example.Test>, second@example.test' },
      { name: "Cc", value: "FIRST@example.test, Third <THIRD@example.test>, SECOND@example.test" },
    ],
  });
  expect(normalize(raw).recipients).toEqual([
    "first@example.test", "second@example.test", "third@example.test",
  ]);
});

test("defaults a missing subject to null", () => {
  expect(normalize(message()).subject).toBeNull();
});

test("prefers plain text within nested multipart messages", () => {
  const raw = message({
    mimeType: "multipart/mixed",
    parts: [{ mimeType: "multipart/alternative", parts: [textPart("<p>HTML</p>", "text/html"), textPart("Plain")] }],
  });
  expect(normalize(raw).content).toBe("Plain");
});

test("converts HTML to text and decodes the supported entities", () => {
  const raw = message(textPart(
    '<style>private style</style><div title="private > attribute">Hello&nbsp; &amp; all</div>' +
    '<script>private script</script><p>&lt;yes&gt; &quot;ok&quot; &#39;done&#39;<br>Next</p>',
    "text/html",
  ));
  expect(normalize(raw).content).toBe('Hello & all\n\n<yes> "ok" \'done\'\nNext');
});

test.each([
  ["drop quoted lines", "First\n> Old\n  > Also old\nLast", "First\nLast"],
  ["stop at a wrote marker", "New text\nOn Sun, Dec 6, 2026 Alice wrote:\nOld text", "New text"],
  ["stop at an original-message marker", "New text\n-----Original Message-----\nOld text", "New text"],
])("%s", (_label, content, expected) => {
  expect(normalize(message(textPart(content))).content).toBe(expected);
});

test("defaults missing bodies to empty text", () => {
  expect(normalize(message({ mimeType: "text/plain" })).content).toBe("");
  expect(normalize(message(undefined, { payload: undefined })).content).toBe("");
});

test("treats invalid base64url as empty content", () => {
  const raw = message({ mimeType: "text/plain", body: { data: "aGVsbG8!" } });
  expect(normalize(raw).content).toBe("");
});

test("accepts padded base64url and UTF-8 text", () => {
  const content = "Gmail 🌐";
  const data = Buffer.from(content).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
  expect(normalize(message({ mimeType: "text/plain", body: { data } })).content).toBe(content);
});

test("keeps only attachment metadata and excludes attachment content", () => {
  const attachment = { ...textPart("attachment data"), filename: "notes.txt" };
  attachment.body = { ...attachment.body, attachmentId: "attachment-id", size: 15 };
  const result = normalize(message({ mimeType: "multipart/mixed", parts: [attachment, textPart("Body")] }));
  expect(result.attachments).toEqual([{
    filename: "notes.txt", mimeType: "text/plain", sizeBytes: 15, attachmentId: "attachment-id",
  }]);
  expect(result.content).toBe("Body");
  expect(JSON.stringify(result)).not.toContain(attachment.body.data);
});

test("throws a generic error when internalDate is missing", () => {
  const raw = message(textPart("sensitive fixture body"), { internalDate: undefined });
  expect(() => normalize(raw)).toThrow(/^Gmail message has a missing or invalid internalDate$/);
});

test("keeps label IDs and snippet length without snippet text", () => {
  const snippet = "private fixture snippet";
  const result = normalize(message(textPart("Body"), { labelIds: ["INBOX", "UNREAD"], snippet }));
  expect(result.metadata).toEqual({ labelIds: ["INBOX", "UNREAD"], snippetLength: snippet.length });
  expect(JSON.stringify(result)).not.toContain(snippet);
});

test("omits credentials and unlisted headers from the normalized output", () => {
  const raw = {
    ...message({
      ...textPart("Body"),
      headers: [{ name: "Authorization", value: "private-header-fixture" }],
    }),
    token: "access-fixture",
    password: "password-fixture",
    credential: "credential-fixture",
  };
  expect(JSON.stringify(normalize(raw))).not.toMatch(/token|password|credential|private-header-fixture/i);
});
