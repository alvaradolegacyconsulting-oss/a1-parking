-- ══════════════════════════════════════════════════════════════════════
-- wip-20261221_step9_preflight_issue_visitor_pass_body.sql
--
-- 🔴 READ-ONLY. Changes NOTHING. Run this BEFORE step 9
-- (wip-20261220_issue_visitor_pass_double_tap_liveness.sql).
--
-- Step 9 already refuses to apply against a body it does not recognise:
-- it resolves the exact signature, refuses if the liveness predicate is
-- already there, requires the target condition to appear EXACTLY ONCE,
-- refuses if the replace is a no-op, and re-checks prosecdef, the
-- argument list and the grants after the EXECUTE, rolling back if any
-- moved. Those guards are correct and they stay.
--
-- What they cannot do is tell you BEFOREHAND. In the SQL Editor a
-- failed guard aborts the whole paste, so "does the live body match?"
-- gets answered by a failure. This file answers it first, as a verdict
-- row, and touches nothing either way.
--
-- 🔴 Step 9's own migration file is NOT modified by this. It is frozen
-- per Jose 2026-12-21; anything that needed changing would be a new
-- file.
--
-- Returns ONE row. Read `verdict`:
--   READY             — step 9 will apply cleanly. Go.
--   ALREADY_APPLIED   — the predicate is already in the live body.
--                       Do NOT run step 9 again; run its verification.
--   BLOCKED_*         — step 9 would refuse. The row says why, and
--                       body_md5 is what to compare against your backup.
-- ══════════════════════════════════════════════════════════════════════

WITH target AS (
  SELECT to_regprocedure('public.issue_visitor_pass(text,text,text,text,text,integer)') AS oid
), body AS (
  SELECT
    t.oid,
    p.prosecdef,
    pg_get_function_arguments(p.oid)                AS args,
    COALESCE(array_to_string(p.proacl::TEXT[], ', '), '(default — PUBLIC can execute)') AS acl,
    pg_get_functiondef(p.oid)                       AS src
  FROM target t
  LEFT JOIN pg_proc p ON p.oid = t.oid
), facts AS (
  SELECT
    b.*,
    -- The exact string step 9 patches. Counted, not merely looked for:
    -- two matches mean the body is not the one the patch was written
    -- against, and a blind replace would change something unintended.
    (SELECT count(*) FROM regexp_matches(
       COALESCE(b.src, ''),
       regexp_replace(
         'IF v_last.id IS NOT NULL AND v_last.created_at > now() - DOUBLE_TAP_WINDOW THEN',
         '([().*+?|{}\[\]\\^$])', '\\\1', 'g'),
       'g'))                                        AS target_hits,
    (position('v_last.is_active IS TRUE' IN COALESCE(b.src, '')) > 0) AS already_patched,
    (position('DOUBLE_TAP_WINDOW' IN COALESCE(b.src, '')) > 0)        AS has_window_constant,
    (position('service_role=X' IN COALESCE(b.acl, ''))  > 0
       OR b.acl = '(default — PUBLIC can execute)')  AS service_role_can_execute
  FROM body b
)
SELECT
  CASE
    WHEN oid IS NULL              THEN 'BLOCKED_NO_SUCH_FUNCTION'
    WHEN already_patched          THEN 'ALREADY_APPLIED'
    WHEN NOT has_window_constant  THEN 'BLOCKED_WINDOW_CONSTANT_GONE'
    WHEN target_hits <> 1         THEN 'BLOCKED_TARGET_HITS_' || target_hits
    WHEN NOT prosecdef            THEN 'BLOCKED_NOT_SECURITY_DEFINER'
    WHEN NOT service_role_can_execute THEN 'BLOCKED_SERVICE_ROLE_CANNOT_EXECUTE'
    ELSE 'READY'
  END                                               AS verdict,
  CASE
    WHEN oid IS NULL THEN 'No function with that exact signature. Find it: SELECT oid::regprocedure FROM pg_proc WHERE proname = ''issue_visitor_pass'';'
    WHEN already_patched THEN 'The liveness predicate is already in the live body. Step 9 will refuse. Run its verification instead.'
    WHEN NOT has_window_constant THEN 'DOUBLE_TAP_WINDOW is not in the body at all. The double-tap branch has been reworked; step 9 must be rewritten by hand against the captured body.'
    WHEN target_hits = 0 THEN 'The condition step 9 patches is not present. The branch has been reworded. Compare body_md5 with your backup, then rewrite the patch against the live body.'
    WHEN target_hits > 1 THEN 'The condition appears more than once. A blind replace would change something unintended. Patch by hand.'
    WHEN NOT prosecdef THEN 'The function is INVOKER. As INVOKER it cannot write visitor_passes at all — fix that before patching anything.'
    WHEN NOT service_role_can_execute THEN 'service_role has no EXECUTE. /api/visitor/create-pass calls this as service_role, so the kiosk is already broken — fix that first.'
    ELSE 'Step 9 will apply: exactly one match, predicate absent, DEFINER intact, service_role can execute.'
  END                                               AS what_to_do,
  target_hits,
  already_patched,
  prosecdef                                         AS is_security_definer,
  args                                              AS argument_list,
  acl                                               AS grants,
  md5(COALESCE(src, ''))                            AS body_md5,
  length(COALESCE(src, ''))                         AS body_chars,
  -- 🔴 Compare body_md5 against your backup. If they differ, the live
  -- body changed since the backup was taken and NOTHING here should be
  -- applied until you know why. In a shell:
  --     md5 -q your-backup.sql     (macOS)
  -- Note it will only match if the backup is literally
  -- pg_get_functiondef output with no added newline.
  now()                                             AS checked_at
FROM facts;
