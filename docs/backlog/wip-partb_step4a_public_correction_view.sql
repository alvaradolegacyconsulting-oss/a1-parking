-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 4a — violation_correction_public_view()
--
-- ONE-TIME. Creates a NEW function; patches nothing. Requires step 1.
-- Step 4b then patches the two ticket readers to project ONE key each
-- by calling this.
--
-- ── WHY A HELPER INSTEAD OF FOUR KEYS IN EACH READER ────────────────
-- get_pm_ticket_summary and get_violation_by_view_token both project an
-- EXPLICIT key list -- that is exactly what hid observed_at from the
-- public ticket until Dec 21, when a comment claimed to_jsonb(v.*) made
-- it automatic and it did not. Adding four keys to two live bodies by
-- regex means eight insertions, eight anchors, and eight chances for the
-- patch to land in the wrong projection.
--
-- One key each, carrying one function call, means step 4b inserts two
-- things total -- and the logic below is testable on its own, before any
-- live body is touched.
--
-- ── WHAT IT DELIBERATELY OMITS ──────────────────────────────────────
-- 🔴 NO corrected_by AND NO reason. This feeds a manager's ticket
-- summary and a MOTORIST-FACING public ticket. The fact of a correction
-- and the value it replaced travel with the violation; who corrected it
-- and why stay with the company admin, via get_violation_corrections.
-- A motorist page naming a CA's email beside "driver tapped the wrong
-- reason" would disclose staff identity and internal process to anyone
-- holding a ticket link.
-- ══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.violation_correction_public_view(
  p_violation_id BIGINT
) RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_rows       JSONB;
  v_other      TEXT;
  v_from_other BOOL;
  v_cur_type   TEXT;
  v_orig_type  TEXT;
BEGIN
  SELECT violation_type INTO v_cur_type
    FROM public.violations WHERE id = p_violation_id;
  SELECT coalesce(jsonb_agg(r ORDER BY r.corrected_at DESC, r.id DESC), '[]'::JSONB)
    INTO v_rows
    FROM (
      SELECT c.id, c.field, c.old_value, c.new_value, c.corrected_at
        FROM public.violation_corrections c
       WHERE c.violation_id = p_violation_id
    ) r;

  -- The description for a reason that is CURRENTLY 'other' BECAUSE it was
  -- corrected to it. Per the Dec 21 ruling that description lives on the
  -- correction, not in notes.
  --
  -- 🔴 A row created as 'other' through the driver form keeps its
  -- description in violations.notes and returns NULL here. That is the
  -- correct answer, not a gap: the reader already shows notes, so the
  -- description is on screen either way. The resolution rule, in one
  -- place, is "latest correction to other, else notes".
  -- 🔴 ONLY WHILE THE REASON ACTUALLY IS 'other'. Without the current-type
  -- guard, a reason corrected to 'other' and then corrected back still
  -- returned its old description, so a ticket showing reason "Fire Lane"
  -- carried a description of something else. Found on a fixture by
  -- correcting other -> fire_lane and reading the view back.
  SELECT c.other_description INTO v_other
    FROM public.violation_corrections c
   WHERE c.violation_id = p_violation_id
     AND c.field = 'violation_type'
     AND c.new_value = 'other'
     AND v_cur_type = 'other'
   ORDER BY c.corrected_at DESC, c.id DESC
   LIMIT 1;

  -- Does violations.notes actually hold a create-form 'other'
  -- description that the reason has since moved away from? Both halves
  -- are required:
  --
  --   • the violation's ORIGINAL reason was 'other' -- which is the
  --     old_value of the EARLIEST violation_type correction, or the
  --     current type when the reason was never corrected. Only a row
  --     created as 'other' ever put a description in notes.
  --   • and the reason is not 'other' now.
  --
  -- 🔴 "Was corrected away from other at any point" is NOT sufficient,
  -- and the first version of this used it. A row created as fire_lane,
  -- corrected TO other and then back, has never had a description in
  -- notes -- its description lived on the correction row -- so labelling
  -- its notes "Original description (reason corrected from Other)" would
  -- relabel an ordinary note as something it is not. Found on a fixture.
  SELECT coalesce(
    (SELECT c.old_value FROM public.violation_corrections c
      WHERE c.violation_id = p_violation_id AND c.field = 'violation_type'
      ORDER BY c.corrected_at ASC, c.id ASC LIMIT 1),
    v_cur_type
  ) INTO v_orig_type;

  v_from_other := (v_orig_type = 'other' AND v_cur_type IS DISTINCT FROM 'other');

  RETURN jsonb_build_object(
    -- Always present, always an array. "Never corrected" is [] and is a
    -- real answer; it must not be indistinguishable from a failed read.
    'corrections',                 v_rows,
    'count',                       jsonb_array_length(v_rows),
    'other_description',           to_jsonb(v_other),
    'notes_is_original_other_description', v_from_other
  );
END;
$fn$;

-- 🔴 NOT GRANTED TO anon, DELIBERATELY, even though
-- get_violation_by_view_token (which anon may execute) calls it. That
-- function is SECURITY DEFINER, so the call runs as the owner and needs
-- no grant of its own. Granting anon EXECUTE here would hand the
-- anonymous web a correction-history reader that takes a bare violation
-- id and no token -- an enumeration oracle over every tenant's
-- corrections.
REVOKE ALL ON FUNCTION public.violation_correction_public_view(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.violation_correction_public_view(BIGINT) FROM anon;
REVOKE ALL ON FUNCTION public.violation_correction_public_view(BIGINT) FROM authenticated;

COMMENT ON FUNCTION public.violation_correction_public_view(BIGINT) IS
  'The reduced Part B correction view for surfaces that are not the company admin: field, old value, new value and when, plus the ''other'' description when the reason was corrected TO other, plus a flag saying the reason was corrected AWAY from other so every view can label the original description still sitting in notes. 🔴 Carries NO corrected_by and NO reason: this feeds a manager summary and a motorist-facing ticket, and who corrected a violation and why stay with the company admin (get_violation_corrections). 🔴 Granted to NOBODY -- not anon, not authenticated. Its callers are SECURITY DEFINER functions that run as the owner, so they need no grant; a direct grant would expose a reader that takes a bare violation id with no token and would let the anonymous web enumerate every tenant''s corrections.';
