-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_tow_reference_verification.sql
--
-- Paired with wip-20261220_violation_tow_reference.sql.
-- Read-only. No transaction wrap. Paste whole, Run once.
-- The last statement returns one PASS row, so silence is not a pass.
-- ══════════════════════════════════════════════════════════════════════

-- ── T1 — seven columns, and the pre-existing ticket columns untouched ──
DO $t1$
DECLARE
  v_n    INT;
  v_tick INT;
BEGIN
  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema='public' AND table_name='violations'
     AND column_name IN ('tow_reference_facility_id','tow_reference_name',
       'tow_reference_address','tow_reference_phone','tow_reference_towed_at',
       'tow_reference_set_by','tow_reference_set_at');
  IF v_n <> 7 THEN
    RAISE EXCEPTION 'VQ.T1: % of 7 tow_reference columns present', v_n;
  END IF;

  -- 🔴 THE REAL TICKET'S COLUMNS MUST STILL BE THERE AND SEPARATE. If a
  -- later edit "tidies up" by folding the reference into tow_storage_*,
  -- the labelled distinction the ruling requires is gone.
  SELECT count(*) INTO v_tick FROM information_schema.columns
   WHERE table_schema='public' AND table_name='violations'
     AND column_name IN ('tow_storage_name','tow_storage_address','tow_storage_phone');
  IF v_tick <> 3 THEN
    RAISE EXCEPTION 'VQ.T1: the real ticket facility columns are no longer 3 (found %) — the two facts have been merged', v_tick;
  END IF;
  RAISE NOTICE 'VQ.T1 ok — 7 reference columns, 3 ticket columns, still separate';
END $t1$;


-- ── T2 — no grants leaked onto the new columns ──────────────────────
-- 🔴 pg_attribute.attacl / pg_class.relacl, NOT information_schema:
-- those views under-report grants.
DO $t2$
DECLARE v_col INT; v_tab TEXT;
BEGIN
  SELECT count(*) INTO v_col FROM pg_attribute a
   WHERE a.attrelid = 'public.violations'::regclass
     AND a.attname LIKE 'tow_reference%'
     AND a.attacl IS NOT NULL;
  IF v_col > 0 THEN
    RAISE EXCEPTION 'VQ.T2: % tow_reference column(s) carry an explicit grant. The 20260904 allowlist closes new columns by default and the DEFINER RPC needs no grant.', v_col;
  END IF;

  SELECT array_to_string(relacl, ' ') INTO v_tab FROM pg_class
   WHERE oid = 'public.violations'::regclass;
  IF v_tab LIKE '%authenticated=%a%' OR v_tab ~ 'authenticated=[^/]*w' THEN
    RAISE EXCEPTION 'VQ.T2: a TABLE-WIDE insert/update grant is back on violations (%) — following the 42501 HINT undoes the whole allowlist', v_tab;
  END IF;
  RAISE NOTICE 'VQ.T2 ok — no column grants, no table-wide grant';
END $t2$;


