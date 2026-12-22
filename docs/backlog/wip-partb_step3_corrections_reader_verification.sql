-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 3 VERIFICATION — get_violation_corrections()
--
-- Paired with wip-partb_step3_corrections_reader.sql. Read-only,
-- re-runnable, terminal PASS row.
--
-- 🔴 The role matrix cannot be exercised here: the function resolves the
-- caller with get_my_role(), and the SQL Editor has no JWT, so every call
-- refuses at the first branch. CR.3 proves it EXECUTES and refuses in
-- words; who may actually read a history is proven by
--     npm run uat -- --step B3
-- with real sessions on Test-LEGACY.
-- ══════════════════════════════════════════════════════════════════════

-- ── CR.1 — signature, DEFINER, single overload ──────────────────────
DO $cr1$
DECLARE c_sig CONSTANT TEXT := 'public.get_violation_corrections(bigint)';
        v_def BOOL; v_n INT;
BEGIN
  IF to_regprocedure(c_sig) IS NULL THEN
    RAISE EXCEPTION 'CR.1 SETUP FAILED — NOTHING VERIFIED: % not found. Apply step 3 first.', c_sig;
  END IF;
  SELECT prosecdef INTO v_def FROM pg_proc WHERE oid = to_regprocedure(c_sig);
  IF NOT v_def THEN
    RAISE EXCEPTION 'CR.1: the reader is INVOKER. violation_corrections has RLS with no policies, so as INVOKER it returns an empty history for every violation — a corrected violation would read as never corrected.';
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc
   WHERE proname = 'get_violation_corrections' AND pronamespace = 'public'::regnamespace;
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'CR.1: % overloads exist. PostgREST answers PGRST203 for calls they share.', v_n;
  END IF;
  RAISE NOTICE 'CR.1 ok — one overload, SECURITY DEFINER';
END $cr1$;

-- ── CR.2 — grants ───────────────────────────────────────────────────
DO $cr2$
DECLARE v_acl TEXT;
BEGIN
  SELECT coalesce(array_to_string(proacl,' '),'(default)') INTO v_acl
    FROM pg_proc WHERE oid = to_regprocedure('public.get_violation_corrections(bigint)');
  IF v_acl = '(default)' THEN
    RAISE EXCEPTION 'CR.2: DEFAULT acl, which in Supabase means EXECUTE to PUBLIC. This reader returns CA emails and internal reasons.';
  END IF;
  IF v_acl LIKE '%anon=X%' THEN
    RAISE EXCEPTION 'CR.2: 🔴 anon holds EXECUTE (acl [%]). It takes a bare violation id and would hand the anonymous web every tenant''s correction reasons and staff emails.', v_acl;
  END IF;
  IF v_acl NOT LIKE '%authenticated=X%' THEN
    RAISE EXCEPTION 'CR.2: authenticated has no EXECUTE (acl [%]) — the CA portal cannot read a history.', v_acl;
  END IF;
  RAISE NOTICE 'CR.2 ok — authenticated only (acl %)', v_acl;
END $cr2$;

-- ── CR.3 — EXECUTION: refuses in words, does not raise ──────────────
DO $cr3$
DECLARE v_res JSONB;
BEGIN
  BEGIN
    SELECT public.get_violation_corrections(-1) INTO v_res;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'CR.3: 🔴 the reader RAISED instead of returning a refusal — sqlstate %, message: %. Callers read the refusal out of the returned JSON; a raise arrives as a transport error and the CA sees a generic failure. This is the shape that hid 42883 in the observed-at history reader until it was called for real.', SQLSTATE, SQLERRM;
  END;
  IF v_res IS NULL THEN
    RAISE EXCEPTION 'CR.3: the reader returned NULL rather than a JSON object.';
  END IF;
  IF v_res ->> 'error' IS DISTINCT FROM 'unauthenticated' THEN
    RAISE EXCEPTION 'CR.3: expected {"error":"unauthenticated"} for a caller with no JWT, got %.', v_res::TEXT;
  END IF;
  RAISE NOTICE 'CR.3 ok — executed and refused an anonymous caller in words';
END $cr3$;

-- ── CR.4 — the columns it reads exist ───────────────────────────────
DO $cr4$
DECLARE v_missing TEXT;
BEGIN
  SELECT string_agg(col, ', ') INTO v_missing
    FROM (VALUES ('id'),('field'),('old_value'),('new_value'),
                 ('other_description'),('reason'),('corrected_by'),
                 ('corrected_at'),('violation_id')) AS t(col)
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns
      WHERE table_schema='public' AND table_name='violation_corrections'
        AND column_name = t.col);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'CR.4: 🔴 the body reads columns that do not exist on violation_corrections: %. plpgsql prepares inner SQL lazily, so CREATE accepted it and the anonymous refusal in CR.3 never reached it.', v_missing;
  END IF;
  RAISE NOTICE 'CR.4 ok — all 9 columns the body reads exist';
END $cr4$;

SELECT
  'PASS'::TEXT AS status,
  'Part B step 3 — get_violation_corrections'::TEXT AS subject,
  ARRAY['CR1_signature_definer_single_overload',
        'CR2_grants_authenticated_only_anon_absent',
        'CR3_EXECUTED_refuses_anonymous_in_words',
        'CR4_every_read_column_exists'] AS gates_verified,
  '🔴 The role matrix (CA yes, manager/driver/resident no, other-company CA no) is NOT verified here — no JWT in the SQL Editor. Run npm run uat -- --step B3.'::TEXT AS not_verified_here,
  now() AS verified_at;
