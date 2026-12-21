-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_observed_at_correction.sql
--
-- 🟡 NOT APPLIED. Commit 3 of the 2026-12-20 observed-time GO. Depends
-- on wip-20261220_violations_observed_at.sql having been applied FIRST
-- (it needs the column and it must not fight the guard).
--
-- Paired: wip-20261220_violation_observed_at_correction_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block below into SQL Editor as ONE
-- block, then click Run ONCE. Do NOT click Run on individual
-- statements — that breaks BEGIN/COMMIT atomicity and can produce a
-- partial-apply state.
-- ════════════════════════════════════════════════════════════════════
--
-- WHAT THIS IS
-- ────────────
-- "Locked for drivers. The company admin can correct it, with a
-- required reason, logged (who, when, old → new, why)."
--
-- Range: >= recorded - 7 days, <= recorded. A correction can only move
-- the observation EARLIER than the record, never later: a violation
-- cannot have been seen after it was written down.
--
-- ── observed_at_corrected_at, AND WHY A COLUMN RATHER THAN A JOIN ───
-- The GO asks views to show a small "Corrected" marker. The audit row
-- is the record of what changed, but it is the wrong thing to READ for
-- a marker: a list card would need a second query across audit_logs per
-- render, and audit_logs is one of the tables where a PostgREST read
-- silently stops at 1,000 rows — so the marker would quietly stop
-- appearing on the oldest corrections first, which is the opposite of
-- how a tamper marker should fail.
--
-- One nullable timestamp on the row makes the marker a field read. It
-- is written only by this RPC and, like observed_at, carries no column
-- grant, so nothing else can set it.
--
-- ── WHERE EACH PIECE OF THE AUDIT GOES ──────────────────────────────
-- Flat, per the Aug 20 EDIT_USER finding — a nested
-- {observed_at: {old, new}} is unqueryable without knowing the shape:
--
--   user_email  → who
--   created_at  → when
--   old_values  → {"observed_at": <previous value, or null>}
--   new_values  → {"observed_at": <new value>}
--   notes       → why (the required reason, verbatim)
--
-- 🔴 old_values."observed_at" is JSON null when the violation had no
-- observation before the correction. That is a real state — every
-- violation written before 2026-12-20 is in it — and null must survive
-- into the audit as null rather than being omitted, because an absent
-- key reads as "unknown" and a null reads as "there wasn't one".
-- jsonb_build_object preserves it; a COALESCE to '' would not.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

-- ══════════════════════════════════════════════════════════════════════
-- PART 1 — The marker column
-- ══════════════════════════════════════════════════════════════════════
ALTER TABLE public.violations
  ADD COLUMN IF NOT EXISTS observed_at_corrected_at TIMESTAMPTZ;

COMMENT ON COLUMN public.violations.observed_at_corrected_at IS
  'Set by correct_violation_observed_at when a company admin changes observed_at on a submitted violation; NULL means the observed time is as the driver left it. Exists so the "Corrected" marker is a field read rather than a per-row join against audit_logs — audit_logs is subject to the 1,000-row PostgREST cap, so a join-based marker would stop appearing on the OLDEST corrections first, which is backwards for a tamper marker. Carries no column grant: only the RPC writes it. The audit row remains the record of WHAT changed; this column only says THAT it changed.';


