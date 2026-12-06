-- CreateEnum
CREATE TYPE "MessageProcessingStatus" AS ENUM ('pending', 'processed', 'failed');

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "normalizer_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "processed_at" TIMESTAMPTZ(3),
ADD COLUMN     "processing_status" "MessageProcessingStatus" NOT NULL DEFAULT 'pending';

-- CreateIndex
CREATE INDEX "messages_user_id_processing_status_idx" ON "messages"("user_id", "processing_status");
