import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { createApp } from "../src/index.js";

afterEach(() => vi.unstubAllEnvs());

async function getDevPage(environment: "development" | "production" | "test") {
  vi.stubEnv("NODE_ENV", environment);
  const server = createServer(createApp()).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP server address");
    }
    const response = await fetch(`http://127.0.0.1:${address.port}/dev`);
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: await response.text(),
    };
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("serves the development test page as HTML", async () => {
  const response = await getDevPage("development");
  expect(response.status).toBe(200);
  expect(response.contentType).toBe("text/html; charset=utf-8");
  expect(response.body).toEqual(readFileSync(new URL("../public/dev.html", import.meta.url), "utf8"));
});

test("never includes configured secret values in the page", async () => {
  const response = await getDevPage("development");
  for (const name of ["DATABASE_URL", "GOOGLE_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY"]) {
    const value = process.env[name];
    if (!value) {
      throw new Error(`Expected the ${name} fixture to be set`);
    }
    expect(response.body.includes(value), name).toBe(false);
  }
});

test("has no external script or stylesheet references", async () => {
  const { body } = await getDevPage("development");
  expect(body).not.toMatch(/\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
  expect(body).not.toMatch(/<(?:script|link)\b[^>]*\b(?:src|href)\s*=/i);
});

test.each(["production", "test"] as const)("returns the normal JSON 404 in %s", async (environment) => {
  const response = await getDevPage(environment);
  expect(response.status).toBe(404);
  expect(response.contentType).toContain("application/json");
  expect(JSON.parse(response.body)).toEqual({
    error: { code: "NOT_FOUND", message: "Route not found" },
  });
});

test("inserts response text with textContent instead of innerHTML", () => {
  const html = readFileSync(new URL("../public/dev.html", import.meta.url), "utf8");
  expect(html).toContain("textContent");
  expect(html).not.toContain("innerHTML");
});

test("shows one records panel with an unchecked duplicate filter", async () => {
  const { body } = await getDevPage("development");
  expect(body).toMatch(/<section id="records">\s*<h2>Records<\/h2>/);
  expect(body).toContain('<input id="show-duplicates" type="checkbox"> Show flagged duplicates');
  expect(body).toContain('timeZone: displayZone');
  expect(body).toContain('const displayZone = "Asia/Kolkata"');
  expect(body).not.toContain("innerHTML");
});

test("provides inline record correction controls without injecting response HTML", async () => {
  const { body } = await getDevPage("development");
  expect(body).toContain('toggle.textContent = "Correct"');
  expect(body).toContain('save.textContent = "Save"');
  expect(body).toContain('revert.textContent = "Revert"');
  expect(body).not.toContain("innerHTML");
});

test("shows a search form and renders results as text", async () => {
  const { body } = await getDevPage("development");
  expect(body).toMatch(/<section id="search">\s*<h2>Search<\/h2>/);
  expect(body).toContain('name="q" type="search"');
  expect(body).toContain('name="source"');
  expect(body).toContain('name="includeDuplicates" type="checkbox"');
  expect(body).toContain("excerpt.textContent = match.excerpt");
  expect(body).not.toContain("innerHTML");
});

test("shows an Ask panel below Search with a bounded question and follow-up checkbox", async () => {
  const { body } = await getDevPage("development");
  expect(body).toMatch(/<section id="search">[\s\S]*?<section id="ask">\s*<h2>Ask<\/h2>/);
  expect(body).toContain('name="question" type="text" required maxlength="500"');
  expect(body).toContain('name="followUp" type="checkbox"> Follow-up to my last question');
  expect(body).toContain('<button type="submit">Ask</button>');
});

test("posts a question with same-origin credentials and renders citations as text", () => {
  const html = readFileSync(new URL("../public/dev.html", import.meta.url), "utf8");
  expect(html).toContain('api("/api/v1/assistant/answer", {\n          method: "POST"');
  expect(html).toContain('credentials: "same-origin"');
  expect(html).toContain("question: askForm.elements.question.value");
  expect(html).toContain("followUp: askForm.elements.followUp.checked");
  expect(html).toContain("paragraph.textContent = sentence.text");
  expect(html).toContain("label.textContent");
  expect(html).toContain("item.textContent = fields.join");
  expect(html).not.toContain("innerHTML");
  expect(html).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
});

test("maps all supported no-answer reasons and uses a fixed fallback", () => {
  const html = readFileSync(new URL("../public/dev.html", import.meta.url), "utf8");
  for (const code of ["NO_ROUTE", "NO_RESULTS", "MODEL_DECLINED", "CITATION_REJECTED", "NO_MEMORY", "MEMORY_EXHAUSTED"]) {
    expect(html).toContain(`["${code}",`);
  }
  expect(html).toContain("noAnswerReasons.get(body.reason)");
  expect(html).toContain(': "No answer"');
});

test("shows read-only pipeline and reminders panels and renders them as text", async () => {
  const { body } = await getDevPage("development");
  expect(body).toContain("<h2>Last pipeline run</h2>");
  expect(body).toContain("<h2>Upcoming in 48 hours</h2>");
  expect(body).toContain('endpoint: "/api/v1/pipeline/last-run"');
  expect(body).toContain('endpoint: "/api/v1/records/upcoming?hours=48"');
  expect(body).toContain('empty.title = "No runs yet."');
  expect(body).toContain("No pipeline runs yet.");
  expect(body).toContain("No upcoming items in the next 48 hours.");
  expect(body).not.toContain("innerHTML");
});

test("provides responsive themes and polite status announcements", () => {
  const html = readFileSync(new URL("../public/dev.html", import.meta.url), "utf8");
  const statusRegions = [...html.matchAll(/<[^>]+role="status"[^>]*>/g)];
  expect(statusRegions).not.toHaveLength(0);
  for (const [region] of statusRegions) {
    expect(region).toContain('aria-live="polite"');
  }
  expect(html).toMatch(/color-scheme:\s*light dark/);
  expect(html).toMatch(/@media\s*\(prefers-color-scheme:\s*dark\)/);
  expect(html).toMatch(/@media\s*\(width\s*>\s*900px\)/);
});

test("associates visible labels with static inputs and inline correction controls", () => {
  const html = readFileSync(new URL("../public/dev.html", import.meta.url), "utf8");
  const inputs = [...html.matchAll(/<input\b[^>]*>/g)];
  expect(inputs).not.toHaveLength(0);
  for (const [input] of inputs) {
    const id = input.match(/\sid="([^"]+)"/)?.[1];
    expect(id, input).toBeDefined();
    expect(html).toContain(`for="${id}"`);
  }
  expect(html).toContain("fieldLabel.htmlFor = field.id");
  expect(html).toContain("valueLabel.htmlFor = value.id");
});

test("shows read-only token expiry and its reconnect reminder as text", async () => {
  const { body } = await getDevPage("development");
  expect(body).toContain("<h3>Token expiry</h3>");
  expect(body).toContain('api("/api/v1/accounts/token-status")');
  expect(body).toContain("void refreshTokenExpiry(request)");
  expect(body).toContain('tokenExpiryStatus.textContent = "Reconnect on this page before the token expires, or the daily run will stop."');
  expect(body).toContain("badge(entry.state)");
  expect(body).not.toContain("innerHTML");
});
