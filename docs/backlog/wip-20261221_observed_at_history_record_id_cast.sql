-- ══════════════════════════════════════════════════════════════════════
-- wip-20261221_observed_at_history_record_id_cast.sql
--
-- 🔴 NOT APPLIED. A HOTFIX for a DEFECT THAT IS LIVE RIGHT NOW.
-- wip-20261220_violation_observed_at_correction.sql (step 3) was applied
-- on 2026-12-21. Its history reader does not work and never did.
--
-- Paired: wip-20261221_observed_at_history_record_id_cast_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block below into SQL Editor as ONE
-- block, then click Run ONCE. Do NOT click Run on individual
-- statements — that breaks BEGIN/COMMIT atomicity and can produce a
-- partial-apply state.
-- ════════════════════════════════════════════════════════════════════
--
-- WHAT IS WRONG
-- ─────────────
-- public.audit_logs.record_id is TEXT. Measured, not assumed: the row
-- the correction RPC wrote for violation 626 carries record_id = "626"
-- as a string. The reader compared it to a BIGINT parameter:
--
--     AND a.record_id  = p_violation_id
--
-- Postgres has no `text = bigint` operator and will not coerce one, so
-- EVERY call by a company admin raises:
--
--     42883  operator does not exist: text = bigint
--
-- The INSERT side is fine and needs no change — bigint → text is a
-- legal ASSIGNMENT cast, so the audit rows themselves are correct and
-- complete. It is only the read that is broken. Nothing is lost and
-- nothing needs backfilling.
--
-- HOW IT GOT PAST THE GATE
-- ────────────────────────
-- 🔴 wip-20261220_violation_observed_at_correction_verification.sql
-- PASSED on 2026-12-21, C1 through C5. Every one of its assertions
-- about this function reads prosrc: that the role gate is present, that
-- property_not_authorized_for_ca is present, that there is no LIMIT.
-- All of those were true. None of them CALLS it. A function whose body
-- contains the right words and raises on the first row it touches
-- passes a structural gate every time — the same shape as the phantom
-- `violations.company` column found by the UAT canary the day before.
-- The verification file for THIS fix therefore leads with an execution
-- gate, and the structural checks come second.
--
-- WHY CREATE OR REPLACE AND NOT A NEW MIGRATION OF STEP 3
-- ───────────────────────────────────────────────────────
-- Step 3 is applied. Re-running it is a one-time file run twice, which
-- is how a dropped signature or a silently reverted body happens. This
-- file replaces ONE function and re-issues its grants and comment
-- verbatim. The signature is unchanged — same name, same single BIGINT
-- argument, no parameter defaults to lose to CREATE OR REPLACE.
-- ════════════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION public.get_violation_observed_at_history(
  p_violation_id BIGINT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_role TEXT;
  v_row  public.violations%ROWTYPE;
  v_out  JSONB;
BEGIN
  v_role := public.get_my_role();
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;
  IF v_role NOT IN ('company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = p_violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;

  -- Newest first. No LIMIT: this is one violation's corrections, which
  -- is a handful of rows by construction, and a silent truncation on a
  -- tamper history would be worse than a slow query.
  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'at',       a.created_at,
             'by',       a.user_email,
             'old',      a.old_values -> 'observed_at',
             'new',      a.new_values -> 'observed_at',
             'reason',   a.notes
           ) ORDER BY a.created_at DESC
         ), '[]'::jsonb)
    INTO v_out
    FROM public.audit_logs a
   WHERE a.table_name = 'violations'
     AND a.record_id  = p_violation_id::TEXT  -- 🔴 audit_logs.record_id is TEXT
     AND a.action     = 'VIOLATION_OBSERVED_AT_CORRECTED';

  RETURN jsonb_build_object('ok', true, 'history', v_out);
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_violation_observed_at_history(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_violation_observed_at_history(BIGINT) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_violation_observed_at_history(BIGINT) TO authenticated;

COMMENT ON FUNCTION public.get_violation_observed_at_history(BIGINT) IS
  'Returns the VIOLATION_OBSERVED_AT_CORRECTED audit rows for ONE violation, to a company admin in whose company the violation sits, or to a super-admin. Exists because audit_logs has no company-scoped SELECT policy and adding one would expose every audit row for every table to a CA. Unlimited by design: a violation has a handful of corrections, and silently truncating a tamper history is worse than a slow read.';

COMMIT;
