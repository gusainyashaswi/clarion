-- CreateTable
CREATE TABLE "message_urls" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "message_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_urls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "message_urls_message_id_idx" ON "message_urls"("message_id");

-- CreateIndex
CREATE INDEX "message_urls_user_id_idx" ON "message_urls"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_urls_message_id_url_key" ON "message_urls"("message_id", "url");

-- AddForeignKey
ALTER TABLE "message_urls" ADD CONSTRAINT "message_urls_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_urls" ADD CONSTRAINT "message_urls_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
