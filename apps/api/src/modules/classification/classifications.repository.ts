import { CLASSIFIER_VERSION, type ClassificationResult, type Classifier, type ClassifierErrorCode } from "@clarion/ai";

type FailureCode = ClassifierErrorCode | "CLASSIFICATION_UNEXPECTED";

export type ClassificationOutcome =
  | ({ status: "classified" } & ClassificationResult)
  | { status: "failed"; errorCode: FailureCode };

export async function storeMessageClassification({
  messageId, userId, outcome, classifierProvider, classifierModel, classifiedAt,
}: {
  messageId: string;
  userId: string;
  outcome: ClassificationOutcome;
  classifierProvider: Classifier["name"];
  classifierModel: string | null;
  classifiedAt: Date;
}): Promise<boolean> {
  const { prisma } = await import("@clarion/database");
  return prisma.$transaction(async (transaction) => {
    // Serialize result writes for this message and keep its owner stable through the upsert.
    const messages = await transaction.$queryRaw<{ user_id: string }[]>`
      SELECT user_id FROM messages WHERE id = ${messageId}::uuid FOR NO KEY UPDATE
    `;
    if (messages[0]?.user_id !== userId) {
      throw new Error("CLASSIFICATION_OWNER_MISMATCH");
    }
    const key = { messageId, classifierVersion: CLASSIFIER_VERSION };
    const current = await transaction.messageClassification.findUnique({
      where: { messageId_classifierVersion: key }, select: { status: true, userId: true },
    });
    if (current && current.userId !== userId) {
      throw new Error("CLASSIFICATION_OWNER_MISMATCH");
    }
    if (current?.status === "classified") {
      return false;
    }

    const data = {
      status: outcome.status, classifierProvider, classifierModel, classifiedAt,
      category: outcome.status === "classified" ? outcome.category : null,
      confidence: outcome.status === "classified" ? outcome.confidence : null,
      errorCode: outcome.status === "failed" ? outcome.errorCode : null,
    };
    await transaction.messageClassification.upsert({
      where: { messageId_classifierVersion: key },
      create: { ...data, ...key, userId },
      update: data,
    });
    return true;
  });
}
