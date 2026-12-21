-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 4b — project the correction view into the two ticket
-- readers
--
-- ONE-TIME. 🔴 PATCHES TWO LIVE FUNCTION BODIES. Run
-- wip-partb_step4b_ticket_readers_preflight.sql first and compare
-- body_md5 against your backup of each function. Requires steps 1 and 4a.
--
-- It reads each live body with pg_get_functiondef, inserts ONE key after
-- the 'observed_at' projection, and re-executes the result. Every
-- attribute the function has -- SECURITY DEFINER, SET search_path,
-- parameter defaults -- comes along inside functiondef, and grants
-- survive because CREATE OR REPLACE keeps the same oid.
--
-- 🔴 BOTH FUNCTIONS MUST BE IN THE SAME STATE. The patch runs inside one
-- DO block, so if either is already patched the block raises and Postgres
-- rolls back the whole statement -- including a patch it had just applied
-- to the other one. Measured on a fixture, not reasoned about: with the
-- PM summary already patched, the public reader was patched, the block
-- then raised on the PM summary, and the public reader came back
-- unpatched.
--
-- That is the safe behaviour for a double apply (nothing changes), but it
-- means step 4b cannot repair a MIXED state. The pre-flight reports a
-- verdict per function precisely so a mixed state is visible before
-- anything is applied. If you see one READY and one ALREADY_APPLIED,
-- stop and report it rather than hand-patching the odd one out.
--
-- 🔴 REFUSES RATHER THAN GUESSING. Each block asserts the key is absent
-- and the anchor appears EXACTLY ONCE before it changes anything, and
-- raises with NOTHING CHANGED otherwise. A patch that lands in the wrong
-- projection of a motorist-facing reader is worse than one that does not
-- land at all.
-- ══════════════════════════════════════════════════════════════════════

-- ── Both readers, same patch, one block each ────────────────────────
DO $patch$
DECLARE
  r        RECORD;
  v_def    TEXT;
  v_new    TEXT;
  v_hits   INT;
  v_done   INT := 0;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('public.get_violation_by_view_token(text)', 'public ticket (motorist)'),
      ('public.get_pm_ticket_summary(bigint)',     'PM ticket summary')
    ) AS t(sig, label)
  LOOP
    IF to_regprocedure(r.sig) IS NULL THEN
      RAISE EXCEPTION 'STEP 4b FAIL — NOTHING CHANGED: % (%) does not exist. Run the pre-flight.', r.sig, r.label;
    END IF;

    v_def := pg_get_functiondef(to_regprocedure(r.sig));

    IF position('violation_correction_public_view' IN v_def) > 0
       OR position('corrections_view' IN v_def) > 0 THEN
      RAISE EXCEPTION 'STEP 4b FAIL — NOTHING CHANGED: % (%) already projects the correction view. Applying twice would add the key twice.', r.sig, r.label;
    END IF;

    -- The anchor. observed_at was added to BOTH readers by the Dec 20
    -- batch's step 5, so exactly one occurrence is expected in each.
    SELECT count(*) INTO v_hits
      FROM regexp_matches(v_def, '''observed_at''\s*,\s*((?:[A-Za-z_][A-Za-z0-9_]*\.)?)observed_at\s*,', 'g');
    IF v_hits <> 1 THEN
      RAISE EXCEPTION 'STEP 4b FAIL — NOTHING CHANGED: % (%) has % ''observed_at'' projection(s) to anchor on, expected exactly 1. 0 means the Dec 20 step 5 was never applied here or the body drifted; more than 1 means the patch cannot tell which projection to extend.', r.sig, r.label, v_hits;
    END IF;

    -- 🔴 chr(10) FOR THE NEWLINE, AND \1 LEFT AS A BACKREFERENCE IN A
    -- PLAIN STRING. An E'' literal would read \1 as an OCTAL ESCAPE --
    -- E'\1' is character U+0001, not a backreference -- which injects an
    -- invisible control character and kills the EXECUTE with a syntax
    -- error that names nothing. This project has already paid for that
    -- once, on 2026-12-21.
    --
    -- \1 carries the row prefix from the anchor, so a body that writes
    -- `v_row.observed_at` gets `v_row.id` and one that writes a bare
    -- `observed_at` gets a bare `id`.
    v_new := regexp_replace(
      v_def,
      '''observed_at''\s*,\s*((?:[A-Za-z_][A-Za-z0-9_]*\.)?)observed_at\s*,',
      '''observed_at'', \1observed_at,' || chr(10) ||
      '      ''corrections_view'', public.violation_correction_public_view(\1id),',
      ''
    );

    IF v_new = v_def THEN
      RAISE EXCEPTION 'STEP 4b FAIL — NOTHING CHANGED: the replacement produced an identical body for % (%). The anchor matched a count but not a replace, which should be impossible -- stop and look.', r.sig, r.label;
    END IF;

    EXECUTE v_new;
    v_done := v_done + 1;
    RAISE NOTICE 'STEP 4b — patched % (%)', r.sig, r.label;
  END LOOP;

  IF v_done <> 2 THEN
    RAISE EXCEPTION 'STEP 4b FAIL: patched % function(s), expected 2.', v_done;
  END IF;
  RAISE NOTICE 'STEP 4b ok — both readers now project corrections_view';
END $patch$;
