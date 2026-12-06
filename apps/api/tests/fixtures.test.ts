import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import type { GmailMessage, GmailMessagePart } from "../src/modules/gmail/gmail-client.js";
import { normalizeGmailMessage } from "../src/modules/gmail/gmail-normalize.js";
import { extractUrls } from "../src/modules/messages/url-extract.js";

const corpus = new URL("./fixtures/email/", import.meta.url);

function embeddedImages(part?: GmailMessagePart): string[] {
  if (!part) {
    return [];
  }
  const data = part.mimeType?.startsWith("image/") ? part.body?.data : undefined;
  return [...(data ? [data] : []), ...(part.parts ?? []).flatMap(embeddedImages)];
}

for (const entry of readdirSync(corpus, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
  test(entry.name, () => {
    const folder = new URL(`${entry.name}/`, corpus);
    const read = (name: string) => readFileSync(new URL(name, folder), "utf8");
    expect(read("README.md").trim().length > 0, "Fixture is documented").toBe(true);

    const raw: GmailMessage = JSON.parse(read("raw.json"));
    const { urls, content: expectedContent, ...expected } = JSON.parse(read("expected.json"));
    const {
      sender, recipients, subject, content, timestamp, conversationId, externalId, attachments,
    } = normalizeGmailMessage(raw, { connectedAccountId: "fixture-account" });
    const normalized = {
      sender, recipients, subject, timestamp: timestamp.toISOString(), conversationId, externalId, attachments,
    };

    // Report only which check failed. Fixture payloads and normalized content stay out of test output.
    expect.soft(isDeepStrictEqual(normalized, expected), "Normalized fields match").toBe(true);
    expect.soft(isDeepStrictEqual(extractUrls(content), urls), "Extracted URLs and offsets match").toBe(true);
    expect.soft(content === expectedContent, "Normalized content matches exactly").toBe(true);
    const leaksImage = /data:image\/[^\s;,]+;base64,/i.test(content) ||
      embeddedImages(raw.payload).some((data) => content.includes(data));
    expect.soft(leaksImage, "Content has no base64 image data").toBe(false);
    expect.soft(/content-type:/i.test(content), "Content has no MIME header lines").toBe(false);
  });
}
