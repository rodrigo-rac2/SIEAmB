-- What 20261206010000_user_emails must do, asserted by scripts/dryrun.mjs inside a
-- transaction that is rolled back (ADR-011). Every address here is a test address.
DO $$
DECLARE
  ev uuid; a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); n integer; failed boolean;
BEGIN
  SELECT id INTO ev FROM events WHERE slug = '2027';

  -- 1. Every account that existed has exactly one line, its login address, as primary.
  SELECT count(*) INTO n FROM users u
   WHERE (SELECT count(*) FROM user_emails e WHERE e.user_id = u.id AND e.is_primary AND e.email = lower(u.email)) <> 1
      OR (SELECT count(*) FROM user_emails e WHERE e.user_id = u.id) <> 1;
  IF n <> 0 THEN RAISE EXCEPTION '% accounts without exactly one primary line', n; END IF;
  RAISE NOTICE 'ok 1: one primary line per existing account';

  -- 2. A new account gets its primary line, in lower case.
  INSERT INTO users (id, email, full_name, updated_at) VALUES (a, 'e2e+dbcheck-A@sieamb.org', 'Dbcheck Pessoa Um', now());
  INSERT INTO users (id, email, full_name, updated_at) VALUES (b, 'e2e+dbcheck-b@sieamb.org', 'Dbcheck Pessoa Dois', now());
  IF NOT EXISTS (SELECT 1 FROM user_emails WHERE user_id = a AND email = 'e2e+dbcheck-a@sieamb.org' AND is_primary AND source = 'SIGNUP' AND confirmed_at IS NULL)
    THEN RAISE EXCEPTION 'a new account got no primary line'; END IF;
  RAISE NOTICE 'ok 2: a new account gets its primary line';

  -- 3. Only one primary per person.
  failed := false;
  BEGIN
    INSERT INTO user_emails (user_id, email, is_primary) VALUES (a, 'e2e+dbcheck-a2@sieamb.org', true);
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'a second primary line was accepted'; END IF;
  RAISE NOTICE 'ok 3: one primary per person';

  -- 4. A confirmed second address is the person's alone; another person cannot take it,
  --    neither as a second address nor as the address of a new account.
  INSERT INTO user_emails (user_id, email, confirmed_at, source) VALUES (a, 'e2e+dbcheck-a2@sieamb.org', now(), 'ADDED_BY_ADMIN');
  failed := false;
  BEGIN
    INSERT INTO user_emails (user_id, email, confirmed_at, source) VALUES (b, 'e2e+dbcheck-a2@sieamb.org', now(), 'ADDED_BY_ADMIN');
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'two people share a confirmed address'; END IF;
  failed := false;
  BEGIN
    INSERT INTO users (id, email, full_name, updated_at) VALUES (gen_random_uuid(), 'e2e+dbcheck-a2@sieamb.org', 'Dbcheck Intruso', now());
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'an account was created with someone else''s second address'; END IF;
  failed := false;
  BEGIN
    INSERT INTO user_emails (user_id, email, confirmed_at) VALUES (b, 'e2e+dbcheck-a@sieamb.org', now());
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'someone''s login address was taken as a second address'; END IF;
  RAISE NOTICE 'ok 4: no two people share an address that counts';

  -- 5. An address nobody confirmed claims nothing: its real holder still creates an account.
  INSERT INTO user_emails (user_id, email, source) VALUES (a, 'e2e+dbcheck-typo@sieamb.org', 'CONSOLIDATED');
  INSERT INTO users (id, email, full_name, updated_at) VALUES (gen_random_uuid(), 'e2e+dbcheck-typo@sieamb.org', 'Dbcheck Titular', now());
  RAISE NOTICE 'ok 5: an unconfirmed address reserves nothing';

  -- 6. Changing the login address moves the primary line; to an address already in the
  --    person's list, that line becomes the primary and no duplicate is left.
  UPDATE users SET email = 'e2e+dbcheck-b9@sieamb.org' WHERE id = b;
  IF (SELECT count(*) FROM user_emails WHERE user_id = b) <> 1
     OR NOT EXISTS (SELECT 1 FROM user_emails WHERE user_id = b AND email = 'e2e+dbcheck-b9@sieamb.org' AND is_primary)
    THEN RAISE EXCEPTION 'the primary line did not follow the change of address'; END IF;
  UPDATE users SET email = 'e2e+dbcheck-a2@sieamb.org' WHERE id = a;
  IF (SELECT count(*) FROM user_emails WHERE user_id = a AND email = 'e2e+dbcheck-a2@sieamb.org') <> 1
     OR NOT EXISTS (SELECT 1 FROM user_emails WHERE user_id = a AND email = 'e2e+dbcheck-a2@sieamb.org' AND is_primary)
     OR EXISTS (SELECT 1 FROM user_emails WHERE user_id = a AND email = 'e2e+dbcheck-a@sieamb.org')
    THEN RAISE EXCEPTION 'a second address did not become the primary one cleanly'; END IF;
  RAISE NOTICE 'ok 6: the primary line follows users.email';

  -- 7. Suggestions show one row per person: a registration under a second address comes
  --    back as the account, under its login address.
  INSERT INTO user_emails (user_id, email, confirmed_at, source) VALUES (b, 'e2e+dbcheck-b2@sieamb.org', now(), 'ADDED_BY_ADMIN');
  INSERT INTO pre_registrations (event_id, full_name, email, institution, category, modality, cpf, consent_at)
  VALUES (ev, 'Dbcheck Pessoa Dois', 'e2e+dbcheck-b2@sieamb.org', 'UFCG', 'PROFESSOR', 'PRESENCIAL', '52998224725', now());
  SELECT count(*) INTO n FROM public.search_people(ev, 'dbcheck pessoa dois', 20);
  IF n <> 1 THEN RAISE EXCEPTION 'expected one suggestion for the person, got %', n; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.search_people(ev, 'dbcheck pessoa dois', 20) WHERE email = 'e2e+dbcheck-b9@sieamb.org' AND institution = 'UFCG')
    THEN RAISE EXCEPTION 'the suggestion is not under the login address with the institution'; END IF;
  RAISE NOTICE 'ok 7: suggestions are one per person';

  -- 8. Removing the account removes its list.
  DELETE FROM pre_registrations WHERE email = 'e2e+dbcheck-b2@sieamb.org';
  DELETE FROM users WHERE id = b;
  IF EXISTS (SELECT 1 FROM user_emails WHERE user_id = b) THEN RAISE EXCEPTION 'the list outlived the account'; END IF;
  RAISE NOTICE 'ok 8: the list goes with the account';
END $$;
