-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 2 VERIFICATION — correct_violation_fields()
--
-- Paired with wip-partb_step2_correct_fields_rpc.sql. Read-only.
-- Re-runnable. Terminal SELECT returns one PASS row.
--
-- 🔴 WHAT THIS FILE CANNOT DO, STATED UP FRONT
-- ─────────────────────────────────────────────
-- It cannot exercise the behaviour matrix. The function resolves the
-- caller with get_my_role() and auth.jwt(); in the SQL Editor the caller
-- is postgres with no JWT, so every call returns 'unauthenticated' at the
-- first branch. That is the same reason get_pm_ticket_summary is not
-- callable from the editor either.
--
-- So this file proves: the function EXISTS with the right signature,
-- DEFINER, grants and defaults; it EXECUTES far enough to refuse an
-- anonymous caller in words rather than dying; and every column it
-- writes actually exists on the table it writes to. plpgsql prepares the
-- SQL inside a function lazily, per statement, on first execution -- so a
-- phantom column deep in the body survives both CREATE and a call that
-- returns at the first branch. This project has been bitten by exactly
-- that (violations has no `company` column), which is why CF.4 checks
-- the columns against the catalog instead of trusting the body.
--
-- The role matrix, the tow-ticket block, the Other rules, append-only
-- notes and the history rows are proven by:
--     npm run uat -- --step B2
-- with real sessions on Test-LEGACY. Do not read a PASS here as "the
-- rules work".
-- ══════════════════════════════════════════════════════════════════════

-- ── CF.1 — signature, DEFINER, defaults ─────────────────────────────
DO $cf1$
DECLARE
  c_sig CONSTANT TEXT := 'public.correct_violation_fields(bigint,text,text,text,text,text,text,text,text)';
  v_oid OID;
  v_def BOOL;
  v_args TEXT;
  v_ndef INT;
BEGIN
  -- to_regprocedure, because parameter type modifiers get stripped and a
  -- name-only lookup cannot tell two overloads apart.
  v_oid := to_regprocedure(c_sig);
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'CF.1 SETUP FAILED — NOTHING VERIFIED: % not found. Apply step 2 first.', c_sig;
  END IF;

  SELECT prosecdef, pg_get_function_arguments(oid), pronargdefaults
    INTO v_def, v_args, v_ndef
    FROM pg_proc WHERE oid = v_oid;

  IF NOT v_def THEN
    RAISE EXCEPTION 'CF.1: the function is INVOKER. As INVOKER it cannot write violation_corrections at all (RLS there has no policies), and the CA would get a permission error instead of a correction.';
  END IF;

  -- 🔴 CREATE OR REPLACE SILENTLY DROPS PARAMETER DEFAULTS. If a later
  -- edit re-creates this function without them, every existing caller
  -- that omits a parameter gets PGRST202 "Could not find the function",
  -- which reads like a deploy problem rather than a signature one.
  IF v_ndef <> 7 THEN
    RAISE EXCEPTION 'CF.1: expected 7 parameters with DEFAULTs, found %. A CREATE OR REPLACE that omitted them would break every partial call. Arguments now: %', v_ndef, v_args;
  END IF;

  IF (SELECT count(*) FROM pg_proc WHERE proname = 'correct_violation_fields'
        AND pronamespace = 'public'::regnamespace) <> 1 THEN
    RAISE EXCEPTION 'CF.1: more than one correct_violation_fields overload exists. PostgREST answers PGRST203 "could not choose the best candidate" for calls the two share.';
  END IF;

  RAISE NOTICE 'CF.1 ok — one overload, DEFINER, 7 defaults';
END $cf1$;


-- ── CF.2 — grants ───────────────────────────────────────────────────
DO $cf2$
DECLARE
  c_sig CONSTANT TEXT := 'public.correct_violation_fields(bigint,text,text,text,text,text,text,text,text)';
  v_acl TEXT;
BEGIN
  SELECT coalesce(array_to_string(proacl, ' '), '(default)') INTO v_acl
    FROM pg_proc WHERE oid = to_regprocedure(c_sig);

  IF v_acl = '(default)' THEN
    RAISE EXCEPTION 'CF.2: the function has a DEFAULT acl, which in Supabase means EXECUTE to PUBLIC. A SECURITY DEFINER function granted to PUBLIC is reachable by anon.';
  END IF;
  IF v_acl LIKE '%=X/%' AND v_acl ~ '(^| )=X/' THEN
    RAISE EXCEPTION 'CF.2: PUBLIC holds EXECUTE (acl [%]). REVOKE ALL ... FROM PUBLIC is part of step 2 for a reason.', v_acl;
  END IF;
  IF v_acl LIKE '%anon=X%' THEN
    RAISE EXCEPTION 'CF.2: anon holds EXECUTE (acl [%]). Corrections are a company-admin authority.', v_acl;
  END IF;
  IF v_acl NOT LIKE '%authenticated=X%' THEN
    RAISE EXCEPTION 'CF.2: authenticated has no EXECUTE (acl [%]) — the CA portal cannot call it.', v_acl;
  END IF;
  RAISE NOTICE 'CF.2 ok — authenticated may execute, anon and PUBLIC may not (acl %)', v_acl;
END $cf2$;


