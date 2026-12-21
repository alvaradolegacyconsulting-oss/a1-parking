-- ══════════════════════════════════════════════════════════════════════
-- wip-20261221_observed_at_history_record_id_cast_verification.sql
--
-- Paired with wip-20261221_observed_at_history_record_id_cast.sql.
-- Read-only except for one audit row that is rolled back.
--
-- Run it AFTER the hotfix. Paste the whole file, Run once. On success
-- the LAST statement returns one PASS row; any failed gate raises and
-- nothing after it runs, so silence means the file did not run rather
-- than that it passed.
--
-- ── 🔴 WHAT THIS FILE CANNOT DO, AND WHY IT MATTERS HERE ────────────
-- It cannot call get_violation_observed_at_history and reach the line
-- that was broken. The function's FIRST act is get_my_role(), and the
-- SQL Editor carries no user JWT, so the owner is turned away with
-- 'unauthenticated' three lines in — before the query that raised
-- 42883 is ever planned. Calling it from here and seeing a clean
-- 'unauthenticated' object back would prove only that the function
-- exists. That is very close to what the step-3 verification already
-- did, and that file passed on a function that did not work.
--
-- So this file does the next strongest thing: it executes the PREDICATE
-- itself, in both forms, against the real audit_logs column, and
-- asserts that the uncast form still raises. That keeps the structural
-- assertion in H1 anchored to a real failure rather than to a habit.
--
-- 🔴 THE FUNCTION-LEVEL EXECUTION GATE IS THE OTHER HALF, AND IT IS
-- NOT OPTIONAL:
--
--     npm run verify:observedtime
--
-- It signs in as a real company admin, corrects a canary violation and
-- reads the history back. That is the run that found this defect; a
-- green PASS row below without a green run there means the read path is
-- still unverified.
-- ══════════════════════════════════════════════════════════════════════

-- ── H0 — signature, DEFINER and grants survived CREATE OR REPLACE ───
DO $h0$
DECLARE
  v_oid    oid;
  v_secdef BOOLEAN;
  v_acl    TEXT;
  v_args   TEXT;