-- ══════════════════════════════════════════════════════════════════════
-- PART 2 — correct_violation_observed_at
-- ══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.correct_violation_observed_at(
  p_violation_id BIGINT,
  p_observed_at  TIMESTAMPTZ,
  p_reason       TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_lookback  CONSTANT INTERVAL := INTERVAL '7 days';
  c_reason_min CONSTANT INT := 5;
  v_role      TEXT;
  v_email     TEXT;
  v_row       public.violations%ROWTYPE;
  v_reason    TEXT;
  v_old       TIMESTAMPTZ;
BEGIN
  v_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;

  v_role := public.get_my_role();
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;

  -- CA and super-admin only. A driver who could correct this after
  -- submitting would make "locked for drivers" mean nothing, and a
  -- manager does not own the record.
  IF v_role NOT IN ('company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  IF p_observed_at IS NULL THEN
    RETURN jsonb_build_object('error', 'observed_at_required');
  END IF;

  v_reason := trim(COALESCE(p_reason, ''));
  IF length(v_reason) < c_reason_min THEN
    RETURN jsonb_build_object('error', 'reason_required');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = p_violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_row.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'voided');
  END IF;

  -- Own company. admin falls through (super-admin, not a tenant).
  IF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;

  -- Range: within 7 days BEFORE the recorded time, and not after it.
  -- "Not after the recorded time" is the stricter of the two ends and
  -- the one that matters: a violation cannot have been observed after
  -- it was written down.
  IF p_observed_at > v_row.created_at THEN
    RETURN jsonb_build_object('error', 'observed_at_after_recorded');
  END IF;
  IF p_observed_at < v_row.created_at - c_lookback THEN
    RETURN jsonb_build_object('error', 'observed_at_before_window');
  END IF;

  v_old := v_row.observed_at;

  IF v_old IS NOT DISTINCT FROM p_observed_at THEN
    -- Nothing to change. Refused rather than written, so the audit
    -- never carries a "correction" in which nothing moved.
    RETURN jsonb_build_object('error', 'no_change');
  END IF;

  UPDATE public.violations
     SET observed_at              = p_observed_at,
         observed_at_corrected_at = now()
   WHERE id = p_violation_id;

  -- ── Audit: flat old/new, reason in notes ──────────────────────────
  -- 🔴 to_jsonb(v_old) on a NULL timestamptz yields JSON null, which is
  -- what we want: "there wasn't one" is a different fact from "we don't
  -- know". Do not COALESCE this to a string.
  INSERT INTO public.audit_logs (
    user_email, action, table_name, record_id, old_values, new_values, notes, created_at
  ) VALUES (
    v_email,
    'VIOLATION_OBSERVED_AT_CORRECTED',
    'violations',
    p_violation_id,
    jsonb_build_object('observed_at', to_jsonb(v_old)),
    jsonb_build_object('observed_at', to_jsonb(p_observed_at)),
    v_reason,
    now()
  );

  RETURN jsonb_build_object(
    'ok',           true,
    'observed_at',  p_observed_at,
    'previous',     to_jsonb(v_old),
    'corrected_at', now()
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.correct_violation_observed_at(BIGINT, TIMESTAMPTZ, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.correct_violation_observed_at(BIGINT, TIMESTAMPTZ, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.correct_violation_observed_at(BIGINT, TIMESTAMPTZ, TEXT) TO authenticated;

COMMENT ON FUNCTION public.correct_violation_observed_at(BIGINT, TIMESTAMPTZ, TEXT) IS
  'Corrects violations.observed_at on a submitted violation. company_admin (own company) and admin only — a driver who could call this would make "locked for drivers after submitting" mean nothing, and a manager does not own the record. Requires a reason of at least 5 characters and refuses a no-op, so no audit row ever describes a correction in which nothing moved. Range: >= created_at - 7 days and <= created_at; the upper bound is the one that matters, because a violation cannot have been observed after it was written down. Writes one audit row with the previous value in old_values, the new value in new_values (both flat, per the Aug 20 EDIT_USER finding) and the reason verbatim in notes — a previous value of NULL is recorded as JSON null, which is a real state for every violation written before 2026-12-20. Also stamps observed_at_corrected_at so the "Corrected" marker is a field read rather than a join against a table with a 1,000-row read cap.';


-- ══════════════════════════════════════════════════════════════════════
-- PART 3 — Reading the history back
-- ══════════════════════════════════════════════════════════════════════
-- "The CA can see the history." audit_logs has no SELECT policy for a
-- company admin scoped to their own violations, and giving it one would
-- open every audit row for every table to them. A narrow DEFINER reader
-- is the smaller change: it returns the correction history for ONE
-- violation the caller can already see, and nothing else.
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
     AND a.record_id  = p_violation_id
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
