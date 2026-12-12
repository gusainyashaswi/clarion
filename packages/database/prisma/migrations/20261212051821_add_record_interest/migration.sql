-- CreateEnum
CREATE TYPE "RecordInterest" AS ENUM ('none', 'following', 'not_interested');

-- AlterTable
ALTER TABLE "event_records" ADD COLUMN     "interest" "RecordInterest" NOT NULL DEFAULT 'none';

-- AlterTable
ALTER TABLE "opportunity_records" ADD COLUMN     "interest" "RecordInterest" NOT NULL DEFAULT 'none';
