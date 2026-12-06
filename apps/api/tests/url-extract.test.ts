import { expect, test } from "vitest";
import { extractUrls } from "../src/modules/messages/url-extract.js";

test("extracts a link with its host and original offset", () => {
  expect(extractUrls("Apply at https://EXAMPLE.test/register?utm_source=news&ref=apply#form.")).toEqual([
    { url: "https://example.test/register?ref=apply", host: "example.test", position: 9 },
  ]);
});

test("trims sentence punctuation and preserves balanced URL parentheses", () => {
  expect(extractUrls('First https://example.com/page. Next "(https://example.com/Word_(disambiguation))!"')
    .map(({ url }) => url)).toEqual([
    "https://example.com/page",
    "https://example.com/Word_(disambiguation)",
  ]);
});

test("drops tracking keys regardless of case and retains the original query encoding and order", () => {
  expect(extractUrls(
    "HTTPS://EXAMPLE.COM/Apply?UTM_Source=x&ref=apply&utm_medium=x&mc_eid=x&mc_extra=x" +
    "&fbclid=x&gclid=x&_hsenc=x&_hsmi=x&code=%20%2f&ref=second",
  )[0].url).toBe("https://example.com/Apply?ref=apply&code=%20%2f&ref=second");
});

test("removes an empty query and fragment", () => {
  expect(extractUrls("http://example.com/page?utm_source=x#form")[0].url).toBe("http://example.com/page");
});

test("drops URLs with a username or password", () => {
  expect(extractUrls("https://name@example.com https://:secret@example.com https://name:secret@example.com"))
    .toEqual([]);
});

test("keeps the first offset when cleaned links match", () => {
  expect(extractUrls("See https://example.com/apply?utm_source=x and https://example.com/apply?fbclid=y")).toEqual([
    { url: "https://example.com/apply", host: "example.com", position: 4 },
  ]);
});

test("ignores malformed, missing and empty content", () => {
  expect(extractUrls("http://[:::] https://%zz http://:bad ftp://example.com")).toEqual([]);
  expect(extractUrls("")).toEqual([]);
  expect(extractUrls()).toEqual([]);
});
