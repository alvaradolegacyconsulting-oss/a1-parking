-- ════════════════════════════════════════════════════════════════════
-- PART B · STEP 5 — the stranded "Other" description, on the ROW
--
-- RUN wip-partb_step5_preflight.sql FIRST and read its verdict.
-- THEN this file. THEN wip-partb_step5_verification.sql.
--
-- ── WHY THIS EXISTS ────────────────────────────────────────────────
-- The ruling: a violation created as "Other" keeps its description in
-- notes, notes are add-only, so after the reason is corrected AWAY from
-- Other that text stays behind — and EVERY view, INCLUDING THE TICKET,
-- must label it rather than let it read as a description of the new
-- reason.
--
-- Step 4a already answers this for the two ticket READERS, as
-- notes_is_original_other_description inside corrections_view. But the
-- PRINTED tow ticket is built client-side from a plain violations row
-- (app/driver/page.tsx:2115 and :2198, app/company_admin/page.tsx:4525
-- and :4584) and has no route to that view: 4a is granted to nobody,
-- and the driver who prints at the scene is correctly denied the
-- correction history altogether by step 3. So the printed ticket — the
-- one physically handed to the motorist — was the one surface still
-- showing the text unlabelled.
--
-- A column fixes it for every surface at once, present and future, with
-- no new grant and no projection change. The fact is known at exactly
-- the moment the correction is made, which is where it is written.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────
--   1. Adds violations.notes_are_original_other_description.
--   2. Backfills it from existing corrections, by the SAME derivation
--      step 4a uses.
--   3. Patches correct_violation_fields to maintain it — writing it
--      ONLY inside the violation_type branch, never on a location,
--      vehicle or notes correction.
--
-- 🔴 THE LIVE BODY IS PATCHED, NOT REPLACED. The patch reads
-- pg_get_functiondef at apply time and inserts into it, asserting each
-- anchor matches exactly once. A full CREATE OR REPLACE from this
-- branch's step 2 file would silently discard any out-of-band change to
-- the body, and CREATE OR REPLACE also drops parameter DEFAULTs unless
-- every one is restated — this function has eight.
--
-- 🔴 NO BEGIN/COMMIT. The Supabase SQL Editor sends a paste as one
-- simple query in an implicit transaction; an explicit BEGIN turns a
-- later error into a partial apply with no PASS row printed.
-- ════════════════════════════════════════════════════════════════════

-- ── 1. the column ───────────────────────────────────────────────────
ALTER TABLE public.violations
  ADD COLUMN IF NOT EXISTS notes_are_original_other_description
  BOOLEAN NOT NULL DEFAULT false;

-- 🔴 THIS COMMENT STATES ONLY WHAT IS TRUE. The observed_at comment
-- shipped on Dec 20 claimed a column-level REVOKE protected it; that
-- REVOKE was a no-op against a table-level grant and step 1b had to
-- disown the sentence. So: this says what the flag MEANS and who
-- maintains it, and claims no protection it does not have. The
-- table-level UPDATE grant on violations still applies to this column,
-- as it does to every other one.
COMMENT ON COLUMN public.violations.notes_are_original_other_description IS
  'TRUE when this violation''s ORIGINAL reason was "other" and its reason is no longer "other" — i.e. the notes column still holds the Other description written at creation, which is add-only and was never edited. Every surface that shows notes must then label them as the original description rather than as notes about the current reason. Maintained ONLY by public.correct_violation_fields, and only in its violation_type branch. Derived identically to notes_is_original_other_description in public.violation_correction_public_view; the step 5 verification asserts the two agree.';

-- ── 2. backfill, by step 4a's derivation ────────────────────────────
-- The original reason is the EARLIEST violation_type correction's
-- old_value — not the current value and not the latest correction's.
-- Rows with no violation_type correction keep the default false: their
-- reason has never moved, so nothing is stranded.
UPDATE public.violations v
   SET notes_are_original_other_description = true
 WHERE v.violation_type IS DISTINCT FROM 'other'
   AND EXISTS (
     SELECT 1
       FROM public.violation_corrections c
      WHERE c.violation_id = v.id
        AND c.field = 'violation_type'
        AND c.old_value = 'other'
        AND c.corrected_at = (
          SELECT min(c2.corrected_at)
            FROM public.violation_corrections c2
           WHERE c2.violation_id = v.id AND c2.field = 'violation_type'
        )
   );

-- ── 3. patch the live body ──────────────────────────────────────────
DO $patch$
DECLARE
  v_oid       oid;
  v_body      TEXT;
  v_new       TEXT;
  v_anchor_a  TEXT;
  v_anchor_b  TEXT;
  v_anchor_c  TEXT;
  v_hits      INT;
  -- Every anchor below is counted as a LITERAL, not matched as a regex:
  -- replace() and this arithmetic have no escaping rules at all, where
  -- regexp_replace brings the octal trap that cost this project a day
  -- (a backreference inside an E'' string IS an octal escape, so E'\1'
  -- is U+0001 and the failure names nothing). Nothing here needs a
  -- backreference, so nothing here uses a regex.
