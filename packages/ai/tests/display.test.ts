import { expect, test } from "vitest";
import { formatDisplayDate, formatDisplayDateTime } from "../src/display.js";

test("formats an offset datetime as a calendar day in the display zone", () => {
  expect(formatDisplayDate("2026-12-07T00:00:00+05:30", "Asia/Kolkata")).toBe("7 Dec 2026");
  expect(formatDisplayDate("2026-12-07T00:00:00+05:30", "UTC")).toBe("6 Dec 2026");
});

test("formats times with a lowercase 12-hour period and defaults to Asia/Kolkata", () => {
  const iso = "2026-11-25T10:30:00Z";
  expect(formatDisplayDateTime(iso, "Asia/Kolkata")).toBe("25 Nov 2026, 4:00 pm");
  expect(formatDisplayDateTime(iso)).toBe("25 Nov 2026, 4:00 pm");
  expect(formatDisplayDateTime(iso, "UTC")).toBe("25 Nov 2026, 10:30 am");
});

test("keeps a date-only deadline on the original calendar day", () => {
  expect(formatDisplayDate("2026-12-07", "America/Los_Angeles")).toBe("7 Dec 2026");
});
