-- A second address that was never confirmed can be confirmed later (#422, ADR-011).
-- The site sends its own link to that address: only the hash of the token is kept, with
-- when it was sent. A new link replaces the one before, and it is valid for 24 hours.

ALTER TABLE "user_emails" ADD COLUMN "confirm_token_hash" TEXT;
ALTER TABLE "user_emails" ADD COLUMN "confirm_sent_at" TIMESTAMP(3);

-- ───────────────────────────── Hand-written companions ─────────────────────────────

CREATE UNIQUE INDEX "user_emails_confirm_token_hash_key" ON "user_emails"("confirm_token_hash") WHERE "confirm_token_hash" IS NOT NULL;