BEGIN
  v_oid := to_regprocedure(
    'public.correct_violation_fields(bigint, text, text, text, text, text, text, text, text)'
  );
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'correct_violation_fields not found with the expected signature. Apply step 2 first.';
  END IF;

  v_body := pg_get_functiondef(v_oid);

  IF position('STEP 5 - STRANDED OTHER NOTES' in v_body) > 0 THEN
    RAISE EXCEPTION 'step 5 is already applied to this function. Do not re-apply; run the verification.';
  END IF;

  -- ── anchor A: two new variables at the end of DECLARE ─────────────
  v_anchor_a := '  v_notes_after TEXT;';
  v_hits := (length(v_body) - length(replace(v_body, v_anchor_a, ''))) / length(v_anchor_a);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'DECLARE anchor matched % times, expected exactly 1. Refusing to patch.', v_hits;
  END IF;
  v_new := replace(v_body, v_anchor_a,
    v_anchor_a || chr(10) || chr(10) ||
    '  -- STEP 5 - STRANDED OTHER NOTES. v_orig_type is the reason the' || chr(10) ||
    '  -- violation was CREATED with, which is the earliest violation_type' || chr(10) ||
    '  -- correction''s old_value and NOT the current value: a reason that' || chr(10) ||
    '  -- moved other -> fire_lane -> other -> no_parking_zone still has its' || chr(10) ||
    '  -- create-time Other description sitting in notes.' || chr(10) ||
    '  v_orig_type   TEXT;' || chr(10) ||
    '  v_other_notes BOOLEAN;'
  );

  -- ── anchor B: derive the flag immediately before the UPDATE ───────
  -- Derived BEFORE the history row for this call is inserted, which is
  -- why it reads v_row.violation_type when no earlier violation_type
  -- correction exists: with none, the pre-update value IS the original.
  v_anchor_b := '  UPDATE public.violations' || chr(10) ||
                '     SET violation_type = COALESCE(v_type,  violation_type),';
  v_hits := (length(v_body) - length(replace(v_body, v_anchor_b, ''))) / length(v_anchor_b);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'UPDATE anchor matched % times, expected exactly 1. Refusing to patch.', v_hits;
  END IF;
  v_new := replace(v_new, v_anchor_b,
    '  -- ── STEP 5 - STRANDED OTHER NOTES ───────────────────────────────' || chr(10) ||
    '  v_orig_type := NULL;' || chr(10) ||
    '  SELECT c.old_value INTO v_orig_type' || chr(10) ||
    '    FROM public.violation_corrections c' || chr(10) ||
    '   WHERE c.violation_id = p_violation_id AND c.field = ''violation_type''' || chr(10) ||
    '   ORDER BY c.corrected_at, c.id' || chr(10) ||
    '   LIMIT 1;' || chr(10) ||
    '  IF NOT FOUND THEN' || chr(10) ||
    '    v_orig_type := v_row.violation_type;' || chr(10) ||
    '  END IF;' || chr(10) ||
    '  -- 🔴 COALESCE, BECAUSE A NULL BOOLEAN CANNOT BE STORED. old_value' || chr(10) ||
    '  -- is legitimately NULL for a row created with no reason, and' || chr(10) ||
    '  -- NULL = ''other'' is NULL, not false — assigning that to a NOT NULL' || chr(10) ||
    '  -- column raises 23502 on an otherwise valid correction.' || chr(10) ||
    '  v_other_notes := COALESCE(v_orig_type = ''other'', false)' || chr(10) ||
    '                   AND COALESCE(v_type, v_row.violation_type) IS DISTINCT FROM ''other'';' || chr(10) ||
    chr(10) || v_anchor_b
  );

  -- ── anchor C: write it, ONLY in the violation_type branch ─────────
  v_anchor_c := '         corrected_at   = now()' || chr(10) ||
                '   WHERE id = p_violation_id;';
  v_hits := (length(v_body) - length(replace(v_body, v_anchor_c, ''))) / length(v_anchor_c);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'SET-list anchor matched % times, expected exactly 1. Refusing to patch.', v_hits;
  END IF;
  v_new := replace(v_new, v_anchor_c,
    '         corrected_at   = now(),' || chr(10) ||
    '         -- Written ONLY when the reason itself changed. A location,' || chr(10) ||
    '         -- vehicle or notes correction leaves this column exactly as' || chr(10) ||
    '         -- it was: those corrections cannot strand an Other' || chr(10) ||
    '         -- description and must not appear to resolve one.' || chr(10) ||
    '         notes_are_original_other_description =' || chr(10) ||
    '           CASE WHEN ''violation_type'' = ANY (v_changed)' || chr(10) ||
    '                THEN v_other_notes' || chr(10) ||
    '                ELSE notes_are_original_other_description END' || chr(10) ||
    '   WHERE id = p_violation_id;'
  );

  IF v_new = v_body THEN
    RAISE EXCEPTION 'the patch produced an identical body. Refusing to apply a no-op.';
  END IF;

  EXECUTE v_new;

  -- Read it back from the catalog, not from the variable we just built.
  v_body := pg_get_functiondef(v_oid);
  IF position('notes_are_original_other_description =' in v_body) = 0
     OR position('v_other_notes := COALESCE' in v_body) = 0 THEN
    RAISE EXCEPTION 'the replacement did not take — the live body is missing the step 5 assignment.';
  END IF;

  RAISE NOTICE 'step 5: correct_violation_fields patched, three anchors, read back from the catalog.';
END
$patch$;

-- ── 4. the PASS row ─────────────────────────────────────────────────
SELECT
  'STEP 5 APPLIED' AS result,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='violations'
      AND column_name='notes_are_original_other_description') AS column_present,
  (SELECT count(*) FROM public.violations
    WHERE notes_are_original_other_description) AS rows_backfilled_true,
  'now run wip-partb_step5_verification.sql' AS next_step;
