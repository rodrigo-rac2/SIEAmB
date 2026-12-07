-- Possible duplicates: joining two accounts of one person, or a registration to an account
-- (ADR-012, #370). Each join is one database step, all or nothing, and cannot be undone
-- (Rodrigo, 2026-12-06): what it did is written to audit_logs by the server.

-- A pair an administrator looked at and said is not the same person: it stops being listed.
-- A side is 'user:<id>' or 'registration:<id>', the two always in the same order.
CREATE TABLE "duplicate_dismissals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "first_key" TEXT NOT NULL,
    "second_key" TEXT NOT NULL,
    "dismissed_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "duplicate_dismissals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "duplicate_dismissals_ordered" CHECK ("first_key" < "second_key")
);

CREATE UNIQUE INDEX "duplicate_dismissals_event_id_first_key_second_key_key" ON "duplicate_dismissals"("event_id", "first_key", "second_key");

ALTER TABLE "duplicate_dismissals" ADD CONSTRAINT "duplicate_dismissals_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ───────────────────────────── Hand-written companions ─────────────────────────────

ALTER TABLE "duplicate_dismissals" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "duplicate_dismissals" TO service_role;

-- Joins the account p_gone into p_keep: papers, author places, registrations (with their
-- payments), roles, review assignments and notices move; the addresses of p_gone become
-- addresses of p_keep (ADR-011), confirmed only if they were; then p_gone and its login are
-- removed. Returns { ok, gone, emails, moved } or { refused: <reason> } with nothing written.
CREATE OR REPLACE FUNCTION public.consolidate_accounts(p_keep uuid, p_gone uuid, p_by uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  keep users%ROWTYPE;
  gone users%ROWTYPE;
  stamp timestamp(3) := p_now AT TIME ZONE 'UTC';
  gone_confirmed boolean;
  gone_emails text[];
  kept_emails text[];
  n_papers integer; n_registrations integer; n_roles integer; n_reviews integer; n_notices integer; n_lines integer := 0;
BEGIN
  IF p_keep = p_gone THEN RETURN jsonb_build_object('refused', 'same_account'); END IF;
  -- Both accounts, always locked in the same order.
  PERFORM 1 FROM users WHERE id IN (p_keep, p_gone) ORDER BY id FOR UPDATE;
  SELECT * INTO keep FROM users WHERE id = p_keep;
  IF NOT FOUND THEN RETURN jsonb_build_object('refused', 'account_not_found'); END IF;
  SELECT * INTO gone FROM users WHERE id = p_gone;
  IF NOT FOUND THEN RETURN jsonb_build_object('refused', 'account_not_found'); END IF;
  -- The owner's account is never the one that goes away.
  IF gone.is_platform_admin THEN RETURN jsonb_build_object('refused', 'owner_account'); END IF;

  SELECT array_agg(email) INTO kept_emails FROM user_emails WHERE user_id = p_keep AND (is_primary OR confirmed_at IS NOT NULL);
  SELECT array_agg(email) INTO gone_emails FROM user_emails WHERE user_id = p_gone AND (is_primary OR confirmed_at IS NOT NULL);

  -- Two live registrations in one edition: one is cancelled or removed by hand first.
  IF EXISTS (
    SELECT 1 FROM pre_registrations a JOIN pre_registrations b ON a.event_id = b.event_id
     WHERE a.user_id = p_keep AND b.user_id = p_gone AND a.deleted_at IS NULL AND b.deleted_at IS NULL
  ) THEN RETURN jsonb_build_object('refused', 'both_registered'); END IF;
  -- A paper that lists both would have the person twice.
  IF EXISTS (
    SELECT 1 FROM submission_authors a JOIN submission_authors b ON a.submission_id = b.submission_id
      JOIN submissions s ON s.id = a.submission_id
     WHERE s.deleted_at IS NULL AND a.email = ANY (kept_emails) AND b.email = ANY (gone_emails)
  ) THEN RETURN jsonb_build_object('refused', 'share_a_paper'); END IF;
  -- Nobody reviews a paper they are an author of.
  IF EXISTS (
    SELECT 1 FROM submission_reviewers r JOIN submissions s ON s.id = r.submission_id
     WHERE s.deleted_at IS NULL
       AND ((r.user_id = p_keep AND (s.user_id = p_gone OR EXISTS (SELECT 1 FROM submission_authors a WHERE a.submission_id = s.id AND a.email = ANY (gone_emails))))
         OR (r.user_id = p_gone AND (s.user_id = p_keep OR EXISTS (SELECT 1 FROM submission_authors a WHERE a.submission_id = s.id AND a.email = ANY (kept_emails)))))
  ) THEN RETURN jsonb_build_object('refused', 'reviews_own_paper'); END IF;

  SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = p_gone AND email_confirmed_at IS NOT NULL) INTO gone_confirmed;

  -- Papers sent.
  UPDATE submissions SET user_id = p_keep WHERE user_id = p_gone;
  GET DIAGNOSTICS n_papers = ROW_COUNT;

  -- Registrations. A removed one that would stand in the way of a live one lets go of the account.
  UPDATE pre_registrations g SET user_id = NULL
   WHERE g.deleted_at IS NOT NULL AND g.user_id IN (p_keep, p_gone)
     AND EXISTS (SELECT 1 FROM pre_registrations o WHERE o.event_id = g.event_id AND o.id <> g.id AND o.user_id IN (p_keep, p_gone)
                   AND (o.deleted_at IS NULL OR (o.user_id = p_keep AND g.user_id = p_gone)));
  UPDATE pre_registrations SET user_id = p_keep WHERE user_id = p_gone;
  GET DIAGNOSTICS n_registrations = ROW_COUNT;
  UPDATE registrations SET user_id = p_keep WHERE user_id = p_gone;
  DELETE FROM registration_link_requests WHERE user_id = p_gone;

  -- Roles and review assignments: the ones p_keep does not have yet.
  DELETE FROM event_members g WHERE g.user_id = p_gone
     AND EXISTS (SELECT 1 FROM event_members k WHERE k.user_id = p_keep AND k.event_id = g.event_id AND k.role = g.role);
  UPDATE event_members SET user_id = p_keep WHERE user_id = p_gone;
  GET DIAGNOSTICS n_roles = ROW_COUNT;
  DELETE FROM submission_reviewers g WHERE g.user_id = p_gone
     AND EXISTS (SELECT 1 FROM submission_reviewers k WHERE k.user_id = p_keep AND k.submission_id = g.submission_id);
  UPDATE submission_reviewers SET user_id = p_keep WHERE user_id = p_gone;
  GET DIAGNOSTICS n_reviews = ROW_COUNT;
  UPDATE notifications SET user_id = p_keep WHERE user_id = p_gone;
  GET DIAGNOSTICS n_notices = ROW_COUNT;
  UPDATE news SET author_id = p_keep WHERE author_id = p_gone;

  -- The addresses: every one of p_gone becomes another address of p_keep. The login address
  -- counts only if that login was confirmed; the others keep what they had.
  UPDATE user_emails SET
         user_id = p_keep,
         confirmed_at = CASE WHEN is_primary THEN (CASE WHEN gone_confirmed THEN stamp END) ELSE confirmed_at END,
         is_primary = false,
         source = 'CONSOLIDATED',
         created_by = p_by
   WHERE user_id = p_gone AND email NOT IN (SELECT email FROM user_emails WHERE user_id = p_keep);

  -- The account that goes away, its login and what waited under its address.
  DELETE FROM signup_documents WHERE email = lower(gone.email);
  DELETE FROM users WHERE id = p_gone;
  DELETE FROM auth.users WHERE id = p_gone;

  -- What p_keep did not have, it takes: a kind of document, the institution, the links.
  UPDATE users SET
         cpf = COALESCE(cpf, gone.cpf),
         passport = COALESCE(passport, gone.passport),
         country = CASE WHEN passport IS NULL AND gone.passport IS NOT NULL THEN gone.country ELSE country END,
         institution = COALESCE(NULLIF(btrim(institution), ''), gone.institution),
         lattes_url = COALESCE(lattes_url, gone.lattes_url),
         orcid = COALESCE(orcid, gone.orcid),
         phone = COALESCE(phone, gone.phone),
         updated_at = stamp
   WHERE id = p_keep
   RETURNING * INTO keep;

  -- Lines of papers written with the document of the account that went away say the same
  -- person with the document that stays; otherwise those places would wait (ADR-010, decision 9).
  IF gone_confirmed AND (keep.cpf IS NOT NULL OR keep.passport IS NOT NULL) THEN
    UPDATE submission_authors SET
           cpf = keep.cpf,
           passport = keep.passport,
           country = CASE WHEN keep.passport IS NOT NULL THEN keep.country END
     WHERE email = ANY (gone_emails)
       AND ((cpf IS NOT NULL AND cpf = gone.cpf) OR (passport IS NOT NULL AND passport = gone.passport AND country = gone.country))
       AND (cpf IS DISTINCT FROM keep.cpf OR passport IS DISTINCT FROM keep.passport);
    GET DIAGNOSTICS n_lines = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'gone', jsonb_build_object('id', gone.id, 'email', gone.email, 'fullName', gone.full_name, 'cpf', gone.cpf, 'passport', gone.passport,
                               'country', gone.country, 'institution', gone.institution, 'createdAt', gone.created_at, 'confirmed', gone_confirmed),
    'emails', (SELECT COALESCE(jsonb_agg(jsonb_build_object('email', email, 'counts', confirmed_at IS NOT NULL) ORDER BY created_at), '[]'::jsonb)
                 FROM user_emails WHERE user_id = p_keep AND source = 'CONSOLIDATED' AND created_by = p_by AND email = ANY (COALESCE(gone_emails, ARRAY[]::text[]) || lower(gone.email))),
    'moved', jsonb_build_object('papers', n_papers, 'registrations', n_registrations, 'roles', n_roles, 'reviews', n_reviews, 'notifications', n_notices, 'authorLines', n_lines)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.consolidate_accounts(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consolidate_accounts(uuid, uuid, uuid, timestamptz) TO service_role;

-- Joins a registration that has no account to an account, and keeps its address in the
-- person's list as confirmed: an administrator decided it is the same person. Returns
-- { ok, email, emailKept } or { refused: <reason> } with nothing written.
CREATE OR REPLACE FUNCTION public.consolidate_registration(p_registration uuid, p_user uuid, p_by uuid, p_now timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  reg pre_registrations%ROWTYPE;
  stamp timestamp(3) := p_now AT TIME ZONE 'UTC';
  address text;
  kept boolean := false;
BEGIN
  PERFORM 1 FROM users WHERE id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('refused', 'account_not_found'); END IF;
  SELECT * INTO reg FROM pre_registrations WHERE id = p_registration AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('refused', 'registration_not_found'); END IF;
  IF reg.user_id IS NOT NULL THEN RETURN jsonb_build_object('refused', 'registration_taken'); END IF;
  IF EXISTS (SELECT 1 FROM pre_registrations WHERE user_id = p_user AND event_id = reg.event_id AND deleted_at IS NULL)
    THEN RETURN jsonb_build_object('refused', 'both_registered'); END IF;
  address := lower(reg.email);
  -- A paper that lists that address beside one the account already has would have the person twice.
  IF EXISTS (
    SELECT 1 FROM submission_authors a JOIN submission_authors b ON a.submission_id = b.submission_id
      JOIN submissions s ON s.id = a.submission_id
     WHERE s.deleted_at IS NULL AND a.email = address AND b.email <> address
       AND b.email IN (SELECT email FROM user_emails WHERE user_id = p_user AND (is_primary OR confirmed_at IS NOT NULL))
  ) THEN RETURN jsonb_build_object('refused', 'share_a_paper'); END IF;

  -- A removed registration of the account in that edition lets go of it.
  UPDATE pre_registrations SET user_id = NULL WHERE user_id = p_user AND event_id = reg.event_id AND deleted_at IS NOT NULL;
  UPDATE pre_registrations SET user_id = p_user WHERE id = p_registration;

  -- The address, unless it already counts for someone (then it is theirs, or already this person's).
  IF NOT EXISTS (SELECT 1 FROM user_emails WHERE email = address AND (is_primary OR confirmed_at IS NOT NULL)) THEN
    INSERT INTO user_emails (user_id, email, is_primary, confirmed_at, source, created_at, created_by)
    VALUES (p_user, address, false, stamp, 'CONSOLIDATED', stamp, p_by)
    ON CONFLICT (user_id, email) DO UPDATE SET confirmed_at = stamp, source = 'CONSOLIDATED', created_by = p_by;
    kept := true;
  END IF;
  RETURN jsonb_build_object('ok', true, 'email', address, 'emailKept', kept);
END;
$$;
REVOKE ALL ON FUNCTION public.consolidate_registration(uuid, uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consolidate_registration(uuid, uuid, uuid, timestamptz) TO service_role;
