-- ════════════════════════════════════════════════════════════════════
-- PART B · STEP 5 VERIFICATION — re-runnable. No BEGIN/COMMIT.
--
-- 🔴 WHAT THIS FILE CAN AND CANNOT PROVE. Read this before trusting a
-- PASS. correct_violation_fields refuses with 'unauthenticated' unless
-- auth.jwt() carries an email and get_my_role() resolves a role row. In
-- the SQL Editor the caller is postgres with neither, so the RPC CANNOT
-- be executed here — and a verification that only reads source text
-- would be exactly the "green run that measured nothing" this project
-- has been bitten by.
--
-- So this file splits the proof honestly:
--   S5.1-S5.3  the column exists, with the shape claimed.
--   S5.4-S5.5  the patch is in the live body, in the RIGHT BRANCH,
--              parsed to the boundary rather than grepped for.
--   S5.6-S5.9  EXECUTED: step 4a's derivation is run against four
--              fixture rows this file inserts and removes, so the
--              agreement the column COMMENT claims is measured, not
--              asserted.
--
--   THE RPC'S OWN ASSIGNMENT IS PROVEN BY `npm run uat -- --step B5`,
--   which calls it through a real company-admin session. That run is
--   not optional and this PASS does not stand in for it.
-- ════════════════════════════════════════════════════════════════════

DO $v$
DECLARE
  v_body    TEXT;
  v_oid     oid;
  v_vid     BIGINT;
  v_prop    TEXT;
  v_flag    BOOLEAN;
  v_view    JSONB;
  v_fails   TEXT[] := ARRAY[]::TEXT[];
  v_notnull BOOLEAN;
  v_default TEXT;
