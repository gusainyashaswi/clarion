-- CreateEnum
CREATE TYPE "MessageExtractionStatus" AS ENUM ('extracted', 'skipped', 'failed');

-- CreateEnum
CREATE TYPE "ExtractionKind" AS ENUM ('event', 'opportunity');

-- CreateTable
CREATE TABLE "message_extractions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "message_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "ExtractionKind" NOT NULL,
    "status" "MessageExtractionStatus" NOT NULL,
    "name" TEXT,
    "organizer" TEXT,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "timezone_name" TEXT,
    "location" TEXT,
    "registration_deadline" TIMESTAMPTZ(3),
    "application_deadline" TIMESTAMPTZ(3),
    "registration_url" TEXT,
    "skip_reason" TEXT,
    "error_code" TEXT,
    "extractor_version" INTEGER NOT NULL DEFAULT 1,
    "extracted_provider" TEXT,
    "extracted_model" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_extractions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "message_extractions_message_id_idx" ON "message_extractions"("message_id");

-- CreateIndex
CREATE INDEX "message_extractions_user_id_idx" ON "message_extractions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_extractions_message_id_kind_extractor_version_key" ON "message_extractions"("message_id", "kind", "extractor_version");

-- AddForeignKey
ALTER TABLE "message_extractions" ADD CONSTRAINT "message_extractions_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_extractions" ADD CONSTRAINT "message_extractions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
