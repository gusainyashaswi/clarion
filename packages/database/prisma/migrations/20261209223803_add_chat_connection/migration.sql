-- AlterEnum
ALTER TYPE "ConnectedAccountProvider" ADD VALUE 'chat';

-- CreateTable
CREATE TABLE "chat_space_selections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "connected_account_id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "external_space_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_space_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_space_selections_connected_account_id_idx" ON "chat_space_selections"("connected_account_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_space_selections_connected_account_id_external_space_i_key" ON "chat_space_selections"("connected_account_id", "external_space_id");

-- AddForeignKey
ALTER TABLE "chat_space_selections" ADD CONSTRAINT "chat_space_selections_connected_account_id_fkey" FOREIGN KEY ("connected_account_id") REFERENCES "connected_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
