-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 1 VERIFICATION — violation_corrections + the row marker
--
-- Paired with wip-partb_step1_corrections_table.sql. Re-runnable.
-- Read-only apart from one canary row that it inserts and deletes with a
-- read-back, inside a DO block with its own exception handling -- not by
-- relying on BEGIN/ROLLBACK, because the SQL Editor sends the whole file
-- as one implicit transaction and a nested BEGIN does not mean what it
-- looks like it means.
--
-- SELF-CONTAINED. Asserts nothing about steps 1b, 2, 3 or 4. Where a
-- later step's absence is visible it is reported as a NOTICE, never as a
-- failure.
--
-- Terminal SELECT returns one PASS row, so silence is not a pass.
-- ══════════════════════════════════════════════════════════════════════

-- ── VC.1 — the table, its columns, and their types ──────────────────
DO $vc1$
DECLARE
  v_missing TEXT;
  v_n       INT;
BEGIN
  IF to_regclass('public.violation_corrections') IS NULL THEN
    RAISE EXCEPTION 'VC.1 SETUP FAILED — NOTHING VERIFIED: public.violation_corrections does not exist. Apply wip-partb_step1_corrections_table.sql first.';
  END IF;

  SELECT string_agg(c.expected, ', ')
    INTO v_missing
    FROM (VALUES
      ('id','bigint'), ('violation_id','bigint'), ('field','text'),
      ('old_value','text'), ('new_value','text'), ('reason','text'),
      ('other_description','text'), ('corrected_by','text'),
      ('corrected_at','timestamp with time zone')
    ) AS c(expected, typ)
   WHERE NOT EXISTS (
     SELECT 1 FROM information_schema.columns ic
      WHERE ic.table_schema = 'public'
        AND ic.table_name   = 'violation_corrections'
        AND ic.column_name  = c.expected
        AND ic.data_type    = c.typ
   );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'VC.1: these columns are missing or have the wrong type: %', v_missing;
  END IF;

  -- NOT NULL where it matters. A nullable new_value or corrected_by
  -- would let a correction exist that records nothing and names nobody.
  SELECT count(*) INTO v_n
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'violation_corrections'
     AND column_name IN ('violation_id','field','new_value','reason','corrected_by','corrected_at')
     AND is_nullable = 'NO';
  IF v_n <> 6 THEN
    RAISE EXCEPTION 'VC.1: expected 6 NOT NULL columns (violation_id, field, new_value, reason, corrected_by, corrected_at), found %', v_n;
  END IF;

  RAISE NOTICE 'VC.1 ok — 9 columns, correct types, 6 NOT NULL';
END $vc1$;


-- ── VC.2 — the FK, and that it cascades ─────────────────────────────
DO $vc2$
DECLARE v_rule TEXT; v_tbl TEXT;
BEGIN
  SELECT confdeltype, confrelid::regclass::TEXT INTO v_rule, v_tbl
    FROM pg_constraint
   WHERE conrelid = 'public.violation_corrections'::regclass
     AND contype = 'f'
     AND conkey = ARRAY[(SELECT attnum FROM pg_attribute
                          WHERE attrelid = 'public.violation_corrections'::regclass
                            AND attname = 'violation_id')];
  IF v_rule IS NULL THEN
    RAISE EXCEPTION 'VC.2: violation_id has no foreign key. Without it this table is audit_logs again — orphan rows outliving the violations they describe, which is the specific thing a dedicated table was chosen to avoid.';
  END IF;
  IF v_tbl <> 'violations' THEN
    RAISE EXCEPTION 'VC.2: violation_id references %, not violations', v_tbl;
  END IF;
  -- 'c' = CASCADE. 'a' = NO ACTION, 'r' = RESTRICT: either would leave
  -- corrections behind forever and block violation deletion.
  IF v_rule <> 'c' THEN
    RAISE EXCEPTION 'VC.2: the FK delete rule is "%", not CASCADE. Draft discards DELETE violations, so this would either fail or orphan.', v_rule;
  END IF;
  RAISE NOTICE 'VC.2 ok — violation_id REFERENCES violations ON DELETE CASCADE';
END $vc2$;