-- ── CF.3 — EXECUTION. It must refuse an anonymous caller IN WORDS. ──
-- 🔴 A STRUCTURAL GATE CANNOT CATCH 42804 / 42883. The observed-time
-- history reader passed five source assertions and then raised
-- "operator does not exist: text = bigint" on every real call, because
-- nothing had ever called it. This calls it.
DO $cf3$
DECLARE v_res JSONB;
BEGIN
  -- As postgres with no JWT this must come back as a refusal, not an
  -- exception. A raised error here means the preamble itself is broken.
  BEGIN
    SELECT public.correct_violation_fields(-1, 'verification probe reason') INTO v_res;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'CF.3: 🔴 calling the function RAISED instead of returning a refusal — sqlstate %, message: %. Every caller in the product reads the refusal out of the returned JSON; a raise arrives as a transport error and the user sees a generic failure.', SQLSTATE, SQLERRM;
  END;

  IF v_res IS NULL THEN
    RAISE EXCEPTION 'CF.3: the function returned NULL rather than a JSON object.';
  END IF;
  IF v_res ->> 'error' IS DISTINCT FROM 'unauthenticated' THEN
    RAISE EXCEPTION 'CF.3: expected {"error":"unauthenticated"} for a caller with no JWT, got %. If this says ok, the role gate did not run.', v_res::TEXT;
  END IF;

  -- And it must not have written anything on the way to refusing.
  IF EXISTS (SELECT 1 FROM public.audit_logs
              WHERE action = 'VIOLATION_CORRECTED' AND record_id = '-1') THEN
    RAISE EXCEPTION 'CF.3: 🔴 a refused call wrote an audit row for violation -1.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.violation_corrections WHERE violation_id = -1) THEN
    RAISE EXCEPTION 'CF.3: 🔴 a refused call wrote a correction row for violation -1.';
  END IF;

  RAISE NOTICE 'CF.3 ok — executed, refused an anonymous caller in words, wrote nothing';
END $cf3$;


-- ── CF.4 — every column the body writes actually exists ─────────────
-- See the header: plpgsql prepares inner SQL lazily, so a phantom column
-- survives CREATE and survives CF.3. Checked against the catalog.
DO $cf4$
DECLARE v_missing TEXT;
BEGIN
  SELECT string_agg(t.tbl || '.' || t.col, ', ')
    INTO v_missing
    FROM (VALUES
      ('violations','violation_type'), ('violations','location'),
      ('violations','vehicle_make'),   ('violations','vehicle_model'),
      ('violations','vehicle_color'),  ('violations','notes'),
      ('violations','corrected_at'),   ('violations','tow_ticket_generated'),
      ('violations','voided_at'),      ('violations','property'),
      ('violation_corrections','violation_id'), ('violation_corrections','field'),
      ('violation_corrections','old_value'),    ('violation_corrections','new_value'),
      ('violation_corrections','reason'),       ('violation_corrections','other_description'),
      ('violation_corrections','corrected_by'),
      ('audit_logs','user_email'), ('audit_logs','action'), ('audit_logs','table_name'),
      ('audit_logs','record_id'),  ('audit_logs','old_values'), ('audit_logs','new_values'),
      ('audit_logs','notes')
    ) AS t(tbl, col)
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = t.tbl AND c.column_name = t.col
   );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'CF.4: 🔴 the function body names columns that do not exist: %. This is the public.violations-has-no-company-column class: CREATE accepts it, a refused call never reaches it, and the first real correction fails.', v_missing;
  END IF;
  RAISE NOTICE 'CF.4 ok — all 24 columns the body touches exist';
END $cf4$;


-- ── CF.5 — the reason vocabulary is present and complete ────────────
DO $cf5$
DECLARE v_src TEXT; v_n INT;
BEGIN
  SELECT prosrc INTO v_src FROM pg_proc
   WHERE oid = to_regprocedure('public.correct_violation_fields(bigint,text,text,text,text,text,text,text,text)');

  -- 17 codes: 16 reasons plus 'other'. Counted, not spot-checked, so a
  -- dropped code cannot hide behind the ones that remain.
  SELECT count(*) INTO v_n FROM unnest(ARRAY[
    'abandoned_vehicle','blocking_access','compact_cars_only','double_parked',
    'expired_visitor_pass','fire_lane','handicap_zone','inoperable_vehicle',
    'no_parking_permit','no_parking_zone','not_registered_visitor','parked_on_grass',
    'reserved_parking','tow_away_zone','visitor_parking_only','wrong_space','other'
  ]) AS code WHERE position('''' || code || '''' IN v_src) > 0;

  IF v_n <> 17 THEN
    RAISE EXCEPTION 'CF.5: only % of the 17 canonical reason codes appear in the body. A missing code is refused as invalid_violation_type, so a CA cannot correct a reason TO it and the failure looks like a bad input rather than a missing list entry.', v_n;
  END IF;

  -- 🔴 The TS file is the source of truth and SQL cannot read it. The
  -- gate that compares the two lists is scripts/verify-violation-corrections.ts.
  RAISE NOTICE 'CF.5 ok — all 17 codes present (equality with app/lib/tow-reasons.ts is asserted by the TS gate, not here)';
END $cf5$;


SELECT
  'PASS'::TEXT AS status,
  'Part B step 2 — correct_violation_fields'::TEXT AS subject,
  ARRAY['CF1_signature_definer_7_defaults_single_overload',
        'CF2_grants_authenticated_only',
        'CF3_EXECUTED_refuses_anonymous_in_words_and_writes_nothing',
        'CF4_every_written_column_exists',
        'CF5_all_17_reason_codes_present'] AS gates_verified,
  '🔴 The behaviour matrix (roles, tow-ticket block, Other rules, append-only notes, history rows) is NOT verified here and cannot be: the SQL Editor has no JWT, so every call refuses at the first branch. Run npm run uat -- --step B2.'::TEXT AS not_verified_here,
  now() AS verified_at;
