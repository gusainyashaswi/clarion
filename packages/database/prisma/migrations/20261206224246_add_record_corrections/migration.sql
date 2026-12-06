-- CreateTable
CREATE TABLE "record_corrections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "kind" "RecordKind" NOT NULL,
    "event_record_id" UUID,
    "opportunity_record_id" UUID,
    "field" TEXT NOT NULL,
    "corrected_value" TEXT,
    "original_value" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "record_corrections_user_id_idx" ON "record_corrections"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "record_corrections_active_event_field_key" ON "record_corrections"("event_record_id", "field") WHERE ("is_active" = true);

-- CreateIndex
CREATE UNIQUE INDEX "record_corrections_active_opportunity_field_key" ON "record_corrections"("opportunity_record_id", "field") WHERE ("is_active" = true);

-- AddForeignKey
ALTER TABLE "record_corrections" ADD CONSTRAINT "record_corrections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_corrections" ADD CONSTRAINT "record_corrections_event_record_id_fkey" FOREIGN KEY ("event_record_id") REFERENCES "event_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_corrections" ADD CONSTRAINT "record_corrections_opportunity_record_id_fkey" FOREIGN KEY ("opportunity_record_id") REFERENCES "opportunity_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;