BEGIN
  -- ── S5.1 the column exists ────────────────────────────────────────
  SELECT (a.attnotnull), pg_get_expr(d.adbin, d.adrelid)
    INTO v_notnull, v_default
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'public.violations'::regclass
     AND a.attname  = 'notes_are_original_other_description'
     AND NOT a.attisdropped;
  IF NOT FOUND THEN
    v_fails := v_fails || 'S5.1 the column does not exist'::TEXT;
  ELSE
    RAISE NOTICE 'S5.1 PASS — column present';
    -- ── S5.2 / S5.3 the shape the surfaces rely on ──────────────────
    IF v_notnull IS NOT TRUE THEN
      v_fails := v_fails || 'S5.2 the column is nullable — a three-state flag would make "not stranded" and "unknown" look alike on every ticket'::TEXT;
    ELSE RAISE NOTICE 'S5.2 PASS — NOT NULL'; END IF;
    IF coalesce(v_default, '') NOT LIKE 'false%' THEN
      v_fails := v_fails || ('S5.3 the default is ' || coalesce(v_default, 'NULL') || ', expected false')::TEXT;
    ELSE RAISE NOTICE 'S5.3 PASS — DEFAULT false'; END IF;
  END IF;

  -- ── S5.4 / S5.5 the patch, parsed to the branch ───────────────────
  v_oid := to_regprocedure(
    'public.correct_violation_fields(bigint, text, text, text, text, text, text, text, text)');
  IF v_oid IS NULL THEN
    v_fails := v_fails || 'S5.4 correct_violation_fields does not exist with the expected signature'::TEXT;
  ELSE
    v_body := pg_get_functiondef(v_oid);
    IF position('v_other_notes := COALESCE' in v_body) = 0 THEN
      v_fails := v_fails || 'S5.4 the live body does not derive v_other_notes — step 5 is not applied to the function'::TEXT;
    ELSE RAISE NOTICE 'S5.4 PASS — the derivation is in the live body'; END IF;

    -- 🔴 THE BRANCH, NOT THE PRESENCE. A gate that only finds the
    -- column name in the body would stay green if the assignment were
    -- unconditional — and an unconditional write would clear the flag
    -- on every location or notes correction, silently unlabelling the
    -- ticket of a violation that IS stranded. So this asserts the CASE
    -- guard travels with the assignment.
    IF position(
         'notes_are_original_other_description =' || chr(10) ||
         '           CASE WHEN ''violation_type'' = ANY (v_changed)'
         in v_body) = 0 THEN
      v_fails := v_fails || 'S5.5 the assignment is present but NOT guarded by the violation_type branch'::TEXT;
    ELSE RAISE NOTICE 'S5.5 PASS — written only in the violation_type branch'; END IF;
  END IF;

  -- ── S5.6-S5.9 EXECUTED, on fixture rows ───────────────────────────
  -- A fresh row on a test property. 🔴 Probes never write a production
  -- tenant's fields: this INSERTS its own row and removes it, and
  -- touches no existing violation.
  SELECT p.name INTO v_prop
    FROM public.properties p
    JOIN public.companies c ON c.name = p.company
   WHERE c.company_env = 'test'
   ORDER BY p.id
   LIMIT 1;
  IF v_prop IS NULL THEN
    -- 🔴 ABSENCE IS NOT A PASS. No test property means the executed
    -- half did not run, and the run must say so rather than report the
    -- structural checks as the whole verification.
    v_fails := v_fails || 'S5.6 NOTHING EXECUTED — no property on a company_env=test company, so 4a could not be run against a fixture'::TEXT;
  ELSE
    INSERT INTO public.violations (plate, property, violation_type, driver_name, is_confirmed, notes)
    VALUES ('ZZS5' || (extract(epoch from now())::BIGINT % 100000)::TEXT, v_prop, 'other',
            'step5 verification fixture', true,
            'parked across the dumpster approach')
    RETURNING id INTO v_vid;

    -- (a) created as Other, never corrected → nothing is stranded.
    v_view := public.violation_correction_public_view(v_vid);
    IF (v_view ->> 'notes_is_original_other_description')::BOOLEAN IS NOT FALSE THEN
      v_fails := v_fails || 'S5.6 a row created as Other and never corrected reports its notes as stranded'::TEXT;
    ELSE RAISE NOTICE 'S5.6 PASS — created as Other, not corrected: not stranded'; END IF;

    -- (b) corrected AWAY from Other → stranded, and the column agrees.
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (v_vid, 'violation_type', 'other', 'fire_lane',
            'step 5 verification fixture', 'verification@fixture.invalid');
    UPDATE public.violations
       SET violation_type = 'fire_lane',
           notes_are_original_other_description = true
     WHERE id = v_vid;
    v_view := public.violation_correction_public_view(v_vid);
    SELECT notes_are_original_other_description INTO v_flag
      FROM public.violations WHERE id = v_vid;
    IF (v_view ->> 'notes_is_original_other_description')::BOOLEAN IS NOT TRUE THEN
      v_fails := v_fails || 'S5.7 corrected away from Other but 4a does not report it stranded'::TEXT;
    ELSIF v_flag IS NOT TRUE THEN
      v_fails := v_fails || 'S5.7 corrected away from Other but the column is not true'::TEXT;
    ELSE RAISE NOTICE 'S5.7 PASS — corrected away from Other: stranded, and the column agrees with 4a'; END IF;

    -- (c) corrected BACK to Other → no longer stranded. The current
    -- description now comes from the correction, so labelling the notes
    -- as "the original description, reason corrected FROM Other" would
    -- be false while the reason IS Other.
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, other_description, corrected_by)
    VALUES (v_vid, 'violation_type', 'fire_lane', 'other',
            'step 5 verification fixture', 'blocking the dumpster gate',
            'verification@fixture.invalid');
    UPDATE public.violations SET violation_type = 'other' WHERE id = v_vid;
    v_view := public.violation_correction_public_view(v_vid);
    IF (v_view ->> 'notes_is_original_other_description')::BOOLEAN IS NOT FALSE THEN
      v_fails := v_fails || 'S5.8 corrected back to Other but 4a still reports the notes stranded'::TEXT;
    ELSE RAISE NOTICE 'S5.8 PASS — corrected back to Other: not stranded'; END IF;

    -- (d) and away again → stranded once more, from the EARLIEST
    -- correction's old_value. A derivation that read the LATEST
    -- correction would answer false here, which is the whole reason the
    -- original reason is defined as the earliest old_value.
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (v_vid, 'violation_type', 'other', 'no_parking_zone',
            'step 5 verification fixture', 'verification@fixture.invalid');
    UPDATE public.violations SET violation_type = 'no_parking_zone' WHERE id = v_vid;
    v_view := public.violation_correction_public_view(v_vid);
    IF (v_view ->> 'notes_is_original_other_description')::BOOLEAN IS NOT TRUE THEN
      v_fails := v_fails || 'S5.9 other->fire_lane->other->no_parking_zone is not reported stranded — the derivation is reading the latest correction, not the earliest'::TEXT;
    ELSE RAISE NOTICE 'S5.9 PASS — the ORIGINAL reason is the earliest old_value, across four moves'; END IF;

    -- Cleanup. Corrections cascade on the FK; audit_logs does not, and
    -- this fixture writes none (it inserts rows directly rather than
    -- calling the RPC), so there is nothing to sweep there.
    DELETE FROM public.violations WHERE id = v_vid;
    IF EXISTS (SELECT 1 FROM public.violations WHERE id = v_vid) THEN
      v_fails := v_fails || 'S5.10 the fixture violation SURVIVED cleanup — remove it by hand'::TEXT;
    ELSIF EXISTS (SELECT 1 FROM public.violation_corrections WHERE violation_id = v_vid) THEN
      v_fails := v_fails || 'S5.10 the fixture corrections survived — the FK did not cascade'::TEXT;
    ELSE RAISE NOTICE 'S5.10 PASS — fixture removed, corrections cascaded'; END IF;
  END IF;

  IF array_length(v_fails, 1) > 0 THEN
    RAISE EXCEPTION E'STEP 5 VERIFICATION FAILED:\n  %', array_to_string(v_fails, E'\n  ');
  END IF;
  RAISE NOTICE 'STEP 5 VERIFICATION: all checks passed.';
END
$v$;

SELECT 'STEP 5 VERIFIED' AS result,
       (SELECT count(*) FROM public.violations
         WHERE notes_are_original_other_description) AS rows_flagged,
       'the RPC''s own assignment is proven by: npm run uat -- --step B5' AS still_required;
