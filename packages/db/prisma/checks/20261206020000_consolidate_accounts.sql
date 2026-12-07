-- What 20261206020000_consolidate_accounts must do, asserted by scripts/dryrun.mjs inside a
-- transaction that is rolled back (ADR-012). Every address here is a test address.
DO $$
DECLARE
  ev uuid; adm uuid := gen_random_uuid();
  k uuid := gen_random_uuid(); g uuid := gen_random_uuid(); u uuid := gen_random_uuid(); x uuid := gen_random_uuid();
  r jsonb; paper uuid; paper2 uuid; reg uuid; reg2 uuid; n integer;
  fields jsonb := '{"title":"dbcheck paper","titleEn":"dbcheck paper","modality":"RESUMO_EXPANDIDO","areaRef":"a1","abstract":"x","keywords":["um"],"keywordsEn":["one"],"filePath":"dbcheck/x.pdf","fileName":"x.pdf","filePages":5,"locale":"pt-BR"}';
BEGIN
  SELECT id INTO ev FROM events WHERE slug = '2027';
  -- Logins as the login service makes them: each one gets its account and its primary address.
  INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
    (adm, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e+dbcheck-adm@sieamb.org', now(), now(), now()),
    (k,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e+dbcheck-keep@sieamb.org', now(), now(), now()),
    (g,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e+dbcheck-gone@sieamb.org', now(), now(), now()),
    (u,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e+dbcheck-unconfirmed@sieamb.org', NULL, now(), now()),
    (x,   '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'e2e+dbcheck-x@sieamb.org', now(), now(), now());
  IF (SELECT count(*) FROM users WHERE id IN (adm, k, g, u, x)) <> 5 THEN RAISE EXCEPTION 'logins did not get their accounts'; END IF;
  UPDATE users SET cpf = '52998224725', full_name = 'Dbcheck Fica' WHERE id = k;
  UPDATE users SET cpf = '11144477735', full_name = 'Dbcheck Sai', institution = 'UFCG', phone = '83999990000' WHERE id = g;
  INSERT INTO user_emails (user_id, email, confirmed_at, source) VALUES (g, 'e2e+dbcheck-gone2@sieamb.org', now(), 'ADDED_BY_ADMIN');

  -- What the account that goes away has: a paper it sent (it is its first author, by its own
  -- document), a paid-for registration, a role, a paper to review and a notice.
  r := public.save_submission(NULL, ev, g, fields, jsonb_build_array(
    '{"position":1,"fullName":"Dbcheck Sai","email":"e2e+dbcheck-gone@sieamb.org","cpf":"11144477735","passport":null,"country":null,"emails":["e2e+dbcheck-gone@sieamb.org"],"cpfs":["11144477735"],"passports":[]}'::jsonb), 3, 5, now());
  paper := (r ->> 'id')::uuid;
  r := public.save_submission(NULL, ev, x, fields, jsonb_build_array(
    '{"position":1,"fullName":"Dbcheck X","email":"e2e+dbcheck-x@sieamb.org","cpf":"39053344705","passport":null,"country":null,"emails":["e2e+dbcheck-x@sieamb.org"],"cpfs":["39053344705"],"passports":[]}'::jsonb), 3, 5, now());
  paper2 := (r ->> 'id')::uuid;
  INSERT INTO pre_registrations (event_id, full_name, email, institution, category, modality, cpf, consent_at, user_id)
  VALUES (ev, 'Dbcheck Sai', 'e2e+dbcheck-gone@sieamb.org', 'UFCG', 'PROFESSOR', 'PRESENCIAL', '11144477735', now(), g) RETURNING id INTO reg;
  INSERT INTO event_members (id, event_id, user_id, role) VALUES (gen_random_uuid(), ev, g, 'REVIEWER'), (gen_random_uuid(), ev, k, 'REVIEWER'), (gen_random_uuid(), ev, g, 'ORGANIZER');
  INSERT INTO submission_reviewers (submission_id, user_id, assigned_by) VALUES (paper2, g, adm), (paper2, k, adm);
  INSERT INTO notifications (user_id, event_id, kind) VALUES (g, ev, 'dbcheck');

  -- 1. Refusals write nothing.
  r := public.consolidate_accounts(k, k, adm, now());
  IF r ->> 'refused' <> 'same_account' THEN RAISE EXCEPTION 'joined an account to itself: %', r; END IF;
  r := public.consolidate_accounts(k, gen_random_uuid(), adm, now());
  IF r ->> 'refused' <> 'account_not_found' THEN RAISE EXCEPTION 'joined an account that does not exist: %', r; END IF;
  INSERT INTO pre_registrations (event_id, full_name, email, category, modality, cpf, consent_at, user_id)
  VALUES (ev, 'Dbcheck Fica', 'e2e+dbcheck-keep@sieamb.org', 'PROFESSOR', 'PRESENCIAL', '52998224725', now(), k) RETURNING id INTO reg2;
  r := public.consolidate_accounts(k, g, adm, now());
  IF r ->> 'refused' <> 'both_registered' THEN RAISE EXCEPTION 'two live registrations were joined: %', r; END IF;
  -- The one of the account that stays is removed by hand: now it stands in nobody's way.
  UPDATE pre_registrations SET deleted_at = now() WHERE id = reg2;
  INSERT INTO submission_reviewers (submission_id, user_id, assigned_by) VALUES (paper, k, adm);
  r := public.consolidate_accounts(k, g, adm, now());
  IF r ->> 'refused' <> 'reviews_own_paper' THEN RAISE EXCEPTION 'a reviewer became an author of the paper: %', r; END IF;
  DELETE FROM submission_reviewers WHERE submission_id = paper AND user_id = k;
  UPDATE users SET is_platform_admin = true WHERE id = g;
  r := public.consolidate_accounts(k, g, adm, now());
  IF r ->> 'refused' <> 'owner_account' THEN RAISE EXCEPTION 'the owner account was removed: %', r; END IF;
  UPDATE users SET is_platform_admin = false WHERE id = g;
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = g) OR (SELECT user_id FROM submissions WHERE id = paper) <> g THEN RAISE EXCEPTION 'a refusal changed something'; END IF;
  RAISE NOTICE 'ok 1: refusals write nothing';

  -- 2. The join moves everything and leaves one account and one login.
  r := public.consolidate_accounts(k, g, adm, now());
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'not joined: %', r; END IF;
  IF EXISTS (SELECT 1 FROM users WHERE id = g) OR EXISTS (SELECT 1 FROM auth.users WHERE id = g) THEN RAISE EXCEPTION 'the account or its login is still there'; END IF;
  IF (SELECT user_id FROM submissions WHERE id = paper) <> k THEN RAISE EXCEPTION 'the paper did not move'; END IF;
  IF (SELECT user_id FROM pre_registrations WHERE id = reg) <> k THEN RAISE EXCEPTION 'the registration did not move'; END IF;
  IF (SELECT user_id FROM pre_registrations WHERE id = reg2) IS NOT NULL THEN RAISE EXCEPTION 'the removed registration still holds the account'; END IF;
  IF (SELECT count(*) FROM event_members WHERE user_id = k AND event_id = ev) <> 2 THEN RAISE EXCEPTION 'roles: expected REVIEWER once and ORGANIZER'; END IF;
  IF (SELECT count(*) FROM submission_reviewers WHERE submission_id = paper2 AND user_id = k) <> 1 OR EXISTS (SELECT 1 FROM submission_reviewers WHERE user_id = g)
    THEN RAISE EXCEPTION 'review assignments not carried over once'; END IF;
  IF NOT EXISTS (SELECT 1 FROM notifications WHERE user_id = k AND kind = 'dbcheck') THEN RAISE EXCEPTION 'the notice did not move'; END IF;
  IF r -> 'moved' <> '{"papers":1,"registrations":1,"roles":1,"reviews":0,"notifications":1,"authorLines":1}'::jsonb THEN RAISE EXCEPTION 'unexpected counts: %', r -> 'moved'; END IF;
  RAISE NOTICE 'ok 2: papers, registration, roles, reviews and notices move; one account and one login are left';

  -- 3. Its addresses are now the other account's, confirmed as they were, and still one primary.
  IF (SELECT count(*) FROM user_emails WHERE user_id = k AND source = 'CONSOLIDATED' AND confirmed_at IS NOT NULL AND NOT is_primary
        AND email IN ('e2e+dbcheck-gone@sieamb.org', 'e2e+dbcheck-gone2@sieamb.org')) <> 2 THEN RAISE EXCEPTION 'the addresses were not kept as confirmed'; END IF;
  IF (SELECT count(*) FROM user_emails WHERE user_id = k AND is_primary) <> 1 THEN RAISE EXCEPTION 'not exactly one primary'; END IF;
  RAISE NOTICE 'ok 3: the addresses are kept';

  -- 4. The account that stays keeps its own document and takes what it lacked; the line
  --    written with the other document now says the document that stays.
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = k AND cpf = '52998224725' AND institution = 'UFCG' AND phone = '83999990000' AND full_name = 'Dbcheck Fica')
    THEN RAISE EXCEPTION 'the account that stays was not completed as expected'; END IF;
  IF NOT EXISTS (SELECT 1 FROM submission_authors WHERE submission_id = paper AND email = 'e2e+dbcheck-gone@sieamb.org' AND cpf = '52998224725')
    THEN RAISE EXCEPTION 'the author line kept the document of the account that went away'; END IF;
  RAISE NOTICE 'ok 4: one document, and the lines follow it';

  -- 5. An unconfirmed account joined in: its address is kept for the record and claims nothing.
  r := public.consolidate_accounts(k, u, adm, now());
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'unconfirmed account not joined: %', r; END IF;
  IF NOT EXISTS (SELECT 1 FROM user_emails WHERE user_id = k AND email = 'e2e+dbcheck-unconfirmed@sieamb.org' AND confirmed_at IS NULL AND NOT is_primary)
    THEN RAISE EXCEPTION 'the unconfirmed address was not kept as unconfirmed'; END IF;
  IF r -> 'emails' <> '[{"email":"e2e+dbcheck-unconfirmed@sieamb.org","counts":false}]'::jsonb THEN RAISE EXCEPTION 'unexpected addresses reported: %', r -> 'emails'; END IF;
  RAISE NOTICE 'ok 5: an unconfirmed address is kept and does not count';

  -- 6. A registration without an account is joined to an account, with its address.
  INSERT INTO pre_registrations (event_id, full_name, email, category, modality, cpf, consent_at)
  VALUES (ev, 'Dbcheck X de novo', 'e2e+dbcheck-x-outro@sieamb.org', 'PROFESSOR', 'PRESENCIAL', '39053344705', now()) RETURNING id INTO reg;
  r := public.consolidate_registration(reg, x, adm, now());
  IF r <> '{"ok":true,"email":"e2e+dbcheck-x-outro@sieamb.org","emailKept":true}'::jsonb THEN RAISE EXCEPTION 'registration not joined: %', r; END IF;
  IF (SELECT user_id FROM pre_registrations WHERE id = reg) <> x
     OR NOT EXISTS (SELECT 1 FROM user_emails WHERE user_id = x AND email = 'e2e+dbcheck-x-outro@sieamb.org' AND confirmed_at IS NOT NULL AND source = 'CONSOLIDATED')
    THEN RAISE EXCEPTION 'the registration or its address is not the account''s'; END IF;
  -- Asked again, and for an account that already has a live registration: refused.
  r := public.consolidate_registration(reg, x, adm, now());
  IF r ->> 'refused' <> 'registration_taken' THEN RAISE EXCEPTION 'a joined registration was joined again: %', r; END IF;
  INSERT INTO pre_registrations (event_id, full_name, email, category, modality, cpf, consent_at)
  VALUES (ev, 'Dbcheck X outra vez', 'e2e+dbcheck-x-terceiro@sieamb.org', 'PROFESSOR', 'PRESENCIAL', '39053344705', now()) RETURNING id INTO reg2;
  r := public.consolidate_registration(reg2, x, adm, now());
  IF r ->> 'refused' <> 'both_registered' THEN RAISE EXCEPTION 'a second live registration was joined: %', r; END IF;
  r := public.consolidate_registration(gen_random_uuid(), x, adm, now());
  IF r ->> 'refused' <> 'registration_not_found' THEN RAISE EXCEPTION 'joined a registration that does not exist: %', r; END IF;
  RAISE NOTICE 'ok 6: a registration is joined once, with its address';

  -- 7. A dismissed pair is stored once, in order.
  INSERT INTO duplicate_dismissals (event_id, first_key, second_key, dismissed_by) VALUES (ev, 'registration:a', 'user:b', adm);
  BEGIN
    INSERT INTO duplicate_dismissals (event_id, first_key, second_key) VALUES (ev, 'user:b', 'registration:a');
    RAISE EXCEPTION 'a pair was stored out of order';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO duplicate_dismissals (event_id, first_key, second_key) VALUES (ev, 'registration:a', 'user:b');
    RAISE EXCEPTION 'a pair was stored twice';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  RAISE NOTICE 'ok 7: a dismissed pair is stored once';
END $$;
