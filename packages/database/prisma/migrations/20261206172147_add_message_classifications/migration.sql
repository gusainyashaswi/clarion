-- CreateEnum
CREATE TYPE "MessageClassificationStatus" AS ENUM ('classified', 'failed');

-- CreateTable
CREATE TABLE "message_classifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "message_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "MessageClassificationStatus" NOT NULL,
    "category" TEXT,
    "confidence" DECIMAL(4,3),
    "classifier_provider" TEXT,
    "classifier_model" TEXT,
    "classifier_version" INTEGER NOT NULL DEFAULT 1,
    "error_code" TEXT,
    "classified_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_classifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "message_classifications_message_id_idx" ON "message_classifications"("message_id");

-- CreateIndex
CREATE INDEX "message_classifications_user_id_idx" ON "message_classifications"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_classifications_message_id_classifier_version_key" ON "message_classifications"("message_id", "classifier_version");

-- AddForeignKey
ALTER TABLE "message_classifications" ADD CONSTRAINT "message_classifications_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_classifications" ADD CONSTRAINT "message_classifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
