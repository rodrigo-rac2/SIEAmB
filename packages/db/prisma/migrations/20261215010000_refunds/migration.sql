-- Refunds of paid registrations (#463, ADR-013).
-- One row per refund of one payment: who asked, why, by which route, and where it stands.
-- A refund goes back through Mercado Pago, or, when that is not possible, by a Pix transfer
-- an organiser makes to a key the person gives. The key is erased once the refund is paid
-- or cancelled.

CREATE TYPE "RefundRoute" AS ENUM ('MERCADO_PAGO', 'PIX_TRANSFER');
CREATE TYPE "RefundStatus" AS ENUM ('PROCESSING', 'FAILED', 'AWAITING_KEY', 'KEY_RECEIVED', 'DONE', 'CANCELLED');

CREATE TABLE "refunds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "pre_registration_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "route" "RefundRoute" NOT NULL,
    "status" "RefundStatus" NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "requested_by" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "mp_refund_id" TEXT,
    "mp_error" TEXT,
    "key_token" UUID,
    "pix_key" TEXT,
    "key_given_at" TIMESTAMP(3),
    "key_given_by" UUID,
    "done_at" TIMESTAMP(3),
    "done_by" UUID,
    "done_note" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "refunds_event_id_created_at_idx" ON "refunds"("event_id", "created_at");
CREATE INDEX "refunds_pre_registration_id_idx" ON "refunds"("pre_registration_id");
CREATE INDEX "refunds_status_updated_at_idx" ON "refunds"("status", "updated_at");
CREATE UNIQUE INDEX "refunds_key_token_key" ON "refunds"("key_token");

ALTER TABLE "refunds" ADD CONSTRAINT "refunds_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_pre_registration_id_fkey" FOREIGN KEY ("pre_registration_id") REFERENCES "pre_registrations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────────────────────── Hand-written companions ─────────────────────────────

-- One refund that stands per payment: a second one is only possible after the first was cancelled.
CREATE UNIQUE INDEX "refunds_one_standing_per_payment" ON "refunds"("payment_id") WHERE "status" <> 'CANCELLED';

-- Written and read only by the server functions through service_role. No policy:
-- neither a visitor nor a logged-in person reaches this table from the browser.
ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON "refunds" TO service_role;
