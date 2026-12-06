import { existsSync, readdirSync, readFileSync } from "node:fs";
import { CATEGORIES } from "@clarion/ai";
import { expect, test } from "vitest";
import type { GmailMessage, GmailMessagePart } from "../src/modules/gmail/gmail-client.js";

const root = new URL("./fixtures/", import.meta.url);
const corpus = new URL("email/", root);
const folders = readdirSync(corpus, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const key: Record<string, { category: string }> =
  JSON.parse(readFileSync(new URL("classification-key.json", root), "utf8"));
const allowedDomains = new Set(["example.com", "example.org", "example.net"]);
const emailAddress = /[a-z0-9._%+-]+@([a-z0-9.-]+\.[a-z]{2,})/gi;

function decodedText(part?: GmailMessagePart): string[] {
  if (!part) {
    return [];
  }
  const data = part.body?.data;
  const body = data ? [Buffer.from(data, "base64url").toString("utf8")] : [];
  return [...body, ...(part.parts ?? []).flatMap(decodedText)];
}

test("the answer key covers every category at least twice", () => {
  for (const category of CATEGORIES) {
    const count = Object.values(key).filter((entry) => entry.category === category).length;
    expect(count, category).toBeGreaterThanOrEqual(2);
  }
});

test("every labeled fixture includes the three required files", () => {
  for (const name of folders) {
    for (const file of ["raw.json", "expected.json", "README.md"]) {
      expect(existsSync(new URL(`${name}/${file}`, corpus)), `${name}/${file}`).toBe(true);
    }
  }
});

test("fixture addresses use only the allowed example domains, including decoded payloads", () => {
  for (const name of folders) {
    const raw = readFileSync(new URL(`${name}/raw.json`, corpus), "utf8");
    const message: GmailMessage = JSON.parse(raw);
    const texts = [raw, ...decodedText(message.payload)];
    for (const file of ["expected.json", "README.md"]) {
      texts.push(readFileSync(new URL(`${name}/${file}`, corpus), "utf8"));
    }
    const disallowed = texts.flatMap((text) => [...text.matchAll(emailAddress)])
      .filter(([, domain]) => !allowedDomains.has(domain.toLowerCase()));
    expect(disallowed.length, name).toBe(0);
  }
});
