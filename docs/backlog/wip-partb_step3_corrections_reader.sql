-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 3 — get_violation_corrections()
--
-- ONE-TIME. Creates a NEW function; no live body is patched, so no
-- body-md5 pre-flight. Requires step 1.
--
-- ── THE DISCLOSURE BOUNDARY, DECIDED HERE ───────────────────────────
-- company_admin (own company) and admin ONLY, which is exactly what the
-- two existing history readers do:
--   get_violation_observed_at_history  -> company_admin, admin
--   get_violation_tow_reference_history -> company_admin, admin
--     (UAT 8.19 asserts a manager is refused)
-- A third history reader with a wider audience would make "who can see
-- the history" depend on which history, which is the kind of split
-- nobody remembers correctly six months later.
--
-- 🔴 SO WHAT DO THE OTHER SURFACES SHOW? The ruling requires a Corrected
-- marker and the original value on the manager list, the PM ticket
-- summary, the driver's own list and the public ticket. Those get the
-- marker (violations.corrected_at, a plain column read) and the ORIGINAL
-- VALUE projected by step 4 into the readers they already use --
-- WITHOUT corrected_by and WITHOUT the CA's internal reason. One rule:
-- the FACT of a correction and the value it replaced travel with the
-- violation; WHO corrected it and WHY stay with the company admin.
--
-- That is deliberately narrower than a literal reading of "tapping shows
-- the full history" on the motorist-facing ticket. A motorist page
-- listing a CA's email beside "driver tapped the wrong reason" discloses
-- staff identity and internal process to anyone holding a ticket link.
-- Flagged for Jose rather than decided quietly.
-- ══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.get_violation_corrections(
  p_violation_id BIGINT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_role TEXT;
  v_prop TEXT;
  v_rows JSONB;
BEGIN
  v_role := public.get_my_role();
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;
  IF v_role NOT IN ('company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  SELECT property INTO v_prop FROM public.violations WHERE id = p_violation_id;
  IF v_prop IS NULL THEN
    -- 🔴 "No such violation" and "a violation with a NULL property" are
    -- different facts, and this conflates them deliberately: both are a
    -- dead end for a reader, and distinguishing them here would confirm
    -- the existence of a row the caller may not be entitled to see.
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  IF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_prop))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(r ORDER BY r.corrected_at DESC, r.id DESC), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT c.id,
             c.field,
             c.old_value,
             c.new_value,
             c.other_description,
             c.reason,
             c.corrected_by,
             c.corrected_at
        FROM public.violation_corrections c
       WHERE c.violation_id = p_violation_id
    ) r;

  -- 🔴 AN EMPTY HISTORY IS A REAL ANSWER, AND IT IS NOT AN ERROR.
  -- 'corrections' is always present, so a caller can tell "this
  -- violation was never corrected" from "the read failed" -- absence must
  -- not be the failure output.
  RETURN jsonb_build_object(
    'ok',          true,
    'corrections', v_rows,
    'count',       jsonb_array_length(v_rows)
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_violation_corrections(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_violation_corrections(BIGINT) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_violation_corrections(BIGINT) TO authenticated;

COMMENT ON FUNCTION public.get_violation_corrections(BIGINT) IS
  'Returns the full Part B correction history for ONE violation: field, old value, new value, the ''other'' description where one applies, the CA''s reason, who corrected it and when, newest first. company_admin (own company) and admin only — the same audience as get_violation_observed_at_history and get_violation_tow_reference_history, so "who can see a history" does not depend on which history. Managers, drivers and the public ticket get the Corrected marker (violations.corrected_at) and the ORIGINAL VALUE from their own readers instead, without corrected_by and without the internal reason: the fact of a correction travels with the violation, the actor and the reason stay with the company admin. Always returns a ''corrections'' array, empty when there are none, so a caller can distinguish "never corrected" from "the read failed".';
