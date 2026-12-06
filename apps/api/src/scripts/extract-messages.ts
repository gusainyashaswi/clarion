import { ClassifierError, createExtractor } from "@clarion/ai";
import { loadEnv } from "@clarion/shared";
import { z } from "zod";
import { extractMessages } from "../modules/extraction/extract-messages.js";
import { formatProviderHeader } from "./score-classifiers.js";

async function main() {
  const args = process.argv.slice(2);
  const parsed = z.tuple([z.enum(["event", "opportunity"]), z.uuid().optional()]).safeParse(args);
  if (!parsed.success) {
    console.error("INVALID_ARGUMENT");
    process.exitCode = 1;
    return;
  }

  try {
    const [kind, userId] = parsed.data;
    const env = loadEnv();
    const extractor = createExtractor(env);
    const header = formatProviderHeader(env);
    const { prisma } = await import("@clarion/database");
    try {
      console.log(header);
      const { scanned, extracted, skipped, failed } = await extractMessages({ extractor, kind, userId });
      console.log(`scanned ${scanned}, extracted ${extracted}, skipped ${skipped}, failed ${failed}`);
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    console.error(error instanceof ClassifierError ? error.code : "EXTRACTION_UNEXPECTED");
    process.exitCode = 1;
  }
}

void main();
