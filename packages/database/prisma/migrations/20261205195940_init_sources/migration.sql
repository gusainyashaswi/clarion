-- CreateEnum
CREATE TYPE "SourceProvider" AS ENUM ('gmail', 'google_chat');

-- CreateEnum
CREATE TYPE "SourceStatus" AS ENUM ('active', 'disconnected', 'error');

-- CreateTable
CREATE TABLE "sources" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "provider" "SourceProvider" NOT NULL,
    "external_account_id" TEXT NOT NULL,
    "display_name" TEXT,
    "status" "SourceStatus" NOT NULL DEFAULT 'active',
    "last_synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "source_spaces" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "source_id" UUID NOT NULL,
    "external_space_id" TEXT NOT NULL,
    "display_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "source_spaces_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sources_user_id_idx" ON "sources"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "sources_user_id_provider_external_account_id_key" ON "sources"("user_id", "provider", "external_account_id");

-- CreateIndex
CREATE INDEX "source_spaces_source_id_idx" ON "source_spaces"("source_id");

-- CreateIndex
CREATE UNIQUE INDEX "source_spaces_source_id_external_space_id_key" ON "source_spaces"("source_id", "external_space_id");

-- AddForeignKey
ALTER TABLE "sources" ADD CONSTRAINT "sources_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_spaces" ADD CONSTRAINT "source_spaces_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;
