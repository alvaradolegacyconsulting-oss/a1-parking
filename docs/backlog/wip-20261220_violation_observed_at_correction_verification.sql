-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_observed_at_correction_verification.sql
--
-- Paired with wip-20261220_violation_observed_at_correction.sql.
-- Read-only. Paste whole, Run once; the last statement returns one PASS
-- row, so silence means the file did not run rather than that it passed.
--
-- The BEHAVIOURAL half (a CA correcting, a driver being refused, the
-- range ends, the audit row's shape after a real call) is
-- `npm run verify:observedtime`, which signs in as real users. This file
-- proves shape and grants, which that gate cannot see.
-- ══════════════════════════════════════════════════════════════════════

-- ── C1 — the marker column, closed to direct writes ─────────────────
DO $c1$
DECLARE
  v_type TEXT;
  v_acl  TEXT;
BEGIN
  SELECT format_type(atttypid, atttypmod),
         COALESCE(array_to_string(attacl::TEXT[], ', '), '')
    INTO v_type, v_acl
    FROM pg_attribute
   WHERE attrelid = 'public.violations'::regclass
     AND attname  = 'observed_at_corrected_at'
     AND attnum > 0 AND NOT attisdropped;

  IF v_type IS NULL THEN
    RAISE EXCEPTION 'VQ.C1: violations.observed_at_corrected_at does not exist — the migration did not apply';
  END IF;
  IF v_type <> 'timestamp with time zone' THEN
    RAISE EXCEPTION 'VQ.C1: observed_at_corrected_at is %, expected timestamp with time zone', v_type;
  END IF;
  IF v_acl <> '' THEN
    RAISE EXCEPTION 'VQ.C1: observed_at_corrected_at carries a column grant (%). A tamper marker a tenant role can set is not a tamper marker.', v_acl;
  END IF;
END $c1$;


-- ── C2 — correct_violation_observed_at: signature, DEFINER, grants ──
DO $c2$
DECLARE
  v_oid    oid;
  v_secdef BOOLEAN;
  v_acl    TEXT;
  v_src    TEXT;
BEGIN
  v_oid := to_regprocedure('public.correct_violation_observed_at(bigint, timestamptz, text)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'VQ.C2: correct_violation_observed_at(bigint, timestamptz, text) does not exist with that exact signature';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''), prosrc
    INTO v_secdef, v_acl, v_src FROM pg_proc WHERE oid = v_oid;

  IF NOT v_secdef THEN
    RAISE EXCEPTION 'VQ.C2: the correction RPC is INVOKER. As INVOKER its UPDATE is refused by violations_observed_at_guard and by the absent column grant, so it cannot work at all.';
  END IF;
  IF v_acl ~ '(^|,)\s*=' OR v_acl ~ 'anon=' THEN
    RAISE EXCEPTION 'VQ.C2: executable by PUBLIC or anon (%). DEFINER functions inherit EXECUTE to PUBLIC by default in this project — the explicit REVOKEs did not take.', v_acl;
  END IF;
  IF v_acl !~ 'authenticated=' THEN
    RAISE EXCEPTION 'VQ.C2: authenticated has no EXECUTE (acl %) — no company admin can call it', v_acl;
  END IF;

  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');

  -- The role gate must name BOTH allowed roles and no others. A driver
  -- in this list would make "locked for drivers" mean nothing.
  IF v_src !~ 'NOT IN\s*\(\s*''company_admin''\s*,\s*''admin''\s*\)' THEN
    RAISE EXCEPTION 'VQ.C2: the role gate is not the exact set (company_admin, admin). Read the body before changing this gate — a driver or manager in that list defeats the lock this RPC exists to hold.';
  END IF;
  IF position('reason_required' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.C2: the reason is no longer required';
  END IF;
  IF position('observed_at_after_recorded' IN v_src) = 0
     OR position('observed_at_before_window' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.C2: a range end is gone (one of observed_at_after_recorded / observed_at_before_window)';
  END IF;
  IF position('no_change' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.C2: the no-op guard is gone. Without it the audit can carry a correction in which nothing moved, which reads as tampering that did not happen.';
  END IF;
END $c2$;


-- ── C3 — the audit shape is FLAT, and null survives as null ─────────
-- Source-text gate on the INSERT, because the behavioural half cannot
-- run here. Matches the Aug 20 EDIT_USER finding: a nested
-- {observed_at:{old,new}} is unqueryable without knowing the shape.
DO $c3$
DECLARE
  v_src TEXT;
BEGIN
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_src
    FROM pg_proc
   WHERE oid = to_regprocedure('public.correct_violation_observed_at(bigint, timestamptz, text)');

  IF position('VIOLATION_OBSERVED_AT_CORRECTED' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.C3: the audit action name is not VIOLATION_OBSERVED_AT_CORRECTED';
  END IF;
  IF v_src !~ 'old_values' OR v_src !~ 'new_values' THEN
    RAISE EXCEPTION 'VQ.C3: the audit INSERT no longer names both old_values and new_values';
  END IF;
  -- Flat: exactly one jsonb_build_object per side, keyed observed_at.
  IF v_src !~ 'jsonb_build_object\(\s*''observed_at''\s*,\s*to_jsonb\(\s*v_old\s*\)\s*\)' THEN
    RAISE EXCEPTION 'VQ.C3: old_values is not the flat jsonb_build_object(''observed_at'', to_jsonb(v_old)). A COALESCE here would turn "there was no observation" into a string, and a nested {old,new} would repeat the Aug 20 EDIT_USER mistake.';
  END IF;
  IF v_src !~ 'jsonb_build_object\(\s*''observed_at''\s*,\s*to_jsonb\(\s*p_observed_at\s*\)\s*\)' THEN
    RAISE EXCEPTION 'VQ.C3: new_values is not the flat jsonb_build_object(''observed_at'', to_jsonb(p_observed_at))';
  END IF;
  -- The reason goes in notes, verbatim.
  IF v_src !~ 'v_reason' THEN
    RAISE EXCEPTION 'VQ.C3: the reason is not written to the audit row at all';
  END IF;
END $c3$;


-- ── C4 — the history reader is scoped and unlimited ─────────────────
DO $c4$
DECLARE
  v_oid oid;
  v_acl TEXT;
  v_src TEXT;
  v_secdef BOOLEAN;
BEGIN
  v_oid := to_regprocedure('public.get_violation_observed_at_history(bigint)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'VQ.C4: get_violation_observed_at_history(bigint) does not exist';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''),
         regexp_replace(prosrc, '--[^\n]*', '', 'g')
    INTO v_secdef, v_acl, v_src FROM pg_proc WHERE oid = v_oid;

  IF NOT v_secdef THEN
    RAISE EXCEPTION 'VQ.C4: the history reader is INVOKER — audit_logs has no company-scoped SELECT policy, so it would return nothing to a CA';
  END IF;
  IF v_acl ~ 'anon=' THEN
    RAISE EXCEPTION 'VQ.C4: anon can execute the history reader (%)', v_acl;
  END IF;
  IF position('property_not_authorized_for_ca' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.C4: 🔴 the history reader has no company scope gate. It is DEFINER over audit_logs — without the gate any company admin can read any company''s correction history.';
  END IF;
  IF v_src ~ '\mLIMIT\M' THEN
    RAISE EXCEPTION 'VQ.C4: the history reader has a LIMIT. Silently truncating a tamper history is worse than a slow read.';
  END IF;
  -- It must read only the one action, on the one table.
  IF position('VIOLATION_OBSERVED_AT_CORRECTED' IN v_src) = 0
     OR position('''violations''' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.C4: the history reader is not filtered to VIOLATION_OBSERVED_AT_CORRECTED on table violations — it is returning more of audit_logs than it should';
  END IF;
END $c4$;


-- ── C5 — the audit row and the marker move together ──────────────
-- They are written in the same statement block, so one without the
-- other means something wrote it that was not the RPC.
--
-- 🔴 COUNTED OVER VIOLATIONS THAT STILL EXIST (narrowed 2026-12-21).
-- The first version compared ALL correction audit rows to all marked
-- violations. audit_logs has no cascade, so a DELETED violation leaves
-- its audit row behind pointing at an id that is gone — which is the
-- whole purpose of an audit log, and not a defect. On 2026-12-21 six
-- UAT canaries were created, corrected and deleted; this gate would
-- then have raised "6 correction audit rows but 0 marked violations" on
-- a database where nothing at all was wrong. An orphan is now COUNTED
-- AND REPORTED rather than treated as tampering.
DO $c5$
DECLARE
  v_live    INT;
  v_orphan  INT;
  v_marked  INT;
BEGIN
  SELECT count(*) INTO v_live
    FROM public.audit_logs a
   WHERE a.action = 'VIOLATION_OBSERVED_AT_CORRECTED'
     AND EXISTS (SELECT 1 FROM public.violations v WHERE v.id::TEXT = a.record_id);

  SELECT count(*) INTO v_orphan
    FROM public.audit_logs a
   WHERE a.action = 'VIOLATION_OBSERVED_AT_CORRECTED'
     AND NOT EXISTS (SELECT 1 FROM public.violations v WHERE v.id::TEXT = a.record_id);

  SELECT count(*) INTO v_marked FROM public.violations
   WHERE observed_at_corrected_at IS NOT NULL;

  IF v_live <> v_marked THEN
    RAISE EXCEPTION 'VQ.C5: % correction audit rows against violations that still exist, but % marked violations. These are written in the same statement block — a mismatch means one of them was written by something other than the RPC. (% further audit row(s) point at deleted violations and are excluded from this comparison.)', v_live, v_marked, v_orphan;
  END IF;

  IF v_orphan > 0 THEN
    RAISE NOTICE 'VQ.C5 — % correction audit row(s) refer to violations that no longer exist. Expected after a canary run; an audit row outliving its row is the point. Not an error.', v_orphan;
  END IF;
  RAISE NOTICE 'VQ.C5 ok — % corrections on live violations, % marked rows, in step', v_live, v_marked;
END $c5$;


-- ── PASS ─────────────────────────────────────────────────────────────
SELECT
  'PASS'::TEXT                        AS status,
  'observed_at correction'::TEXT      AS subject,
  ARRAY['C1_marker_column_no_grant',
        'C2_rpc_definer_role_set_range',
        'C3_audit_flat_old_new_notes',
        'C4_history_scoped_and_unlimited',
        'C5_audit_and_marker_in_step']  AS gates_verified,
  'behaviour is the OTHER half: npm run verify:observedtime'::TEXT AS see_also,
  now()                               AS verified_at;
