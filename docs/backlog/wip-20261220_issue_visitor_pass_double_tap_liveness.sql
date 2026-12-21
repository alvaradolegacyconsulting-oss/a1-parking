-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_issue_visitor_pass_double_tap_liveness.sql
--
-- 🟡 NOT APPLIED. Freeze exception, ruled 2026-12-20: a prohibited plate
-- can be told it is covered.
--
-- Paired: wip-20261220_issue_visitor_pass_double_tap_liveness_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block as ONE block. Run ONCE.
--
-- 🔴 CAPTURE THE LIVE BODY FIRST, BEFORE YOU RUN THIS:
--
--   SELECT pg_get_functiondef(oid) FROM pg_proc
--    WHERE oid = to_regprocedure(
--      'public.issue_visitor_pass(text,text,text,text,text,integer)');
--
-- Save that output. This file PATCHES the live body in place rather
-- than re-issuing it, and the saved copy is what you restore from.
-- ════════════════════════════════════════════════════════════════════
--
-- ── THE DEFECT ──────────────────────────────────────────────────────
-- Found while answering why `verify:prohibitions` was red. The gate's
-- two failing lines are correct and were correct.
--
-- The double-tap branch (2026-10-17 renewal work) selects the LAST row
-- for (property, normalized plate, normalized unit) and returns it when
-- it is under two minutes old:
--
--   IF v_last.id IS NOT NULL AND v_last.created_at > now() - DOUBLE_TAP_WINDOW THEN
--     v_outcome := 'double_tap'; v_report := v_last;   -- creates nothing
--
-- No `is_active` test. No `expires_at` test. Two consequences:
--
--   1. It writes no row, so visitor_passes_plate_prohibition_trigger —
--      a BEFORE INSERT OR UPDATE trigger — never runs. A trigger cannot
--      refuse a write that does not happen. (The trigger IS live: a
--      direct insert and a cold RPC call both refuse with
--      plate_prohibited. This was verified before this file was
--      written, so do not re-diagnose it as "never applied".)
--   2. The row it returns may have been REVOKED seconds earlier — by
--      the prohibition itself, which revokes live passes as it is added.
--      For two minutes, an identical request returns the cancelled pass
--      with ok:true and its ORIGINAL expiry. The guest is told they are
--      covered until tomorrow, for a plate the manager has just
--      prohibited because the car is on the lot right now.
--
-- Not specific to prohibitions: ANY revocation inside that window is
-- resurrected by the next identical request — a manual revoke, a
-- resident's own removal.
--
-- ── THE FIX ─────────────────────────────────────────────────────────
-- One predicate. A double tap is only a double tap if the thing it
-- would be duplicating is still real. A revoked or expired last row
-- falls through to the INSERT, where the limit trigger and the
-- prohibition trigger both get their say — which is the behaviour the
-- gate has been asserting all along.
--
-- 🔴 THIS DOES NOT TURN A DOUBLE TAP INTO A RENEWAL. The Oct 17 ruling
-- that a renewal creates a new row and counts toward the rolling 30 is
-- untouched: a revoked last row now takes the INSERT path, which is the
-- renewal path, and is counted by enforce_visitor_pass_limit exactly as
-- a renewal should be.
--
-- ── WHY PATCHED IN PLACE AND NOT RE-ISSUED ──────────────────────────
-- 🔴 THE LIVE BODY CANNOT BE READ FROM A BUILD SESSION (no exec_sql RPC
-- in this project) AND THE TREE CANNOT BE TRUSTED TO MATCH IT. The live
-- `visitor_passes` has a `pass_token` column, so the 2026-10-22 token
-- version is what is deployed — and THAT FILE IS STILL IN
-- docs/backlog/wip-, not migrations/. So the repo does not reliably
-- record what is live. A CREATE OR REPLACE from the tree could silently
-- revert whatever has happened since.
--
-- Instead: read the live definition, assert the fragment appears
-- EXACTLY ONCE, rewrite that fragment, and re-assert that the
-- signature, DEFINER flag and grants are unchanged. Every failure path
-- raises and says NOTHING CHANGED.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