-- ── VC.3 — RLS on, no policies, and no grant to anon or authenticated
DO $vc3$
DECLARE v_rls BOOL; v_pol INT; v_acl TEXT;
BEGIN
  SELECT relrowsecurity, coalesce(relacl::TEXT, '(default)')
    INTO v_rls, v_acl
    FROM pg_class WHERE oid = 'public.violation_corrections'::regclass;

  IF NOT v_rls THEN
    RAISE EXCEPTION 'VC.3: row security is OFF. With a table grant absent this is still closed, but the posture is one GRANT away from open and nothing would warn.';
  END IF;

  SELECT count(*) INTO v_pol
    FROM pg_policy WHERE polrelid = 'public.violation_corrections'::regclass;
  IF v_pol <> 0 THEN
    RAISE EXCEPTION 'VC.3: % policy/policies exist on violation_corrections. The design is deny-all with the DEFINER functions as the only path; a policy here is a second, unreviewed path.', v_pol;
  END IF;

  -- 🔴 relacl, not information_schema: the privileges views under-report
  -- grants, which is written down in this project for a reason.
  IF v_acl LIKE '%anon=%' THEN
    RAISE EXCEPTION 'VC.3: anon appears in the ACL [%]. A correction history is tenant evidence; anon must never reach it.', v_acl;
  END IF;
  IF v_acl LIKE '%authenticated=%' THEN
    RAISE EXCEPTION 'VC.3: authenticated appears in the ACL [%]. RLS has no policies, so a grant here would not open reads today -- but it is exactly the combination that opens them the moment someone adds a "temporary" policy.', v_acl;
  END IF;

  RAISE NOTICE 'VC.3 ok — RLS enabled, 0 policies, no anon/authenticated grant (acl %)', v_acl;
END $vc3$;


-- ── VC.4 — the marker column on violations ──────────────────────────
DO $vc4$
DECLARE v_typ TEXT; v_set INT;
BEGIN
  SELECT data_type INTO v_typ FROM information_schema.columns
   WHERE table_schema='public' AND table_name='violations' AND column_name='corrected_at';
  IF v_typ IS NULL THEN
    RAISE EXCEPTION 'VC.4: violations.corrected_at does not exist. Without it every list card needs a per-row join, which is the failure mode the column exists to prevent.';
  END IF;
  IF v_typ <> 'timestamp with time zone' THEN
    RAISE EXCEPTION 'VC.4: violations.corrected_at is %, expected timestamp with time zone', v_typ;
  END IF;

  -- Nothing has run yet that could set it, so a non-NULL value here
  -- means something other than the RPC wrote it.
  SELECT count(*) INTO v_set FROM public.violations WHERE corrected_at IS NOT NULL;
  IF v_set > 0 THEN
    RAISE NOTICE 'VC.4 ⚠ % violation(s) already carry corrected_at. Expected 0 immediately after step 1; if step 2 is applied and a correction has been made, this is correct. Not failed, but worth knowing which it is.', v_set;
  ELSE
    RAISE NOTICE 'VC.4 ok — violations.corrected_at exists, timestamptz, set on 0 rows';
  END IF;
END $vc4$;


-- ── VC.5 — the index the history reader depends on ──────────────────
DO $vc5$
DECLARE v_n INT;
BEGIN
  SELECT count(*) INTO v_n FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
   WHERE i.indrelid = 'public.violation_corrections'::regclass
     AND pg_get_indexdef(i.indexrelid) LIKE '%violation_id%';
  IF v_n < 1 THEN
    RAISE EXCEPTION 'VC.5: no index on violation_id. Every history read filters on it.';
  END IF;
  RAISE NOTICE 'VC.5 ok — % index/indexes cover violation_id', v_n;
END $vc5$;


