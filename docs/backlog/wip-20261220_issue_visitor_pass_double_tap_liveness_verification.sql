-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_issue_visitor_pass_double_tap_liveness_verification.sql
-- Paired with the patch of the same date. Read-only. No transaction wrap.
-- Terminal SELECT returns one PASS row, so silence is not a pass.
-- ══════════════════════════════════════════════════════════════════════

-- ── D1 — the predicate is in the live body ──────────────────────────
DO $d1$
DECLARE
  c_sig CONSTANT TEXT := 'public.issue_visitor_pass(text,text,text,text,text,integer)';
  v_src TEXT;
BEGIN
  SELECT pg_get_functiondef(oid) INTO v_src FROM pg_proc WHERE oid = to_regprocedure(c_sig);
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'VQ.D1 SETUP FAILED — NOTHING VERIFIED: % not found', c_sig;
  END IF;

  IF position('v_last.is_active IS TRUE' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.D1: 🔴 the double-tap branch does not require is_active. A pass revoked seconds ago is returned as ok:true with its original expiry.';
  END IF;
  IF v_src !~ 'v_last\.expires_at > now\(\)' THEN
    RAISE EXCEPTION 'VQ.D1: 🔴 the double-tap branch does not require expires_at > now(). Liveness is TWO facts and a branch naming one of them handles one failure mode and propagates the other.';
  END IF;
  -- Both must be on the double-tap condition itself, not somewhere else
  -- in the body: the limit branch already reads both, so a bare presence
  -- check would pass on that one.
  IF v_src !~ 'created_at > now\(\) - DOUBLE_TAP_WINDOW\s*\n?\s*AND v_last\.is_active IS TRUE AND v_last\.expires_at > now\(\)' THEN
    RAISE EXCEPTION 'VQ.D1: 🔴 the liveness predicate is in the body but NOT on the double-tap condition. The limit branch already reads both columns, so presence alone proves nothing.';
  END IF;
  RAISE NOTICE 'VQ.D1 ok — the double-tap condition requires active AND unexpired';
END $d1$;


-- ── D2 — nothing else moved ─────────────────────────────────────────
DO $d2$
DECLARE
  c_sig CONSTANT TEXT := 'public.issue_visitor_pass(text,text,text,text,text,integer)';
  v_def BOOL; v_acl TEXT; v_args TEXT;
BEGIN
  SELECT prosecdef, array_to_string(proacl,' '), pg_get_function_arguments(oid)
    INTO v_def, v_acl, v_args FROM pg_proc WHERE oid = to_regprocedure(c_sig);
  IF NOT v_def THEN
    RAISE EXCEPTION 'VQ.D2: the function is INVOKER. As INVOKER it cannot write visitor_passes at all.';
  END IF;
  IF v_args <> 'p_plate text, p_visitor_name text, p_visiting_unit text, p_property text, p_vehicle_desc text, p_duration_hours integer' THEN
    RAISE EXCEPTION 'VQ.D2: the argument list is now (%). Every caller would get "Could not find the function".', v_args;
  END IF;
  IF coalesce(v_acl,'') NOT LIKE '%authenticated=X%' THEN
    RAISE EXCEPTION 'VQ.D2: authenticated has no EXECUTE (acl [%]) — the resident portal cannot issue a pass', coalesce(v_acl,'(default)');
  END IF;
  -- 🔴 /api/visitor/create-pass calls this as service_role.
  IF coalesce(v_acl,'') NOT LIKE '%service_role=X%' THEN
    RAISE EXCEPTION 'VQ.D2: service_role has no EXECUTE (acl [%]) — the public /visitor kiosk route is broken', coalesce(v_acl,'(default)');
  END IF;
  IF v_acl LIKE '%anon=X%' THEN
    RAISE EXCEPTION 'VQ.D2: anon can execute issue_visitor_pass. anon was DELIBERATELY revoked.';
  END IF;
  RAISE NOTICE 'VQ.D2 ok — DEFINER, same arguments, authenticated + service_role, anon revoked';
END $d2$;


-- ── D3 — the prohibition trigger is still on the table ──────────────
-- The whole point of the fix is that a refused double tap falls through
-- to the INSERT, where this trigger lives. Without the trigger the fix
-- changes nothing.
DO $d3$
DECLARE v_n INT;
BEGIN
  SELECT count(*) INTO v_n FROM pg_trigger
   WHERE tgrelid = 'public.visitor_passes'::regclass
     AND NOT tgisinternal
     AND tgname = 'visitor_passes_plate_prohibition_trigger';
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'VQ.D3: visitor_passes_plate_prohibition_trigger is not on visitor_passes (found %). The fix routes refused double taps into an INSERT this trigger is supposed to refuse.', v_n;
  END IF;
  -- And the limit trigger, which is the other thing a double tap used to
  -- skip.
  SELECT count(*) INTO v_n FROM pg_trigger
   WHERE tgrelid = 'public.visitor_passes'::regclass
     AND NOT tgisinternal
     AND pg_get_triggerdef(oid) LIKE '%enforce_visitor_pass_limit%';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'VQ.D3: no enforce_visitor_pass_limit trigger on visitor_passes — a revoked-row fallthrough would now bypass the rolling-30 limit instead.';
  END IF;
  RAISE NOTICE 'VQ.D3 ok — both the prohibition and the limit trigger are on the table';
END $d3$;


SELECT
  'PASS'::TEXT AS status,
  'issue_visitor_pass double-tap liveness'::TEXT AS subject,
  ARRAY['D1_predicate_on_the_double_tap_condition',
        'D2_signature_definer_grants_unchanged',
        'D3_prohibition_and_limit_triggers_present'] AS gates_verified,
  now() AS verified_at;