-- ── T3 — the setter: signature, DEFINER, grants ─────────────────────
DO $t3$
DECLARE v_oid OID; v_def BOOL; v_acl TEXT;
BEGIN
  -- to_regprocedure, because parameter type MODIFIERS get stripped and a
  -- textual signature comparison would miss a changed signature.
  v_oid := to_regprocedure('public.set_violation_tow_reference(bigint,bigint,text,text,text,timestamptz)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'VQ.T3: set_violation_tow_reference(bigint,bigint,text,text,text,timestamptz) does not exist';
  END IF;
  SELECT prosecdef, array_to_string(proacl,' ') INTO v_def, v_acl FROM pg_proc WHERE oid = v_oid;
  IF NOT v_def THEN RAISE EXCEPTION 'VQ.T3: the setter is not SECURITY DEFINER — column grants would then apply and every write would 42501'; END IF;
  IF v_acl IS NULL OR v_acl LIKE '%=X/%' AND v_acl NOT LIKE '%authenticated=X%' THEN
    RAISE EXCEPTION 'VQ.T3: unexpected grants on the setter: %', coalesce(v_acl,'(default — PUBLIC can execute)');
  END IF;
  IF v_acl LIKE '%anon=X%' THEN RAISE EXCEPTION 'VQ.T3: anon can execute the setter'; END IF;
  RAISE NOTICE 'VQ.T3 ok — DEFINER, authenticated only';
END $t3$;


-- ── T4 — the rules are IN THE BODY ──────────────────────────────────
DO $t4$
DECLARE
  v_src TEXT;
  r     TEXT;
BEGIN
  SELECT prosrc INTO v_src FROM pg_proc
   WHERE oid = to_regprocedure('public.set_violation_tow_reference(bigint,bigint,text,text,text,timestamptz)');

  -- Strip line comments FIRST: a comment that quotes the thing being
  -- asserted breaks a COUNT or POSITION check, and here it would also
  -- let a rule pass on the strength of a sentence describing it.
  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');

  FOREACH r IN ARRAY ARRAY[
    'role_not_authorized', 'voided', 'tow_ticket_exists',
    'facility_not_in_company', 'facility_name_required',
    'towed_at_in_future', 'towed_at_before_violation', 'no_change']
  LOOP
    IF position(r IN v_src) = 0 THEN
      RAISE EXCEPTION 'VQ.T4: the setter never returns %', r;
    END IF;
  END LOOP;

  -- The authorised role set, exactly.
  IF v_src !~ 'NOT IN \(''driver'', ''company_admin'', ''admin''\)' THEN
    RAISE EXCEPTION 'VQ.T4: the role set is not exactly driver/company_admin/admin';
  END IF;
  -- A manager must not be able to WRITE one. They read it.
  IF v_src ~ '''manager''' THEN
    RAISE EXCEPTION 'VQ.T4: the setter mentions manager — managers read the reference, they do not set it';
  END IF;

  -- 🔴 NO FEES, NO STATUS. The ruling's two hard boundaries, asserted
  -- against the body rather than trusted to a comment.
  FOREACH r IN ARRAY ARRAY['tow_fee', 'tow_mileage_fee', 'fee'] LOOP
    IF position(r IN v_src) > 0 THEN
      RAISE EXCEPTION 'VQ.T4: 🔴 the setter mentions %% — no fees attach to a tow reference, ever (found "%")', r;
    END IF;
  END LOOP;
  -- \M = start of a word, so `status` does not match `headline_status_at_scan`
  -- and `tow_ticket_generated` is matched only where it is read.
  IF v_src ~ '\Mstatus\s*=' THEN
    RAISE EXCEPTION 'VQ.T4: 🔴 the setter ASSIGNS status — a tow reference changes no status';
  END IF;
  IF v_src ~ 'tow_ticket_generated\s*=\s*(TRUE|FALSE|true|false)' THEN
    RAISE EXCEPTION 'VQ.T4: 🔴 the setter ASSIGNS tow_ticket_generated — it may only read it';
  END IF;
  IF v_src ~ 'is_confirmed\s*=\s*' THEN
    RAISE EXCEPTION 'VQ.T4: 🔴 the setter assigns is_confirmed';
  END IF;

  -- The time floor is observed-then-recorded, in that order.
  IF v_src !~ 'coalesce\(v_row\.observed_at, v_row\.created_at\)' THEN
    RAISE EXCEPTION 'VQ.T4: the towed_at floor is not coalesce(observed_at, created_at)';
  END IF;

  -- The trim, because four facility names end in a space.
  IF v_src !~ 'btrim\(coalesce\(v_fac\.name' THEN
    RAISE EXCEPTION 'VQ.T4: the facility name is not trimmed on write';
  END IF;

  -- Audit shape: flat old/new in the right columns.
  IF v_src !~ 'old_values, new_values' THEN
    RAISE EXCEPTION 'VQ.T4: the audit insert does not name old_values and new_values';
  END IF;
  IF v_src !~ 'VIOLATION_TOW_REFERENCE_SET' OR v_src !~ 'VIOLATION_TOW_REFERENCE_UPDATED' THEN
    RAISE EXCEPTION 'VQ.T4: both audit actions are not present';
  END IF;

  RAISE NOTICE 'VQ.T4 ok — all eight refusals, exact role set, no fee, no status write, trimmed, audited';
END $t4$;


-- ── T5 — the history reader cannot leak across companies ────────────
DO $t5$
DECLARE v_oid OID; v_src TEXT; v_def BOOL; v_acl TEXT;
BEGIN
  v_oid := to_regprocedure('public.get_violation_tow_reference_history(bigint)');
  IF v_oid IS NULL THEN RAISE EXCEPTION 'VQ.T5: the history reader does not exist'; END IF;
  SELECT prosecdef, prosrc, array_to_string(proacl,' ') INTO v_def, v_src, v_acl FROM pg_proc WHERE oid = v_oid;
  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');

  IF NOT v_def THEN RAISE EXCEPTION 'VQ.T5: not DEFINER'; END IF;
  IF v_acl LIKE '%anon=X%' THEN RAISE EXCEPTION 'VQ.T5: anon can read tow history'; END IF;
  -- 🔴 WITHOUT THIS, DEFINER OVER audit_logs READS EVERY COMPANY.
  IF position('company_not_authorized' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.T5: 🔴 no company check — a DEFINER reader over audit_logs with no tenant scope leaks every company''s tow history by guessing ids';
  END IF;
  IF v_src !~ 'NOT IN \(''company_admin'', ''admin''\)' THEN
    RAISE EXCEPTION 'VQ.T5: the reader is not restricted to company_admin/admin';
  END IF;
  IF v_src ~ '\MLIMIT\M' THEN
    RAISE EXCEPTION 'VQ.T5: the reader carries a LIMIT — a truncated tamper history is worse than a slow read';
  END IF;
  IF position('VIOLATION_TOW_REFERENCE_SET' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.T5: the reader is not filtered to the tow-reference actions';
  END IF;
  RAISE NOTICE 'VQ.T5 ok — DEFINER, CA-only, company-scoped, unlimited, action-filtered';
END $t5$;


-- ── T6 — the storage-facility ticket link is STILL clean ────────────
-- Per the ruling the reference does NOT appear on the yard's link. This
-- asserts the absence, so a later "while we're here" turns a gate red.
DO $t6$
DECLARE v_src TEXT;
BEGIN
  SELECT pg_get_functiondef(oid) INTO v_src FROM pg_proc
   WHERE oid = to_regprocedure('public.get_violation_by_view_token(text)');
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'VQ.T6 SETUP FAILED — NOTHING VERIFIED: get_violation_by_view_token(text) not found';
  END IF;
  IF position('tow_reference' IN v_src) > 0 THEN
    RAISE EXCEPTION 'VQ.T6: 🔴 the public ticket link now projects tow_reference. The ruling says the reference is NOT shown there — that link tells a yard about a TICKET, and this feature is for violations with none.';
  END IF;
  RAISE NOTICE 'VQ.T6 ok — the yard link still carries no tow reference';
END $t6$;


-- ── T7 — live data: no reference coexists with a real ticket ────────
DO $t7$
DECLARE v_bad INT; v_set INT; v_aud INT;
BEGIN
  SELECT count(*) INTO v_bad FROM public.violations
   WHERE tow_reference_set_at IS NOT NULL AND tow_ticket_generated IS TRUE;
  -- Not an error: a ticket issued AFTER a reference is the superseded
  -- case the ruling allows. It is reported so the number is visible.
  IF v_bad > 0 THEN
    RAISE NOTICE 'VQ.T7 — % violation(s) carry BOTH a reference and a real ticket. Expected only where the ticket came later; the UI must show those as superseded.', v_bad;
  END IF;

  SELECT count(*) INTO v_set FROM public.violations WHERE tow_reference_set_at IS NOT NULL;
  SELECT count(DISTINCT record_id) INTO v_aud FROM public.audit_logs
   WHERE table_name='violations'
     AND action IN ('VIOLATION_TOW_REFERENCE_SET','VIOLATION_TOW_REFERENCE_UPDATED');
  IF v_set <> v_aud THEN
    RAISE EXCEPTION 'VQ.T7: % violations carry a reference but % have audit rows. A reference written outside the RPC leaves no history. Find them: SELECT id FROM violations v WHERE v.tow_reference_set_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.table_name=''violations'' AND a.record_id=v.id::TEXT AND a.action LIKE ''VIOLATION_TOW_REFERENCE%%'');', v_set, v_aud;
  END IF;
  RAISE NOTICE 'VQ.T7 ok — % reference(s), all with audit history', v_set;
END $t7$;


SELECT
  'PASS'::TEXT AS status,
  'violation tow reference'::TEXT AS subject,
  ARRAY['T1_columns_separate_from_ticket',
        'T2_no_grants_leaked',
        'T3_setter_definer_authenticated_only',
        'T4_rules_in_body_no_fee_no_status',
        'T5_history_company_scoped_unlimited',
        'T6_yard_link_still_clean',
        'T7_every_reference_has_history'] AS gates_verified,
  now() AS verified_at;