-- ── VC.6 — the comments that carry the reasoning ────────────────────
DO $vc6$
DECLARE v_tbl TEXT; v_col TEXT; v_obs TEXT;
BEGIN
  v_tbl := obj_description('public.violation_corrections'::regclass, 'pg_class');
  IF coalesce(v_tbl, '') = '' THEN
    RAISE EXCEPTION 'VC.6: violation_corrections has no COMMENT. The "new_value is the APPENDED text, not the resulting notes" rule lives there and is not inferable from the schema.';
  END IF;
  IF position('APPENDED' IN upper(v_tbl)) = 0 THEN
    RAISE EXCEPTION 'VC.6: the table COMMENT does not explain the notes_appended convention.';
  END IF;

  SELECT col_description('public.violations'::regclass, attnum) INTO v_col
    FROM pg_attribute WHERE attrelid='public.violations'::regclass AND attname='corrected_at';
  IF coalesce(v_col, '') = '' THEN
    RAISE EXCEPTION 'VC.6: violations.corrected_at has no COMMENT.';
  END IF;

  -- Step 1b's business, reported but never failed here: this file must
  -- pass on step 1 alone.
  SELECT col_description('public.violations'::regclass, attnum) INTO v_obs
    FROM pg_attribute WHERE attrelid='public.violations'::regclass AND attname='observed_at';
  -- 🔴 LOOK FOR THE FIX'S OWN MARKER, NOT FOR THE ABSENCE OF THE FALSE
  -- CLAIM. Step 1b's replacement text QUOTES the old wording in order to
  -- disown it ('An earlier version of this comment claimed ... that was
  -- false'), so a check for the phrase "carries no column grant" matches
  -- the corrected comment too and would report the fix as unapplied
  -- forever. This project has the same trap written down for source
  -- gates: a comment quoting the thing asserted breaks the assertion.
  IF position('PROTECTION, STATED CORRECTLY' IN coalesce(v_obs, '')) = 0 THEN
    RAISE NOTICE 'VC.6 ⚠ observed_at''s COMMENT does not carry step 1b''s correction marker, so the claim that the column "carries no column grant" is probably still live — measured false on 2026-12-21. Step 1b fixes it. NOT a step 1 failure.';
  ELSE
    RAISE NOTICE 'VC.6 ok — comments present, and observed_at carries step 1b''s corrected protection note';
  END IF;
END $vc6$;


-- ── VC.7 — EXECUTION. The constraints must actually reject. ─────────
-- 🔴 STRUCTURE IS NOT ENFORCEMENT. A CHECK rejects a row only when it
-- evaluates to FALSE -- UNKNOWN passes -- so a constraint that reads
-- correctly can still admit the row it was written to stop. The only way
-- to know is to try it.
--
-- Uses a canary violation on the test tenant, inserts one valid
-- correction, reads it back, deletes it with RETURNING, and confirms it
-- is gone. Leaves nothing behind on any path.
DO $vc7$
DECLARE
  c_company  CONSTANT TEXT := 'Test-LEGACY';
  c_name     CONSTANT TEXT := 'Test Legacy Property';
  v_env      TEXT;
  v_vid      BIGINT;
  v_cid      BIGINT;
  v_deleted  BIGINT;
  v_rejected INT := 0;
BEGIN
  -- SETUP GATES. A probe that cannot establish its own preconditions
  -- must say NOTHING VERIFIED, not quietly measure something else.
  SELECT company_env INTO v_env FROM public.companies WHERE name = c_company;
  IF v_env IS NULL THEN
    RAISE EXCEPTION 'VC.7 SETUP FAILED — NOTHING VERIFIED: company "%" not found.', c_company;
  END IF;
  IF v_env <> 'test' THEN
    RAISE EXCEPTION 'VC.7 SETUP FAILED — NOTHING VERIFIED: company "%" has company_env=''%'', not ''test''. This gate writes a canary row and will not do that against a production tenant.', c_company, v_env;
  END IF;

  SELECT v.id INTO v_vid
    FROM public.violations v
   WHERE v.property = c_name
   ORDER BY v.id DESC
   LIMIT 1;
  IF v_vid IS NULL THEN
    RAISE EXCEPTION 'VC.7 SETUP FAILED — NOTHING VERIFIED: no violation exists at "%" to hang a canary correction off.', c_name;
  END IF;

  -- (a) a field outside the allowed set
  BEGIN
    INSERT INTO public.violation_corrections
      (violation_id, field, new_value, reason, corrected_by)
    VALUES (v_vid, 'plate', 'AAA111', 'probe', 'probe@verification');
    RAISE EXCEPTION 'VC.7: 🔴 field = ''plate'' was ACCEPTED. plate is explicitly not correctable, and a reader filtering on the allowed set would never show this row — a silent, invisible edit to the one field that identifies the vehicle.';
  EXCEPTION WHEN check_violation THEN v_rejected := v_rejected + 1;
  END;

  -- (b) a whitespace-only reason
  BEGIN
    INSERT INTO public.violation_corrections
      (violation_id, field, new_value, reason, corrected_by)
    VALUES (v_vid, 'location', 'Lot B', '   ', 'probe@verification');
    RAISE EXCEPTION 'VC.7: 🔴 a whitespace-only reason was ACCEPTED. The ruling makes the reason required; a space satisfies NOT NULL and satisfies nobody reading the history.';
  EXCEPTION WHEN check_violation THEN v_rejected := v_rejected + 1;
  END;

  -- (c) an Other description hung on a field that is not the reason
  BEGIN
    INSERT INTO public.violation_corrections
      (violation_id, field, new_value, reason, corrected_by, other_description)
    VALUES (v_vid, 'location', 'Lot B', 'probe', 'probe@verification', 'a description long enough to pass the length test');
    RAISE EXCEPTION 'VC.7: 🔴 other_description was ACCEPTED on field = ''location''. It would then be rendered as the reason''s description for a correction that never touched the reason.';
  EXCEPTION WHEN check_violation THEN v_rejected := v_rejected + 1;
  END;

  -- (d) Other with a description under 10 characters
  BEGIN
    INSERT INTO public.violation_corrections
      (violation_id, field, new_value, reason, corrected_by, other_description)
    VALUES (v_vid, 'violation_type', 'other', 'probe', 'probe@verification', 'too short');
    RAISE EXCEPTION 'VC.7: 🔴 a 9-character Other description was ACCEPTED. The ruling sets a 10-character minimum and this text prints on the ticket.';
  EXCEPTION WHEN check_violation THEN v_rejected := v_rejected + 1;
  END;

  IF v_rejected <> 4 THEN
    RAISE EXCEPTION 'VC.7: expected 4 rejections, counted %. A branch above neither raised nor was caught, which means it is UNMEASURED rather than passing.', v_rejected;
  END IF;

  -- (e) the valid shape must be ACCEPTED. A constraint set that rejects
  -- everything would pass (a) to (d) and be useless.
  INSERT INTO public.violation_corrections
    (violation_id, field, old_value, new_value, reason, corrected_by, other_description)
  VALUES (v_vid, 'violation_type', 'fire_lane', 'other', 'probe — step 1 verification', 'probe@verification', 'blocked the fire lane entirely')
  RETURNING id INTO v_cid;
  IF v_cid IS NULL THEN
    RAISE EXCEPTION 'VC.7: the valid canary correction was not inserted.';
  END IF;

  -- (f) cleanup, with a read-back. A gate that leaves its canary behind
  -- has made the next run''s baseline wrong.
  DELETE FROM public.violation_corrections WHERE id = v_cid RETURNING id INTO v_deleted;
  IF v_deleted IS DISTINCT FROM v_cid THEN
    RAISE EXCEPTION 'VC.7: 🔴 CLEANUP INCOMPLETE — canary correction id % is still in the table. Remove it by hand before relying on any later count.', v_cid;
  END IF;
  IF EXISTS (SELECT 1 FROM public.violation_corrections WHERE id = v_cid) THEN
    RAISE EXCEPTION 'VC.7: 🔴 CLEANUP INCOMPLETE — canary % survived its own DELETE ... RETURNING.', v_cid;
  END IF;

  RAISE NOTICE 'VC.7 ok — 4 invalid shapes rejected, the valid shape accepted, canary % removed and read back', v_cid;
END $vc7$;


SELECT
  'PASS'::TEXT  AS status,
  'Part B step 1 — violation_corrections + corrected_at marker'::TEXT AS subject,
  ARRAY['VC1_columns_types_notnull',
        'VC2_fk_cascade_to_violations',
        'VC3_rls_on_zero_policies_no_anon_or_authenticated_grant',
        'VC4_violations_corrected_at_marker',
        'VC5_violation_id_index',
        'VC6_comments_present',
        'VC7_EXECUTED_constraints_reject_and_valid_row_accepted'] AS gates_verified,
  'observed_at''s COMMENT is step 1b''s business and is reported as a NOTICE here, never failed.'::TEXT AS note,
  now() AS verified_at;
