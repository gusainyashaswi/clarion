-- CreateEnum
CREATE TYPE "SyncRunStatus" AS ENUM ('running', 'succeeded', 'failed');

-- CreateEnum
CREATE TYPE "SyncRunTrigger" AS ENUM ('manual', 'scheduled');

-- CreateTable
CREATE TABLE "sync_checkpoints" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "connected_account_id" UUID NOT NULL,
    "last_history_id" TEXT,
    "last_successful_sync_at" TIMESTAMPTZ(3),
    "initial_sync_completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_checkpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "connected_account_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "SyncRunStatus" NOT NULL,
    "trigger" "SyncRunTrigger" NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),
    "messages_fetched" INTEGER NOT NULL DEFAULT 0,
    "messages_stored" INTEGER NOT NULL DEFAULT 0,
    "error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sync_checkpoints_connected_account_id_key" ON "sync_checkpoints"("connected_account_id");

-- CreateIndex
CREATE INDEX "sync_runs_connected_account_id_idx" ON "sync_runs"("connected_account_id");

-- CreateIndex
CREATE INDEX "sync_runs_user_id_idx" ON "sync_runs"("user_id");

-- AddForeignKey
ALTER TABLE "sync_checkpoints" ADD CONSTRAINT "sync_checkpoints_connected_account_id_fkey" FOREIGN KEY ("connected_account_id") REFERENCES "connected_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_connected_account_id_fkey" FOREIGN KEY ("connected_account_id") REFERENCES "connected_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sync_runs" ADD CONSTRAINT "sync_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
