-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 4b VERIFICATION v2 — the two ticket readers
--
-- SUPERSEDES wip-partb_step4b_ticket_readers_verification.sql. Run this
-- one. The earlier file's CV.4 reported a false failure -- see below.
--
-- Paired with wip-partb_step4b_ticket_readers.sql. Re-runnable.
-- Read-only apart from one canary violation that it creates and removes
-- with a read-back. Terminal SELECT returns one PASS row.
--
-- 🔴 WHY THERE IS A v2 (2026-12-21)
-- v1's CV.4 asserted corrections_view at the TOP LEVEL of
-- get_violation_by_view_token's payload and failed with "carries NO
-- corrections_view key. Keys present: photos, violation."
--
-- The patch was fine; the CHECK was wrong. That reader returns a NESTED
-- payload -- {violation: {...}, photos: [...]} -- which
-- app/ticket/view/[token]/page.tsx has always destructured that way. The
-- patch anchors on 'observed_at', which lives INSIDE the violation
-- object, so corrections_view landed beside it, which is where it
-- belongs. get_pm_ticket_summary, by contrast, returns a FLAT object, so
-- its key IS top level.
--
-- The earlier "20 keys and no observed_at" measurement that shaped v1 was
-- taken on the INNER object and then carried forward as though it were
-- the whole payload. v2 resolves the container first and says which shape
-- it found, so the next reader does not have to rediscover this.
--
-- 🔴 WHAT IT CAN AND CANNOT EXECUTE
-- get_violation_by_view_token gates on the TOKEN ALONE and never looks at
-- the caller's role, so it IS callable here and CV.4 calls it for real.
-- get_pm_ticket_summary resolves the caller with get_my_role(), so in the
-- SQL Editor it refuses before projecting anything -- CV.5 therefore
-- checks its body and its grants, and the executed proof comes from
--     npm run uat -- --step B4
-- with a manager session. That asymmetry is stated rather than papered
-- over: a patched body whose row prefix was captured wrong fails only at
-- execution.
-- ══════════════════════════════════════════════════════════════════════

-- ── CV.1 — the helper is granted to NOBODY ──────────────────────────
DO $cv1$
DECLARE v_acl TEXT; v_def BOOL;
BEGIN
  IF to_regprocedure('public.violation_correction_public_view(bigint)') IS NULL THEN
    RAISE EXCEPTION 'CV.1 SETUP FAILED — NOTHING VERIFIED: violation_correction_public_view does not exist. Apply step 4a first.';
  END IF;
  SELECT prosecdef, coalesce(array_to_string(proacl,' '), '(default)')
    INTO v_def, v_acl
    FROM pg_proc WHERE oid = to_regprocedure('public.violation_correction_public_view(bigint)');

  IF NOT v_def THEN
    RAISE EXCEPTION 'CV.1: the helper is INVOKER. violation_corrections has RLS with no policies, so as INVOKER it returns an empty view for every violation -- the readers would show "never corrected" for a corrected violation.';
  END IF;
  IF v_acl = '(default)' THEN
    RAISE EXCEPTION 'CV.1: 🔴 the helper has a DEFAULT acl, which in Supabase means EXECUTE to PUBLIC. It takes a bare violation id and NO token, so a PUBLIC grant turns it into an enumeration oracle over every tenant''s corrections.';
  END IF;
  IF v_acl LIKE '%anon=X%' OR v_acl LIKE '%authenticated=X%' THEN
    RAISE EXCEPTION 'CV.1: 🔴 the helper is granted to anon or authenticated (acl [%]). Its callers are DEFINER functions that run as the owner and need no grant; a direct grant is an id-enumerable correction reader.', v_acl;
  END IF;
  RAISE NOTICE 'CV.1 ok — helper is DEFINER and granted to nobody (acl %)', v_acl;
END $cv1$;


