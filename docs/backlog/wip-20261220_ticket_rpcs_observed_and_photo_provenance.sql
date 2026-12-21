-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_ticket_rpcs_observed_and_photo_provenance.sql
--
-- 🟡 NOT APPLIED. Commit 5 of the 2026-12-20 GO.
--
-- APPLY ORDER — this file is LAST of the SQL files. It needs:
--   wip-20261220_violations_observed_at.sql              (observed_at)
--   wip-20261220_violation_observed_at_correction.sql    (the marker)
--   wip-20261220_violation_photos_add_and_hide.sql       (hidden_*, added_*)
-- Applying it first fails loudly on a missing column, which is correct.
--
-- Paired: wip-20261220_ticket_rpcs_observed_and_photo_provenance_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block below into SQL Editor as ONE
-- block, then click Run ONCE. Do NOT click Run on individual
-- statements.
-- ════════════════════════════════════════════════════════════════════
--
-- WHAT HAS TO CHANGE, AND WHY IT IS ONLY THESE TWO FUNCTIONS
-- ──────────────────────────────────────────────────────────
-- Three of the GO's requirements land in SQL rather than in the client:
--
--   1. "Hidden photos are excluded from the driver view, PM view and
--      storage-facility link." Both RPCs filter `removed_at IS NULL`
--      and nothing else, so after Commit 4 a hidden photo would still
--      appear on the property manager's summary and on the public
--      ticket link — the two surfaces where it matters most.
--   2. "Added-later photos show 'Added later by [name] on [date]' on
--      every view, including the storage-facility link." Both RPCs
--      project `id, photo_url` only, so the client has nothing to
--      render it from.
--   3. The observed time on the PM summary. That function enumerates
--      every field explicitly — a deliberate 2026-06-14 lock so price
--      fields cannot leak in via a refactor — so a new column is
--      invisible there until it is named.
--
-- 🔴 THIS PARAGRAPH WAS WRONG, AND IT WAS WRONG ABOUT THE FUNCTION
-- PART 2 PATCHES THREE SCREENS DOWN. It said get_violation_by_view_token
-- needs no change for (3) because it builds its payload with
-- `to_jsonb(v.*)`, so observed_at and observed_at_corrected_at arrive
-- the moment the columns exist. Measured against production on
-- 2026-12-21: it does NOT. The live body uses an EXPLICIT projection. A
-- canary violation with a non-null observed_at, fetched anonymously
-- through this RPC, returned 20 keys and observed_at was not among
-- them; /ticket/view rendered the recorded time alone.
--
-- PART 2 below patches the PHOTO projection and the hidden_at filter.
-- It does not add observed_at, so applying this file as it stands
-- leaves the motorist-facing ticket without the observed time -- the
-- exact ambiguity observedRecordedFull was written to prevent on a
-- Chapter 2308 record. Adding it is one more count-asserted in-place
-- patch, anchored on the violation projection, in the same shape as 2a
-- and 2b. 🔴 DONE 2026-12-21: see block 2c in PART 2 below.
--
-- ── 🔴 WHY THIS FILE REWRITES BODIES IN PLACE INSTEAD OF RE-ISSUING ─
-- The obvious shape is CREATE OR REPLACE with the whole body pasted
-- from the migration tree. That is the shape this project has a
-- standing warning about: migration files are one-time, the tree is not
-- the audit surface, and re-issuing a function from it silently reverts
-- whatever the live body actually is. The build session that wrote this
-- file could not read the live bodies at all — no exec_sql or catalog
-- RPC is exposed — so it cannot know whether the tree still matches.
--
-- So instead: read the LIVE definition with pg_get_functiondef, assert
-- that the exact fragment being changed is present exactly once, patch
-- that fragment, and EXECUTE the result. Everything else in the body
-- carries forward byte-for-byte, whatever it is.
--
-- If the live body has drifted from what these assertions expect, the
-- file RAISES and the transaction rolls back. That is the designed
-- outcome, not a failure: "the fragment is not where I thought" is
-- exactly the fact a blind re-issue would have destroyed. If it raises,
-- capture the live body and hand it back —
--
--   SELECT pg_get_functiondef(oid) FROM pg_proc
--    WHERE pronamespace = 'public'::regnamespace
--      AND proname IN ('get_pm_ticket_summary','get_violation_by_view_token');
--
-- ── WHAT THE PUBLIC LINK WILL AND WILL NOT CARRY ────────────────────
-- added_by_NAME goes onto the public ticket page; added_by_EMAIL never
-- does. The page is handed to the vehicle's owner, and an operator's
-- email address is not part of a Chapter 2308 charges disclosure.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

