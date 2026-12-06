-- CreateEnum
CREATE TYPE "RecordKind" AS ENUM ('event', 'opportunity');

-- CreateEnum
CREATE TYPE "RecordReviewStatus" AS ENUM ('ok', 'possible_duplicate', 'dismissed');

-- CreateTable
CREATE TABLE "event_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "source_extraction_id" UUID NOT NULL,
    "source_message_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "organizer" TEXT,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3),
    "timezone_name" TEXT,
    "location" TEXT,
    "registration_deadline" TIMESTAMPTZ(3),
    "registration_url" TEXT,
    "review_status" "RecordReviewStatus" NOT NULL DEFAULT 'ok',
    "possible_duplicate_of_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "source_extraction_id" UUID NOT NULL,
    "source_message_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "organizer" TEXT,
    "application_deadline" TIMESTAMPTZ(3),
    "application_deadline_date" DATE,
    "timezone_name" TEXT,
    "registration_url" TEXT,
    "review_status" "RecordReviewStatus" NOT NULL DEFAULT 'ok',
    "possible_duplicate_of_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "event_records_source_extraction_id_key" ON "event_records"("source_extraction_id");

-- CreateIndex
CREATE INDEX "event_records_user_id_idx" ON "event_records"("user_id");

-- CreateIndex
CREATE INDEX "event_records_source_message_id_idx" ON "event_records"("source_message_id");

-- CreateIndex
CREATE INDEX "event_records_user_id_starts_at_idx" ON "event_records"("user_id", "starts_at");

-- CreateIndex
CREATE UNIQUE INDEX "opportunity_records_source_extraction_id_key" ON "opportunity_records"("source_extraction_id");

-- CreateIndex
CREATE INDEX "opportunity_records_user_id_idx" ON "opportunity_records"("user_id");

-- CreateIndex
CREATE INDEX "opportunity_records_source_message_id_idx" ON "opportunity_records"("source_message_id");

-- CreateIndex
CREATE INDEX "opportunity_records_user_id_application_deadline_idx" ON "opportunity_records"("user_id", "application_deadline");

-- AddForeignKey
ALTER TABLE "event_records" ADD CONSTRAINT "event_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_records" ADD CONSTRAINT "event_records_source_extraction_id_fkey" FOREIGN KEY ("source_extraction_id") REFERENCES "message_extractions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_records" ADD CONSTRAINT "event_records_source_message_id_fkey" FOREIGN KEY ("source_message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_records" ADD CONSTRAINT "event_records_possible_duplicate_of_id_fkey" FOREIGN KEY ("possible_duplicate_of_id") REFERENCES "event_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_records" ADD CONSTRAINT "opportunity_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_records" ADD CONSTRAINT "opportunity_records_source_extraction_id_fkey" FOREIGN KEY ("source_extraction_id") REFERENCES "message_extractions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_records" ADD CONSTRAINT "opportunity_records_source_message_id_fkey" FOREIGN KEY ("source_message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "opportunity_records" ADD CONSTRAINT "opportunity_records_possible_duplicate_of_id_fkey" FOREIGN KEY ("possible_duplicate_of_id") REFERENCES "opportunity_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;