-- ── CV.2 — both readers call it, exactly once each ──────────────────
DO $cv2$
DECLARE r RECORD; v_def TEXT; v_calls INT; v_keys INT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.get_violation_by_view_token(text)', 'public ticket'),
      ('public.get_pm_ticket_summary(bigint)',     'PM summary')
    ) AS t(sig, label)
  LOOP
    IF to_regprocedure(r.sig) IS NULL THEN
      RAISE EXCEPTION 'CV.2 SETUP FAILED — NOTHING VERIFIED: % does not exist.', r.sig;
    END IF;
    v_def := pg_get_functiondef(to_regprocedure(r.sig));

    SELECT count(*) INTO v_calls FROM regexp_matches(v_def, 'violation_correction_public_view\s*\(', 'g');
    IF v_calls <> 1 THEN
      RAISE EXCEPTION 'CV.2: % (%) calls the helper % time(s), expected exactly 1. 0 means step 4b never reached it; more than 1 means the patch ran twice and the key is duplicated.', r.sig, r.label, v_calls;
    END IF;

    SELECT count(*) INTO v_keys FROM regexp_matches(v_def, '''corrections_view''\s*,', 'g');
    IF v_keys <> 1 THEN
      RAISE EXCEPTION 'CV.2: % (%) projects ''corrections_view'' % time(s), expected 1.', r.sig, r.label, v_keys;
    END IF;

    -- 🔴 THE KEY THE DEC 21 ARC LOST. observed_at must still be there:
    -- the patch anchors ON it, and a regex that consumed instead of
    -- re-emitting it would silently drop the motorist's observed time.
    IF (SELECT count(*) FROM regexp_matches(v_def, '''observed_at''\s*,', 'g')) <> 1 THEN
      RAISE EXCEPTION 'CV.2: 🔴 % (%) no longer projects ''observed_at'' exactly once. The patch anchors on that key and must re-emit it; losing it would remove the observed time from the ticket, which is the exact defect this arc spent Dec 21 fixing.', r.sig, r.label;
    END IF;
  END LOOP;
  RAISE NOTICE 'CV.2 ok — both readers call the helper once, project corrections_view once, and still project observed_at';
END $cv2$;


-- ── CV.3 — grants on the readers themselves are unchanged ───────────
DO $cv3$
DECLARE v_pub TEXT; v_pm TEXT;
BEGIN
  SELECT coalesce(array_to_string(proacl,' '),'(default)') INTO v_pub
    FROM pg_proc WHERE oid = to_regprocedure('public.get_violation_by_view_token(text)');
  SELECT coalesce(array_to_string(proacl,' '),'(default)') INTO v_pm
    FROM pg_proc WHERE oid = to_regprocedure('public.get_pm_ticket_summary(bigint)');

  -- The motorist ticket is reached without a login, so anon MUST keep it.
  IF v_pub NOT LIKE '%anon=X%' THEN
    RAISE EXCEPTION 'CV.3: 🔴 anon lost EXECUTE on get_violation_by_view_token (acl [%]). Every motorist ticket link is now broken. CREATE OR REPLACE keeps grants, so this means something else changed them.', v_pub;
  END IF;
  -- And the PM summary must NOT have gained it.
  IF v_pm LIKE '%anon=X%' THEN
    RAISE EXCEPTION 'CV.3: 🔴 anon holds EXECUTE on get_pm_ticket_summary (acl [%]). That reader is for an authenticated manager.', v_pm;
  END IF;
  RAISE NOTICE 'CV.3 ok — anon keeps the public reader, anon still absent from the PM reader';
END $cv3$;


-- ── CV.4 — EXECUTION, end to end, on the motorist reader ────────────
-- 🔴 THE ONLY GATE HERE THAT WOULD CATCH A MIS-CAPTURED ROW PREFIX. The
-- patch builds its argument from a regex backreference; if that captured
-- the wrong prefix the body still CREATEs cleanly and fails on the first
-- real call. So: make a canary, confirm it, give it a token, call the
-- function the way the website does, and read the key back.
DO $cv4$
DECLARE
  c_company CONSTANT TEXT := 'Test-LEGACY';
  c_name    CONSTANT TEXT := 'Test Legacy Property';
  v_env     TEXT;
  v_id      BIGINT;
  v_tok     TEXT;
  v_out     JSONB;
  v_v       JSONB;
  v_shape   TEXT;
  v_del     BIGINT;
BEGIN
  SELECT company_env INTO v_env FROM public.companies WHERE name = c_company;
  IF v_env IS NULL THEN
    RAISE EXCEPTION 'CV.4 SETUP FAILED — NOTHING VERIFIED: company "%" not found.', c_company;
  END IF;
  IF v_env <> 'test' THEN
    RAISE EXCEPTION 'CV.4 SETUP FAILED — NOTHING VERIFIED: "%" has company_env=''%'', not ''test''. This gate inserts a canary violation and will not do that on a production tenant.', c_company, v_env;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.properties WHERE name = c_name) THEN
    RAISE EXCEPTION 'CV.4 SETUP FAILED — NOTHING VERIFIED: property "%" not found.', c_name;
  END IF;

  v_tok := 'zzpartbcv4' || replace(gen_random_uuid()::TEXT, '-', '');

  BEGIN
    INSERT INTO public.violations
      (plate, violation_type, property, is_confirmed, view_token, view_token_expires_at)
    VALUES ('ZZPBCV4', 'fire_lane', c_name, true, v_tok, now() + INTERVAL '1 hour')
    RETURNING id INTO v_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'CV.4 SETUP FAILED — NOTHING VERIFIED: the canary INSERT at "%" was refused — sqlstate %, message: %. Another trigger on violations refused the row, so the reader is UNMEASURED rather than passing.', c_name, SQLSTATE, SQLERRM;
  END;

  v_out := public.get_violation_by_view_token(v_tok);

  IF v_out IS NULL THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: the reader returned NULL for a confirmed canary with a live token. Its own gates (token length, expiry, is_confirmed) are the first thing to check.';
  END IF;

  -- 🔴 RESOLVE THE CONTAINER BEFORE LOOKING FOR THE KEY. This payload is
  -- {violation: {...}, photos: [...]}, so the violation's own fields --
  -- observed_at, and now corrections_view -- live one level down. v1
  -- looked at the top level, found photos and violation, and reported a
  -- patch failure that had not happened.
  IF v_out ? 'violation' THEN
    v_shape := 'nested under "violation"';
    v_v     := v_out -> 'violation';
  ELSE
    v_shape := 'flat';
    v_v     := v_out;
  END IF;

  IF jsonb_typeof(v_v) <> 'object' THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: the violation container is a %, not an object. Payload: %', jsonb_typeof(v_v), v_out::TEXT;
  END IF;

  -- 🔴 PRESENT, not merely non-null. A missing key and a key whose value
  -- is JSON null both read as NULL through ->> , and "the patch never
  -- landed" is a different failure from "there are no corrections".
  IF NOT (v_v ? 'corrections_view') THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: 🔴 the motorist ticket carries NO corrections_view key. Container is %, keys present there: %. Top-level keys: %. This reader projects an EXPLICIT key list -- exactly how observed_at went missing from it for a day.', v_shape, (SELECT string_agg(k, ', ' ORDER BY k) FROM jsonb_object_keys(v_v) k), (SELECT string_agg(k, ', ' ORDER BY k) FROM jsonb_object_keys(v_out) k);
  END IF;
  IF NOT (v_v -> 'corrections_view' ? 'count') THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: corrections_view is present but has no count key: %. The helper returned something unexpected.', (v_v -> 'corrections_view')::TEXT;
  END IF;
  IF (v_v -> 'corrections_view' ->> 'count') <> '0' THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: a brand-new canary reports % corrections. It has never been corrected, so this is reading another violation''s history -- check the row prefix the patch captured.', (v_v -> 'corrections_view' ->> 'count');
  END IF;

  -- 🔴 AND IT MUST NOT CARRY THE ACTOR OR THE REASON. This is the
  -- motorist's page.
  IF (v_v -> 'corrections_view')::TEXT LIKE '%corrected_by%'
     OR (v_v -> 'corrections_view')::TEXT LIKE '%"reason"%' THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: 🔴 the motorist ticket''s correction view carries corrected_by or reason: %. Staff identity and internal process must not reach a page anyone with a link can open.', (v_v -> 'corrections_view')::TEXT;
  END IF;

  -- Also still carrying what it carried before.
  IF NOT (v_v ? 'observed_at') THEN
    DELETE FROM public.violations WHERE id = v_id;
    RAISE EXCEPTION 'CV.4: 🔴 observed_at is GONE from the motorist ticket. The patch anchored on it and failed to re-emit it.';
  END IF;

  DELETE FROM public.violations WHERE id = v_id RETURNING id INTO v_del;
  IF v_del IS DISTINCT FROM v_id THEN
    RAISE EXCEPTION 'CV.4: 🔴 CLEANUP INCOMPLETE — canary violation % survived. It is CONFIRMED and carries a LIVE VIEW TOKEN, i.e. a reachable public ticket. Remove it by hand now.', v_id;
  END IF;
  IF EXISTS (SELECT 1 FROM public.violations WHERE id = v_id) THEN
    RAISE EXCEPTION 'CV.4: 🔴 CLEANUP INCOMPLETE — canary % is still present after DELETE ... RETURNING.', v_id;
  END IF;

  RAISE NOTICE 'CV.4 ok — motorist reader executed, payload %, corrections_view PRESENT with count 0, no actor or reason, observed_at intact, canary % removed and read back', v_shape, v_id;