BEGIN
  -- to_regprocedure, because parameter type MODIFIERS are stripped from
  -- pg_get_function_arguments and a name comparison would drift.
  v_oid := to_regprocedure('public.get_violation_observed_at_history(bigint)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'HC.H0: get_violation_observed_at_history(bigint) does not exist with that exact signature. If the argument list changed, every caller in the app is now calling a function that is not there.';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''), pg_get_function_arguments(oid)
    INTO v_secdef, v_acl, v_args
    FROM pg_proc WHERE oid = v_oid;

  IF NOT v_secdef THEN
    RAISE EXCEPTION 'HC.H0: the reader is INVOKER. It must be DEFINER — it exists precisely because audit_logs has no company-scoped SELECT policy for a company admin, so as INVOKER it returns an empty history to everyone and looks like "no corrections".';
  END IF;
  IF v_acl ~ '(^|,)\s*=' OR v_acl ~ 'anon=' THEN
    RAISE EXCEPTION 'HC.H0: the reader is executable by PUBLIC or anon (%). SECURITY DEFINER functions inherit EXECUTE to PUBLIC by default in this project; the REVOKEs in the hotfix did not take.', v_acl;
  END IF;
  IF v_acl !~ 'authenticated=' THEN
    RAISE EXCEPTION 'HC.H0: authenticated has no EXECUTE on the reader (acl %) — the company admin cannot call it at all', v_acl;
  END IF;
  -- No parameter DEFAULT existed before and none must appear now;
  -- CREATE OR REPLACE silently drops defaults, so this records that
  -- there was nothing to drop.
  IF v_args ~ 'DEFAULT' THEN
    RAISE EXCEPTION 'HC.H0: the reader now has a parameter DEFAULT (%). It had none; adding one changes what PostgREST resolves.', v_args;
  END IF;
  RAISE NOTICE 'HC.H0 ok — %(%), DEFINER, acl %', 'get_violation_observed_at_history', v_args, v_acl;
END $h0$;


-- ── H1 — the comparison carries the cast, and no uncast one is left ─
DO $h1$
DECLARE
  v_src    TEXT;
  v_rest   TEXT;
BEGIN
  SELECT prosrc INTO v_src
    FROM pg_proc WHERE oid = to_regprocedure('public.get_violation_observed_at_history(bigint)');

  -- 🔴 Strip -- comments FIRST, keeping newlines. The fix line carries a
  -- trailing comment that names the very thing being asserted, and a
  -- comment that quotes the assertion must not be able to satisfy it.
  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');

  IF v_src !~ 'a\.record_id\s*=\s*p_violation_id\s*::\s*TEXT' THEN
    RAISE EXCEPTION 'HC.H1: 🔴 the record_id comparison does NOT carry ::TEXT. audit_logs.record_id is TEXT and the parameter is BIGINT; Postgres has no text = bigint operator, so every company-admin call raises 42883 and the correction history is unreadable. This is the defect the hotfix exists for.';
  END IF;

  -- Remove the good form and assert nothing uncast is left behind — a
  -- second comparison added later would fail in exactly the same way
  -- and this is the only check that would see it.
  v_rest := regexp_replace(v_src, 'a\.record_id\s*=\s*p_violation_id\s*::\s*TEXT', '', 'g');
  IF v_rest ~ 'record_id\s*=\s*p_violation_id' THEN
    RAISE EXCEPTION 'HC.H1: an UNCAST record_id = p_violation_id comparison is still present somewhere in the body. One cast comparison is not enough if a second, uncast one runs first.';
  END IF;

  -- The rest of the body must be the step-3 function, unchanged. A
  -- hotfix that quietly relaxed the role gate or the company scope
  -- while "just adding a cast" is the thing to catch here.
  IF position('role_not_authorized' IN v_src) = 0
     OR position('property_not_authorized_for_ca' IN v_src) = 0
     OR position('unauthenticated' IN v_src) = 0
     OR position('not_found' IN v_src) = 0 THEN
    RAISE EXCEPTION 'HC.H1: one of the four refusals is gone from the reader (unauthenticated / role_not_authorized / not_found / property_not_authorized_for_ca). The hotfix was meant to change ONE comparison.';
  END IF;
  IF position('VIOLATION_OBSERVED_AT_CORRECTED' IN v_src) = 0 THEN
    RAISE EXCEPTION 'HC.H1: the reader no longer filters on action = VIOLATION_OBSERVED_AT_CORRECTED — it would return audit rows for other actions on the same violation.';
  END IF;
  IF v_src ~ '\mLIMIT\M' THEN
    RAISE EXCEPTION 'HC.H1: a LIMIT appeared in the reader. A silently truncated tamper history is worse than a slow one.';
  END IF;
END $h1$;


-- ── H2 — audit_logs.record_id is STILL text ─────────────────────────
-- If this column is ever migrated to bigint, ::TEXT becomes the wrong
-- fix and this gate is what says so, rather than a second 42883.
DO $h2$
DECLARE
  v_type TEXT;
BEGIN
  SELECT format_type(atttypid, atttypmod) INTO v_type
    FROM pg_attribute
   WHERE attrelid = 'public.audit_logs'::regclass
     AND attname = 'record_id' AND attnum > 0 AND NOT attisdropped;

  IF v_type IS NULL THEN
    RAISE EXCEPTION 'HC.H2: public.audit_logs has no record_id column. Nothing below measures anything.';
  END IF;
  IF v_type NOT IN ('text', 'character varying') THEN
    RAISE EXCEPTION 'HC.H2: audit_logs.record_id is now %, not text. The ::TEXT cast in the reader is comparing a number to a string representation of a number — change the fix, do not keep this gate green.', v_type;
  END IF;
  RAISE NOTICE 'HC.H2 ok — audit_logs.record_id is %', v_type;
END $h2$;


-- ── H-EXEC — the predicate itself, both forms, on the real column ────
-- Writes ONE audit row against a sentinel record_id and rolls back.
-- This does not touch violations and does not touch a tenant's data.
BEGIN;

DO $hx$
DECLARE
  -- A sentinel that cannot collide with a real violation id. Negative,
  -- so no bigserial will ever reach it.
  c_id   CONSTANT BIGINT := -987654321;
  v_hit  INT;
  v_code TEXT;
BEGIN
  INSERT INTO public.audit_logs
    (user_email, action, table_name, record_id, old_values, new_values, notes, created_at)
  VALUES
    ('hotfix-probe@localhost', 'VIOLATION_OBSERVED_AT_CORRECTED', 'violations', c_id,
     jsonb_build_object('observed_at', NULL),
     jsonb_build_object('observed_at', to_jsonb(now())),
     'HC.H-EXEC probe row — rolled back', now());

  -- (1) The UNCAST form must still raise. If it does not, the premise
  -- of the hotfix is wrong and H1 is asserting a cast that was never
  -- needed — which would mean the real cause of the 42883 is elsewhere
  -- and still unfixed.
  BEGIN
    SELECT count(*) INTO v_hit
      FROM public.audit_logs a
     WHERE a.table_name = 'violations'
       AND a.record_id = c_id
       AND a.action = 'VIOLATION_OBSERVED_AT_CORRECTED';
    RAISE EXCEPTION 'HC.H-EXEC: 🔴 the UNCAST comparison record_id = <bigint> did NOT raise — it returned % row(s). audit_logs.record_id must have changed type, or an implicit cast now exists. The hotfix is then addressing something that is not the cause, and the 42883 the company admin saw has another source that is still open.', v_hit;
  EXCEPTION WHEN undefined_function THEN
    GET STACKED DIAGNOSTICS v_code = RETURNED_SQLSTATE;
    RAISE NOTICE 'HC.H-EXEC (1) ok — the uncast comparison raises % as expected', v_code;
  END;

  -- (2) The CAST form must find exactly the probe row.
  SELECT count(*) INTO v_hit
    FROM public.audit_logs a
   WHERE a.table_name = 'violations'
     AND a.record_id = c_id::TEXT
     AND a.action = 'VIOLATION_OBSERVED_AT_CORRECTED';

  IF v_hit <> 1 THEN
    RAISE EXCEPTION 'HC.H-EXEC: the CAST comparison found % probe row(s), expected exactly 1. The cast is syntactically valid but does not match what the INSERT stored — read how record_id is written before trusting the fix.', v_hit;
  END IF;

  RAISE NOTICE 'HC.H-EXEC (2) ok — the cast comparison matches the stored record_id exactly';
END $hx$;

ROLLBACK;


-- ── H3 — post-rollback: the probe row is gone ───────────────────────
-- Runs OUTSIDE the transaction above, so it reads committed state.
DO $h3$
DECLARE
  v_left INT;
BEGIN
  SELECT count(*) INTO v_left
    FROM public.audit_logs
   WHERE record_id = '-987654321' OR user_email = 'hotfix-probe@localhost';
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'HC.H3: % probe audit row(s) survived the rollback. Delete them: DELETE FROM public.audit_logs WHERE user_email = ''hotfix-probe@localhost'' RETURNING id;', v_left;
  END IF;
END $h3$;


-- ── H4 — the writer still writes what the reader now reads ──────────
-- The two halves must agree. A cast on the read side is only correct
-- while the write side keeps putting the bare id in record_id.
DO $h4$
DECLARE
  v_src TEXT;
BEGIN
  SELECT prosrc INTO v_src
    FROM pg_proc
   WHERE oid = to_regprocedure('public.correct_violation_observed_at(bigint, timestamptz, text)');
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'HC.H4: correct_violation_observed_at(bigint, timestamptz, text) is missing — the writer this reader depends on is not there.';
  END IF;
  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');
  IF position('record_id' IN v_src) = 0 THEN
    RAISE EXCEPTION 'HC.H4: the correction RPC no longer writes record_id. The reader keys on it, so the history would be permanently empty.';
  END IF;
  IF position('VIOLATION_OBSERVED_AT_CORRECTED' IN v_src) = 0 THEN
    RAISE EXCEPTION 'HC.H4: the correction RPC no longer writes action = VIOLATION_OBSERVED_AT_CORRECTED, which is what the reader filters on.';
  END IF;
END $h4$;


-- ── PASS ─────────────────────────────────────────────────────────────
-- Last statement in the paste, so the SQL Editor shows it.
SELECT
  'PASS'::TEXT                                   AS status,
  'get_violation_observed_at_history'::TEXT      AS subject,
  ARRAY['H0_signature_definer_grants',
        'H1_cast_present_no_uncast_left',
        'H2_record_id_still_text',
        'H-EXEC_uncast_raises_cast_matches',
        'H3_probe_row_gone',
        'H4_writer_and_reader_agree']            AS gates_verified,
  '🔴 NOT SUFFICIENT ALONE — the function-level execution gate is npm run verify:observedtime'::TEXT AS see_also,
  now()                                          AS verified_at;
