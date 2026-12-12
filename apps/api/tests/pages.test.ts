import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";

const app = createApp({ env: { NODE_ENV: "production" } });
const server = createServer(app);

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
});

afterAll(() => new Promise<void>((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

async function get(path: string) {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
  return { status: response.status, type: response.headers.get("content-type"), body: await response.text() };
}

test("serves both labelled account forms and accessible tabs in production", async () => {
  const page = await get("/");
  expect(page).toMatchObject({ status: 200, type: "text/html; charset=utf-8" });
  expect(page.body).toContain("Your mail and school chat, organized.");
  expect(page.body).toMatch(/role="tab" aria-selected="true"[^>]*>Sign up<\/button>/);
  expect(page.body).toMatch(/role="tab" aria-selected="false"[^>]*>Log in<\/button>/);
  expect(page.body).toContain('<form action="/api/v1/auth/register" method="post">');
  expect(page.body).toContain('<form action="/api/v1/auth/login" method="post">');
  expect(page.body).toContain('minlength="12"');
  for (const id of ["signup-email", "signup-password", "login-email", "login-password"]) {
    expect(page.body).toContain(`<label for="${id}">`);
    expect(page.body).toContain(`<input id="${id}"`);
  }
  expect(page.body).toContain('role="status" aria-live="polite"');
});

test("serves the dashboard and sign-out control in production", async () => {
  const page = await get("/dashboard");
  expect(page).toMatchObject({ status: 200, type: "text/html; charset=utf-8" });
  expect(page.body).toContain('id="sign-out" class="secondary">Sign out</button>');
  expect(page.body).toContain('id="session-email"');
});

test("shows upcoming controls and a Monday-first calendar on the dashboard", async () => {
  const { body } = await get("/dashboard");
  expect(body).toContain('<h2 id="upcoming-heading">Upcoming</h2>');
  expect(body).toContain('<input id="show-hidden" type="checkbox" role="switch"> Show hidden');
  expect(body).toContain('<h2 id="calendar-heading">Calendar</h2>');
  expect(body).toMatch(/<button id="calendar-previous"[^>]*>Previous<\/button>/);
  expect(body).toMatch(/<button id="calendar-next"[^>]*>Next<\/button>/);
  expect([...body.matchAll(/<th scope="col"><abbr title="([^"]+)"/g)].map((match) => match[1])).toEqual([
    "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  ]);
  expect(body).toContain("Nothing due in the next 48 hours.");
  expect(body).toContain("No followed events this month.");
});

test("places Ask, Search, and Status below Upcoming and Calendar with labelled controls", async () => {
  const { body } = await get("/dashboard");
  expect([...body.matchAll(/<h2\b[^>]*>([^<]+)<\/h2>/g)].map((match) => match[1])).toEqual([
    "Upcoming", "Calendar", "Ask", "Search", "Status",
  ]);
  expect(body).toContain('<input id="ask-question" name="question" type="text" maxlength="500" required>');
  expect(body).toContain('<input name="followUp" type="checkbox"> Follow-up to my last question');
  expect(body).toContain('<select id="search-source" name="source">');
  expect([...body.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map(([, value, label]) => [value, label])).toEqual([
    ["message", "Messages"], ["event", "Events"], ["opportunity", "Opportunities"],
  ]);
  expect(body).toContain('<input name="includeDuplicates" type="checkbox"> Include hidden');
  expect(body).toMatch(/<button id="run-now"[^>]*>Run now<\/button>/);
  expect(body).toContain('id="run-status" role="status" aria-live="polite"');
  expect(body).toContain('href="/dev"');
});

test("dashboard script uses the existing panel routes and defines safe polling bounds and answer reasons", async () => {
  const { body } = await get("/assets/clarion.js");
  for (const route of ["/api/v1/assistant/answer", "/api/v1/search?", "/api/v1/pipeline/last-run",
    "/api/v1/pipeline/run", "/api/v1/accounts/token-status"]) {
    expect(body).toContain(route);
  }
  const reasons = body.match(/const noAnswerReasons = new Map\(\[([\s\S]*?)\]\);/)?.[1] ?? "";
  expect([...reasons.matchAll(/\["([A-Z_]+)", /g)].map(([, code]) => code)).toEqual([
    "NO_ROUTE", "NO_RESULTS", "MODEL_DECLINED", "CITATION_REJECTED", "NO_MEMORY", "MEMORY_EXHAUSTED",
  ]);
  expect(body).toContain('answered ? "Answered" : "No answer"');
  expect(body).toContain("const pollIntervalMs = 5_000;");
  expect(body).toContain("const pollLimitMs = 5 * 60_000;");
  expect(body).toContain("setTimeout(stopWaiting, pollIntervalMs)");
  expect(body).toContain("AbortSignal.timeout(pollLimitMs)");
  expect(body).toContain("clearTimeout(timer)");
  expect(body).toContain("Run is still going. Refresh to check its status.");
});

test("checks for an active run on page load without starting a new one", async () => {
  const { body } = await get("/assets/clarion.js");
  const loadStatus = body.slice(body.indexOf("async function loadStatus"), body.indexOf('runButton.addEventListener("click"'));
  const pageShow = body.slice(body.indexOf('window.addEventListener("pageshow"'), body.indexOf('signOut.addEventListener("click"'));
  expect(pageShow).toContain("void loadStatus(statusPage.signal)");
  expect(loadStatus).toContain("await refreshLastRun(signal, runStatus)");
  expect(loadStatus).toMatch(/run\?\.status === "running"[\s\S]*?await pollRun\(signal\)/);
  expect(loadStatus + pageShow).not.toContain('"/api/v1/pipeline/run"');
});

test("disables Run now before posting and keeps it disabled while polling a busy run", async () => {
  const { body } = await get("/assets/clarion.js");
  const handler = body.slice(body.indexOf('runButton.addEventListener("click"'), body.indexOf('window.addEventListener("pagehide"'));
  expect(handler).toMatch(/if \(runButton\.disabled\) return;[\s\S]*?runButton\.disabled = true;[\s\S]*?authRequest\("\/api\/v1\/pipeline\/run"/);
  expect(handler).toMatch(/PIPELINE_BUSY"\) \{\s*runStatus\.textContent = "A run is already in progress\.";\s*await pollRun\(signal\);/);
  expect(handler).toMatch(/finally \{\s*if \(!signal\.aborted\) runButton\.disabled = false;/);
});

test("dashboard styles use theme variables for color", async () => {
  const { body } = await get("/assets/clarion.css");
  const styles = body.slice(body.indexOf(".dashboard-panels:not"), body.indexOf(".badge {"));
  const colors = [...styles.matchAll(/(?:background|color|border(?:-color)?):\s*([^;}]+)/g)];
  expect(colors.length).toBeGreaterThan(0);
  for (const [, value] of colors) expect(value.trim()).toMatch(/^(?:1px solid )?var\(--[\w-]+\)$/);
});

test("serves the shared warm theme with a dark palette and visible focus", async () => {
  const css = await get("/assets/clarion.css");
  expect(css).toMatchObject({ status: 200, type: "text/css; charset=utf-8" });
  const light = css.body.match(/^:root\s*\{([^}]+)\}/)?.[1];
  expect(light).toContain("--background: #fdf0d5;");
  expect(light).toContain("--accent: #780000;");
  expect(light).toContain("color-scheme: light;");
  expect(css.body).toContain("background: var(--background);");
  expect(css.body).toContain("background: var(--accent);");
  expect(css.body).not.toContain("prefers-color-scheme");
  const dark = css.body.match(/^:root\[data-theme="dark"\]\s*\{([^}]+)\}/m)?.[1];
  expect(dark).toContain("color-scheme: dark;");
  expect(dark).toContain("--background: #1d1816;");
  expect(dark).toContain("--accent: #ff6b6b;");
  expect(css.body.match(/color-scheme:\s*dark/g)).toHaveLength(1);
  expect(css.body).toContain(":focus-visible");
  expect(css.body).not.toMatch(/@import|url\(/i);
});

test("uses system typography and caps the dashboard and header only above 2000px", async () => {
  const { body } = await get("/assets/clarion.css");
  expect(body).not.toMatch(/@font-face|@import|url\(/i);
  expect(body).toContain('--font-heading: Georgia, "Times New Roman", serif;');
  expect(body).toContain('--font-body: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;');
  expect(body).toContain("font-family: var(--font-body);");
  expect(body).toMatch(/h1, h2, h3, \.brand\s*\{\s*font-family: var\(--font-heading\);/);
  expect([...body.matchAll(/\.shell\s*\{([^}]+)\}/g)].map(([, rule]) => rule.trim())).toEqual([
    "width: 100%; padding-inline: 24px; margin-inline: auto;",
    "max-width: 1800px;",
  ]);
  expect(body).toMatch(/@media \(width > 2000px\)\s*\{\s*\.shell\s*\{\s*max-width: 1800px;/);
  expect(body).toMatch(/\.auth-layout\s*\{\s*width: min\(420px, calc\(100% - 2rem\)\);\s*margin-inline: auto;/);
});

test("preserves the light and dark theme color tokens", async () => {
  const { body } = await get("/assets/clarion.css");
  const light = body.match(/^:root\s*\{([^}]+)\}/)?.[1] ?? "";
  const dark = body.match(/^:root\[data-theme="dark"\]\s*\{([^}]+)\}/m)?.[1] ?? "";
  const colors = (theme: string) => Object.fromEntries([...theme.matchAll(/--([\w-]+): (#[\da-f]+);/g)]
    .map(([, name, value]) => [name, value]));
  expect(colors(light)).toEqual({
    background: "#fdf0d5", text: "#1c1917", muted: "#60544c", surface: "#fffdf9",
    border: "#d7ccc1", "input-border": "#887568", accent: "#780000", "accent-text": "#ffffff",
    "badge-ok-bg": "#e2f4e7", "badge-ok-text": "#215934", "badge-soon-bg": "#f9edcd", "badge-soon-text": "#684600",
    "badge-failed-bg": "#fae5e2", "badge-failed-text": "#851e1e", "badge-neutral-bg": "#eee9e3",
    "badge-neutral-text": "#4f453e", shadow: "#35201518",
  });
  expect(colors(dark)).toEqual({
    background: "#1d1816", text: "#f6eee8", muted: "#c9b9ad", surface: "#28201d",
    border: "#52443c", "input-border": "#a28778", accent: "#ff6b6b", "accent-text": "#2f0909",
    "badge-ok-bg": "#233b2a", "badge-ok-text": "#a6e3b3", "badge-soon-bg": "#4a371c", "badge-soon-text": "#f9d58b",
    "badge-failed-bg": "#482522", "badge-failed-text": "#ffb8ad", "badge-neutral-bg": "#40352f",
    "badge-neutral-text": "#e5d5c9", shadow: "#00000042",
  });
  expect(light).toContain("--focus: var(--accent);");
});

test("serves shared JavaScript with known error messages and the existing auth endpoints", async () => {
  const script = await get("/assets/clarion.js");
  expect(script).toMatchObject({ status: 200, type: expect.stringMatching(/^(?:text|application)\/javascript\b/) });
  for (const value of [
    "EMAIL_TAKEN", "INVALID_CREDENTIALS", "VALIDATION_ERROR", "Something went wrong. Try again.",
    "/api/v1/auth/register", "/api/v1/auth/login", "/api/v1/auth/me", "/api/v1/auth/logout",
  ]) expect(script.body).toContain(value);
  expect(script.body).toContain("email.textContent = user.email");
  expect(script.body).not.toMatch(/innerHTML|<script|https?:\/\/|data-theme|dataset\.theme/i);
});

test("both pages use only the shared local assets and contain no inline scripting", async () => {
  for (const path of ["/", "/dashboard"]) {
    const { body } = await get(path);
    expect(body.match(/<(?:script|link)\b[^>]*>/gi)).toEqual([
      '<link rel="stylesheet" href="/assets/clarion.css">',
      '<script src="/assets/clarion.js" defer>',
    ]);
    expect(body).toContain('<script src="/assets/clarion.js" defer></script>');
    expect(body).not.toMatch(/innerHTML|https?:\/\/|\son[a-z]+\s*=|\bdata-theme\s*=/i);
  }
});

test("adds only the four specified page routes and preserves the API route list", () => {
  const source = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  const prefixes = [...source.matchAll(/app\.use\("(\/api\/v1\/[^"]+)"/g)].map(([, prefix]) => prefix);
  expect(prefixes).toEqual([
    "/api/v1/auth", "/api/v1/accounts", "/api/v1/chat", "/api/v1/sync", "/api/v1/messages",
    "/api/v1/records", "/api/v1/search", "/api/v1/assistant", "/api/v1/pipeline",
  ]);
  const stack = app.router.stack;
  const paths = (layers: typeof stack) => layers.flatMap(({ route }) =>
    route ? Object.keys(route.methods).map((method) => `${method} ${route.path}`) : [],
  );
  expect(paths(stack).filter((path) => !path.includes("/__test__/"))).toEqual([
    "get /health", "get /ready", "get /", "get /dashboard", "get /assets/clarion.css", "get /assets/clarion.js",
  ]);
  expect(stack.filter(({ handle }) => Array.isArray(handle.stack)).map(({ handle }) => paths(handle.stack))).toEqual([
    ["post /register", "post /login", "post /logout", "get /me"],
    ["get /google/connect", "get /google/callback", "get /", "get /token-status", "delete /:id"],
    ["get /connect", "get /callback", "post /sync"],
    ["post /:accountId"],
    ["get /summary"],
    ["get /events", "get /opportunities", "get /calendar", "get /upcoming", "get /:kind/:id/source", "post /:kind/:id/interest",
      "post /:kind/:id/review", "post /:kind/:id/corrections", "get /:kind/:id/corrections", "post /:kind/:id/corrections/:field/revert"],
    ["get /"],
    ["post /answer"],
    ["get /last-run", "post /run"],
  ]);
});
