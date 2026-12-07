-- A person has a list of e-mails (ADR-011, #377).
-- One address is the one the person logs in with ("primary", the same as users.email). The
-- others were theirs somewhere else: typed for them in a paper, or the address of an account
-- that was joined to this one. Everything that finds a person by e-mail looks here.

CREATE TYPE "UserEmailSource" AS ENUM ('SIGNUP', 'CONSOLIDATED', 'ADDED_BY_ADMIN');

CREATE TABLE "user_emails" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    -- Of an address that is not the login: when it was shown to be the person's. The login
    -- service says it for the primary, so there it stays empty.
    "confirmed_at" TIMESTAMP(3),
    "source" "UserEmailSource" NOT NULL DEFAULT 'SIGNUP',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "user_emails_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_emails_email_lower" CHECK ("email" = lower("email")),
    CONSTRAINT "user_emails_primary_not_dated" CHECK (NOT "is_primary" OR "confirmed_at" IS NULL)
);

CREATE INDEX "user_emails_user_id_idx" ON "user_emails"("user_id");
CREATE UNIQUE INDEX "user_emails_user_id_email_key" ON "user_emails"("user_id", "email");

ALTER TABLE "user_emails" ADD CONSTRAINT "user_emails_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_emails" ADD CONSTRAINT "user_emails_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────────────────────── Hand-written companions ─────────────────────────────

-- Exactly one login address per person.
CREATE UNIQUE INDEX "user_emails_one_primary_key" ON "user_emails"("user_id") WHERE "is_primary";

-- No two people share an address that counts: a login address, or another one that was
-- confirmed. An address nobody confirmed is kept for the record only and claims nothing, so
-- it does not keep its real holder from creating an account with it.
CREATE UNIQUE INDEX "user_emails_email_key" ON "user_emails"("email") WHERE "is_primary" OR "confirmed_at" IS NOT NULL;

-- Written and read only by the server functions.
ALTER TABLE "user_emails" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "user_emails" TO service_role;

-- Every account that exists gets its login address as its primary one.
INSERT INTO "user_emails" ("user_id", "email", "is_primary", "source", "created_at")
SELECT "id", lower("email"), true, 'SIGNUP', "created_at" FROM "users";

-- users.email stays the login address, and this keeps the list in step with it: a new
-- account gets its primary line, and a change of address moves it. An address the person
-- already had in the list simply becomes the primary one; the address left behind is dropped,
-- as it always was (the owner changes an address to correct it).
CREATE OR REPLACE FUNCTION public.sync_primary_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO user_emails ("user_id", "email", "is_primary", "source")
    VALUES (NEW.id, lower(NEW.email), true, 'SIGNUP');
  ELSIF lower(NEW.email) IS DISTINCT FROM lower(OLD.email) THEN
    DELETE FROM user_emails WHERE "user_id" = NEW.id AND "email" = lower(NEW.email) AND NOT "is_primary";
    UPDATE user_emails SET "email" = lower(NEW.email) WHERE "user_id" = NEW.id AND "is_primary";
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_primary_email() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER "users_sync_primary_email"
  AFTER INSERT OR UPDATE OF "email" ON "users"
  FOR EACH ROW EXECUTE FUNCTION public.sync_primary_email();

-- Name suggestions (#231): one row per person, not per address. An address in someone's
-- list is shown as that person, under the address they log in with.
CREATE OR REPLACE FUNCTION public.search_people(p_event_id uuid, p_query text, p_limit integer DEFAULT 6)
RETURNS TABLE (full_name text, email text, institution text)
LANGUAGE sql
STABLE
SET search_path = public, extensions
AS $$
  WITH needle AS (
    SELECT '%' || extensions.unaccent(lower(
      replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_')
    )) || '%' AS pattern
  ),
  listed AS (
    SELECT u.full_name::text AS full_name, lower(u.email) AS email, u.institution::text AS institution, 1 AS source
      FROM users u
     WHERE u.full_name <> ''
    UNION ALL
    SELECT r.full_name::text, lower(r.email), r.institution::text, 2
      FROM pre_registrations r
     WHERE r.event_id = p_event_id AND r.deleted_at IS NULL
    UNION ALL
    SELECT a.full_name::text, lower(a.email), NULL::text, 3
      FROM submission_authors a
      JOIN submissions s ON s.id = a.submission_id
     WHERE s.event_id = p_event_id AND s.deleted_at IS NULL
  ),
  people AS (
    SELECT l.full_name, COALESCE(lower(u.email), l.email) AS email, l.institution, l.source
      FROM listed l
      LEFT JOIN user_emails e ON e.email = l.email AND (e.is_primary OR e.confirmed_at IS NOT NULL)
      LEFT JOIN users u ON u.id = e.user_id
  ),
  matched AS (
    SELECT p.email,
           (array_agg(p.full_name ORDER BY p.source))[1] AS full_name,
           (array_agg(p.institution ORDER BY p.source)
              FILTER (WHERE p.institution IS NOT NULL AND btrim(p.institution) <> ''))[1] AS institution
      FROM people p, needle n
     WHERE extensions.unaccent(lower(p.full_name)) LIKE n.pattern
     GROUP BY p.email
  )
  SELECT m.full_name, m.email, m.institution
    FROM matched m
   ORDER BY extensions.unaccent(lower(m.full_name)), m.email
   LIMIT LEAST(GREATEST(p_limit, 1), 20);
$$;

REVOKE ALL ON FUNCTION public.search_people(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_people(uuid, text, integer) TO service_role;
