import { expect, test } from "vitest";
import { sourceSchema } from "../index.js";

test("accepts Gmail and Google Chat", () => {
  expect(sourceSchema.parse("gmail")).toBe("gmail");
  expect(sourceSchema.parse("google_chat")).toBe("google_chat");
});

test("rejects Outlook and an empty string", () => {
  expect(sourceSchema.safeParse("outlook").success).toBe(false);
  expect(sourceSchema.safeParse("").success).toBe(false);
});