-- ══════════════════════════════════════════════════════════════════════
-- PART 1 — get_pm_ticket_summary
-- ══════════════════════════════════════════════════════════════════════
DO $part1$
DECLARE
  v_oid      oid := to_regprocedure('public.get_pm_ticket_summary(bigint)');
  v_def      TEXT;
  v_new      TEXT;
  v_secdef_b BOOLEAN; v_secdef_a BOOLEAN;
  v_acl_b    TEXT;    v_acl_a    TEXT;
  v_args_b   TEXT;    v_args_a   TEXT;
  v_hits     INT;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'PART1 FAIL — NOTHING CHANGED: get_pm_ticket_summary(bigint) does not exist';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''),
         pg_get_function_arguments(v_oid), pg_get_functiondef(v_oid)
    INTO v_secdef_b, v_acl_b, v_args_b, v_def
    FROM pg_proc WHERE oid = v_oid;

  -- ── 1a. The photo projection ──────────────────────────────────────
  -- Whitespace-tolerant so ordinary reformatting does not block the
  -- patch, but anchored on all four distinctive tokens so it cannot
  -- match anything else.
  SELECT count(*) INTO v_hits FROM regexp_matches(
    v_def,
    'jsonb_build_object\(\s*''id''\s*,\s*vp\.id\s*,\s*''photo_url''\s*,\s*vp\.photo_url\s*\)',
    'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PART1 FAIL — NOTHING CHANGED: expected exactly ONE photo projection jsonb_build_object(''id'', vp.id, ''photo_url'', vp.photo_url) in the live body, found %. The live body has drifted from what this file expects; capture it (see header) rather than forcing the patch.', v_hits;
  END IF;

  v_new := regexp_replace(
    v_def,
    'jsonb_build_object\(\s*''id''\s*,\s*vp\.id\s*,\s*''photo_url''\s*,\s*vp\.photo_url\s*\)',
    'jsonb_build_object('
      || '''id'', vp.id, '
      || '''photo_url'', vp.photo_url, '
      || '''added_after_submit'', vp.added_after_submit, '
      || '''added_by_name'', vp.added_by_name, '
      || '''added_at'', vp.created_at)',
    '');

  -- ── 1b. The hidden filter ─────────────────────────────────────────
  SELECT count(*) INTO v_hits FROM regexp_matches(
    v_new, 'vp\.removed_at\s+IS\s+NULL', 'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PART1 FAIL — NOTHING CHANGED: expected exactly ONE `vp.removed_at IS NULL` in the live body, found %.', v_hits;
  END IF;
  v_new := regexp_replace(
    v_new, 'vp\.removed_at\s+IS\s+NULL',
    'vp.removed_at IS NULL' || E'\n     AND vp.hidden_at IS NULL', '');

  -- ── 1c. observed_at in the explicit projection ─────────────────────
  SELECT count(*) INTO v_hits FROM regexp_matches(
    v_new, '''created_at''\s*,\s*v_row\.created_at\s*,', 'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PART1 FAIL — NOTHING CHANGED: expected exactly ONE ''created_at'' projection line, found %.', v_hits;
  END IF;
  IF position('observed_at' IN v_new) > 0 THEN
    RAISE EXCEPTION 'PART1 FAIL — NOTHING CHANGED: the live body already mentions observed_at. This file has been applied before, or someone else added it; re-applying would double the projection.';
  END IF;
  v_new := regexp_replace(
    v_new, '''created_at''\s*,\s*v_row\.created_at\s*,',
    '''created_at'', v_row.created_at,'
      || E'\n      ''observed_at'', v_row.observed_at,'
      || E'\n      ''observed_at_corrected_at'', v_row.observed_at_corrected_at,',
    '');

  EXECUTE v_new;

  -- ── 1d. Post-patch parity: only the body may have changed ─────────
  v_oid := to_regprocedure('public.get_pm_ticket_summary(bigint)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'PART1 FAIL: the function vanished after EXECUTE';
  END IF;
  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''),
         pg_get_function_arguments(v_oid)
    INTO v_secdef_a, v_acl_a, v_args_a
    FROM pg_proc WHERE oid = v_oid;

  IF v_secdef_b IS DISTINCT FROM v_secdef_a THEN
    RAISE EXCEPTION 'PART1 FAIL: prosecdef changed % -> %', v_secdef_b, v_secdef_a;
  END IF;
  IF v_acl_b IS DISTINCT FROM v_acl_a THEN
    RAISE EXCEPTION 'PART1 FAIL: grants changed % -> %', v_acl_b, v_acl_a;
  END IF;
  IF v_args_b IS DISTINCT FROM v_args_a THEN
    RAISE EXCEPTION 'PART1 FAIL: signature changed % -> %', v_args_b, v_args_a;
  END IF;

  RAISE NOTICE 'PART1 ok — get_pm_ticket_summary patched in place; signature, DEFINER flag and grants unchanged';
END $part1$;


-- ══════════════════════════════════════════════════════════════════════
-- PART 2 — get_violation_by_view_token
-- ══════════════════════════════════════════════════════════════════════
DO $part2$
DECLARE
  v_oid      oid := to_regprocedure('public.get_violation_by_view_token(text)');
  v_def      TEXT;
  v_new      TEXT;
  v_secdef_b BOOLEAN; v_secdef_a BOOLEAN;
  v_acl_b    TEXT;    v_acl_a    TEXT;
  v_hits     INT;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'PART2 FAIL — NOTHING CHANGED: get_violation_by_view_token(text) does not exist';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''),
         pg_get_functiondef(v_oid)
    INTO v_secdef_b, v_acl_b, v_def
    FROM pg_proc WHERE oid = v_oid;

  -- 🔴 anon MUST keep EXECUTE here — this is the public capability URL.
  -- Asserted before and after, because a lost grant turns every live
  -- ticket link into "not found" with no error anywhere.
  IF v_acl_b !~ 'anon=' THEN
    RAISE EXCEPTION 'PART2 FAIL — NOTHING CHANGED: anon has no EXECUTE on get_violation_by_view_token (acl %). Every public ticket link is already broken; fix that before patching the body.', v_acl_b;
  END IF;

  -- ── 2a. The photo projection (unqualified columns here) ───────────
  SELECT count(*) INTO v_hits FROM regexp_matches(
    v_def,
    'jsonb_build_object\(\s*''id''\s*,\s*id\s*,\s*''photo_url''\s*,\s*photo_url\s*\)',
    'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PART2 FAIL — NOTHING CHANGED: expected exactly ONE photo projection jsonb_build_object(''id'', id, ''photo_url'', photo_url), found %. Capture the live body (see header) rather than forcing the patch.', v_hits;
  END IF;

  v_new := regexp_replace(
    v_def,
    'jsonb_build_object\(\s*''id''\s*,\s*id\s*,\s*''photo_url''\s*,\s*photo_url\s*\)',
    'jsonb_build_object('
      || '''id'', id, '
      || '''photo_url'', photo_url, '
      || '''added_after_submit'', added_after_submit, '
      || '''added_by_name'', added_by_name, '
      || '''added_at'', created_at)',
    '');

  -- ── 2b. The hidden filter ─────────────────────────────────────────
  -- No lookbehind: this body qualifies nothing, and the count check
  -- below is the real guard. A pattern that needs lookbehind to be
  -- correct is a pattern that is matching too much.
  SELECT count(*) INTO v_hits FROM regexp_matches(
    v_new, '\mremoved_at\s+IS\s+NULL', 'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PART2 FAIL — NOTHING CHANGED: expected exactly ONE `removed_at IS NULL`, found %.', v_hits;
  END IF;
  v_new := regexp_replace(
    v_new, '\mremoved_at\s+IS\s+NULL',
    'removed_at IS NULL' || E'\n     AND hidden_at IS NULL', '');

  -- ── 2c. observed_at in the explicit violation projection ──────────
  -- 🔴 ADDED 2026-12-21, after measuring production. The header of this
  -- file used to say this function needed no change for observed_at
  -- because it builds its payload with to_jsonb(v.*). It does not: a
  -- canary with a non-null observed_at, fetched anonymously through this
  -- RPC, came back with 20 keys and observed_at was not one of them, and
  -- /ticket/view rendered the recorded time alone. Without this block,
  -- applying the file left the motorist-facing citation -- a Chapter
  -- 2308 record -- without the observed time, which is the exact
  -- ambiguity observedRecordedFull exists to prevent.
  --
  -- Anchored on the 'plate' projection rather than 'created_at',
  -- because 2a has already inserted an 'added_at', created_at pair into
  -- v_new and a created_at anchor would then be ambiguous. The capture
  -- group carries whatever qualifier the live body uses (this body
  -- qualifies nothing, but the patch does not depend on that), and the
  -- count check refuses rather than guessing if the shape is not what
  -- this file expects.
  IF position('observed_at' IN v_new) > 0 THEN
    RAISE EXCEPTION 'PART2 FAIL — NOTHING CHANGED: the live body already mentions observed_at. This file has been applied before, or someone else added it; re-applying would double the projection.';
  END IF;
  SELECT count(*) INTO v_hits FROM regexp_matches(
    v_new, '''plate''\s*,\s*((?:[A-Za-z_][A-Za-z0-9_]*\.)?)plate\s*,', 'g');
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'PART2 FAIL — NOTHING CHANGED: expected exactly ONE ''plate'' projection line to anchor observed_at on, found %. Capture the live body (see header) rather than forcing the patch.', v_hits;
  END IF;
  v_new := regexp_replace(
    v_new,
    '''plate''\s*,\s*((?:[A-Za-z_][A-Za-z0-9_]*\.)?)plate\s*,',
    '''plate'', \1plate,' || chr(10) || '      ''observed_at'', \1observed_at,',
    '');
  -- 🔴 chr(10), NOT E'\n'. A backreference inside an E'' string is read
  -- as an OCTAL ESCAPE: E'\1' is character U+0001, not \1, so the
  -- replacement carried an invisible control character into the function
  -- body and the EXECUTE died with `syntax error at or near ""` -- an
  -- error naming nothing, because the offending character does not
  -- print. Caught on a throwaway Postgres before this file went near
  -- production. 2a / 2b / 1c use E'\n' safely because none of them has a
  -- backreference in the replacement.

  -- 🔴 NOT observed_at_corrected_at. get_pm_ticket_summary carries it
  -- (PART 1, 1c) because /ticket/pm renders a "(corrected)" marker. The
  -- public page renders no such marker, so sending the field would
  -- change nothing. Whether a motorist's copy should say that the
  -- observed time was corrected is a product decision, not a safe
  -- default: filed for Jose, one more key plus a page change.

  EXECUTE v_new;

  v_oid := to_regprocedure('public.get_violation_by_view_token(text)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'PART2 FAIL: the function vanished after EXECUTE';
  END IF;
  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), '')
    INTO v_secdef_a, v_acl_a FROM pg_proc WHERE oid = v_oid;

  IF v_secdef_b IS DISTINCT FROM v_secdef_a THEN
    RAISE EXCEPTION 'PART2 FAIL: prosecdef changed % -> %', v_secdef_b, v_secdef_a;
  END IF;
  IF v_acl_b IS DISTINCT FROM v_acl_a THEN
    RAISE EXCEPTION 'PART2 FAIL: grants changed % -> %. anon losing EXECUTE here breaks every live ticket link.', v_acl_b, v_acl_a;
  END IF;

  RAISE NOTICE 'PART2 ok — get_violation_by_view_token patched in place; anon EXECUTE preserved';
END $part2$;

COMMIT;
