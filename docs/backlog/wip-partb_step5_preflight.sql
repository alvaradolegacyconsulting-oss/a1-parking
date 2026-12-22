-- ════════════════════════════════════════════════════════════════════
-- PART B · STEP 5 PRE-FLIGHT — READ-ONLY. Changes nothing.
--
-- Run this BEFORE wip-partb_step5_stranded_other_notes.sql and read the
-- verdict. It answers three questions the patch depends on:
--
--   1. Is public.correct_violation_fields the function step 2 applied,
--      with the signature the patch expects?
--   2. Does its live body still contain the two anchors the patch
--      rewrites, exactly once each?
--   3. Has step 5 already been applied?
--
-- body_md5 is REPORTED, not asserted. Compare it against your backup of
-- the function taken after step 2: if they differ, the body changed
-- out of band and the patch below must not run until you know why.
-- 🔴 The 4b pre-flight's md5 did not match the morning backups because
-- step 5 of the Dec 20 batch had rewritten both readers that day. An
-- md5 mismatch is a QUESTION, never by itself a verdict.
-- ════════════════════════════════════════════════════════════════════

WITH fn AS (
  SELECT to_regprocedure(
    'public.correct_violation_fields(bigint, text, text, text, text, text, text, text, text)'
  ) AS oid
), def AS (
  SELECT
    fn.oid,
    CASE WHEN fn.oid IS NULL THEN NULL
         ELSE pg_get_functiondef(fn.oid) END AS body
  FROM fn
), facts AS (
  SELECT
    def.oid IS NOT NULL                                   AS fn_exists,
    md5(coalesce(def.body, ''))                           AS body_md5,
    length(coalesce(def.body, ''))                        AS body_len,
    -- Anchor 1: the DECLARE block's last variable, where step 5 adds
    -- two of its own.
    (SELECT count(*) FROM regexp_matches(
       coalesce(def.body, ''), '  v_notes_after TEXT;', 'g'))  AS anchor_declare,
    -- Anchor 2: the single UPDATE that writes the corrected values.
    -- Matched on the corrected_at line plus its WHERE, which appear
    -- together exactly once.
    (SELECT count(*) FROM regexp_matches(
       coalesce(def.body, ''),
       'corrected_at   = now\(\)' || chr(10) || '   WHERE id = p_violation_id;', 'g'))
                                                          AS anchor_update,
    -- Already applied?
    (SELECT count(*) FROM regexp_matches(
       coalesce(def.body, ''), 'STEP 5 . STRANDED OTHER NOTES', 'g'))
                                                          AS step5_marker,
    EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'violations'
         AND column_name = 'notes_are_original_other_description'
    )                                                     AS column_exists
  FROM def
)
SELECT
  CASE
    WHEN NOT fn_exists
      THEN 'BLOCKED_FUNCTION_MISSING — correct_violation_fields(bigint, text, text, text, text, text, text, text, text) does not exist. Step 2 is not applied, or its signature differs.'
    WHEN step5_marker > 0 OR column_exists
      THEN 'ALREADY_APPLIED — step 5 is already in place (marker ' || step5_marker
           || ', column ' || column_exists || '). Do not re-apply; run the verification instead.'
    WHEN anchor_declare <> 1
      THEN 'BLOCKED_DECLARE_ANCHOR — expected exactly 1 "v_notes_after TEXT;", found ' || anchor_declare
           || '. The body is not the one step 5 was written against.'
    WHEN anchor_update <> 1
      THEN 'BLOCKED_UPDATE_ANCHOR — expected exactly 1 "corrected_at = now()" + WHERE pair, found ' || anchor_update
           || '. The body is not the one step 5 was written against.'
    ELSE 'READY — both anchors present exactly once, step 5 not yet applied.'
  END                                     AS verdict,
  body_md5,
  body_len,
  anchor_declare,
  anchor_update,
  step5_marker,
  column_exists
FROM facts;
