-- CreateIndex
CREATE INDEX "messages_user_id_sent_at_idx" ON "messages"("user_id", "sent_at" DESC);

-- CreateIndex
CREATE INDEX "messages_search_idx" ON "messages" USING GIN (
    to_tsvector('english', coalesce(subject, '') || ' ' || coalesce(content, ''))
);