DO $patch$
DECLARE
  c_sig CONSTANT TEXT := 'public.issue_visitor_pass(text,text,text,text,text,integer)';
  v_oid      OID;
  v_src      TEXT;
  v_new      TEXT;
  v_hits     INT;
  v_def_before  BOOL;
  v_acl_before  TEXT;
  v_args_before TEXT;
  v_def_after   BOOL;
  v_acl_after   TEXT;
  v_args_after  TEXT;
  c_old CONSTANT TEXT :=
    'IF v_last.id IS NOT NULL AND v_last.created_at > now() - DOUBLE_TAP_WINDOW THEN';
  c_new CONSTANT TEXT :=
    'IF v_last.id IS NOT NULL AND v_last.created_at > now() - DOUBLE_TAP_WINDOW' || E'\n' ||
    '     AND v_last.is_active IS TRUE AND v_last.expires_at > now() THEN';
BEGIN
  v_oid := to_regprocedure(c_sig);
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'PATCH FAIL — NOTHING CHANGED: % does not exist. Check the signature with: SELECT oid::regprocedure FROM pg_proc WHERE proname = ''issue_visitor_pass'';', c_sig;
  END IF;

  SELECT prosecdef, array_to_string(proacl, ' '), pg_get_function_arguments(oid)
    INTO v_def_before, v_acl_before, v_args_before
    FROM pg_proc WHERE oid = v_oid;

  v_src := pg_get_functiondef(v_oid);

  -- Already patched? Say so rather than doing it twice.
  IF position('v_last.is_active IS TRUE' IN v_src) > 0 THEN
    RAISE EXCEPTION 'PATCH FAIL — NOTHING CHANGED: the liveness predicate is already present. This file has been applied before.';
  END IF;

  -- 🔴 EXACTLY ONCE. More than one match means the body is not the one
  -- this patch was written against and a blind replace would change
  -- something unintended; zero means the branch has been reworded and
  -- the patch must be rewritten by hand against the captured body.
  SELECT count(*) INTO v_hits
    FROM regexp_matches(v_src, regexp_replace(c_old, '([().*+?|{}\[\]\\^$])', '\\\1', 'g'), 'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PATCH FAIL — NOTHING CHANGED: the double-tap condition appears % time(s), expected exactly 1. Capture the body and patch by hand: SELECT pg_get_functiondef(to_regprocedure(%L));', v_hits, c_sig;
  END IF;

  v_new := replace(v_src, c_old, c_new);
  IF v_new = v_src THEN
    RAISE EXCEPTION 'PATCH FAIL — NOTHING CHANGED: the replace produced an identical body.';
  END IF;

  EXECUTE v_new;

  -- ── and nothing else moved ──────────────────────────────────────
  SELECT prosecdef, array_to_string(proacl, ' '), pg_get_function_arguments(oid)
    INTO v_def_after, v_acl_after, v_args_after
    FROM pg_proc WHERE oid = to_regprocedure(c_sig);

  IF v_def_after IS DISTINCT FROM v_def_before THEN
    RAISE EXCEPTION 'PATCH FAIL — ROLLING BACK: prosecdef changed from % to %. As INVOKER this function cannot write visitor_passes at all.', v_def_before, v_def_after;
  END IF;
  IF v_args_after IS DISTINCT FROM v_args_before THEN
    RAISE EXCEPTION 'PATCH FAIL — ROLLING BACK: the argument list changed from (%) to (%). Every caller would get "Could not find the function".', v_args_before, v_args_after;
  END IF;
  -- 🔴 service_role IS LOAD-BEARING: /api/visitor/create-pass calls this
  -- as service_role. Losing that grant breaks the public /visitor kiosk.
  IF v_acl_after IS DISTINCT FROM v_acl_before THEN
    RAISE EXCEPTION 'PATCH FAIL — ROLLING BACK: grants changed from [%] to [%]. authenticated AND service_role are both required; /api/visitor/create-pass calls this as service_role.', coalesce(v_acl_before,'(default)'), coalesce(v_acl_after,'(default)');
  END IF;
  IF coalesce(v_acl_after, '') NOT LIKE '%service_role=X%' THEN
    RAISE EXCEPTION 'PATCH FAIL — ROLLING BACK: service_role has no EXECUTE (acl [%]) — the /visitor kiosk route would stop working.', coalesce(v_acl_after,'(default)');
  END IF;

  RAISE NOTICE 'PATCH ok — the double-tap branch now requires the last row to be active and unexpired; signature, DEFINER and grants unchanged';
END $patch$;

COMMIT;