END $cv4$;


-- ── CV.5 — no canary residue from any earlier run ───────────────────
DO $cv5$
DECLARE v_n INT;
BEGIN
  SELECT count(*) INTO v_n FROM public.violations WHERE plate = 'ZZPBCV4';
  IF v_n > 0 THEN
    RAISE EXCEPTION 'CV.5: 🔴 % ZZPBCV4 canary violation(s) left behind by an earlier run, and they are confirmed with live view tokens. DELETE FROM public.violations WHERE plate = ''ZZPBCV4'';', v_n;
  END IF;
  RAISE NOTICE 'CV.5 ok — no canary residue';
END $cv5$;


SELECT
  'PASS'::TEXT AS status,
  'Part B step 4b (v2) — corrections_view on both ticket readers'::TEXT AS subject,
  ARRAY['CV1_helper_definer_and_granted_to_nobody',
        'CV2_both_readers_call_it_once_and_still_project_observed_at',
        'CV3_reader_grants_unchanged_anon_kept_and_not_gained',
        'CV4_EXECUTED_motorist_reader_container_resolved_key_present_no_actor_no_reason',
        'CV5_no_canary_residue'] AS gates_verified,
  '🔴 get_pm_ticket_summary is NOT executed here — it resolves the caller role, so the SQL Editor is refused before it projects anything. Its executed proof is npm run uat -- --step B4.'::TEXT AS not_verified_here,
  now() AS verified_at;
