import { expect, test } from "vitest";
import { summarizeConfidence } from "../src/scripts/diagnose-confidence.js";

test("reports the order and type of fields without exposing their untrusted names or values", () => {
  const summary = summarizeConfidence({
    confidence: "fixture-private confidence", "fixture-private key": "fixture-private content", category: "fixture-private category",
  }, 12.7);
  expect(summary).toEqual([
    "parsed as JSON: yes", "fields: confidence, [redacted], category",
    "confidence type: string", "category: invalid", "elapsed milliseconds: 13",
  ]);
  expect(summary.join("\n")).not.toContain("fixture-private");
});

test("reports numeric confidence and an allowed category, including a genuine zero", () => {
  expect(summarizeConfidence({ category: "general", confidence: 0 }, 21)).toEqual([
    "parsed as JSON: yes", "fields: category, confidence",
    "confidence type: number", "confidence: 0.00", "category: general", "elapsed milliseconds: 21",
  ]);
});

test("distinguishes null and missing confidence from unparsed output", () => {
  expect(summarizeConfidence({ confidence: null }, 0)).toContain("confidence type: null");
  expect(summarizeConfidence({ category: "general" }, 0)).toContain("confidence type: missing");
  expect(summarizeConfidence(undefined, 0)).toContain("parsed as JSON: no");
  expect(summarizeConfidence(null, 0)).toContain("parsed as JSON: yes");
});
