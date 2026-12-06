import { ClassifierError, createClassifier } from "@clarion/ai";
import { loadEnv } from "@clarion/shared";
import { z } from "zod";
import { classifyMessages } from "../modules/classification/classify-messages.js";
import { formatProviderHeader } from "./score-classifiers.js";

async function main() {
  const args = process.argv.slice(2);
  const userId = z.uuid().optional().safeParse(args[0]);
  if (args.length > 1 || !userId.success) {
    console.error("INVALID_ARGUMENT");
    process.exitCode = 1;
    return;
  }

  try {
    const env = loadEnv();
    const classifier = createClassifier(env);
    const header = formatProviderHeader(env);
    const { prisma } = await import("@clarion/database");
    try {
      console.log(header);
      const { scanned, classified, failed } = await classifyMessages({ classifier, userId: userId.data });
      console.log(`scanned ${scanned}, classified ${classified}, failed ${failed}`);
      if (scanned > 0 && scanned === failed) {
        process.exitCode = 1;
      }
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    console.error(error instanceof ClassifierError ? error.code : "CLASSIFICATION_UNEXPECTED");
    process.exitCode = 1;
  }
}

void main();
