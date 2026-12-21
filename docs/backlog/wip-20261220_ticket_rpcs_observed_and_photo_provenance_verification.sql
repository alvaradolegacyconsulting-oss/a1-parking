-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_ticket_rpcs_observed_and_photo_provenance_verification.sql
--
-- Paired with wip-20261220_ticket_rpcs_observed_and_photo_provenance.sql
-- (step 5). Read-only except for one probe row that is rolled back.
--
-- 🔴 THIS FILE DID NOT EXIST UNTIL 2026-12-21. Step 5 was the only
-- migration in the Dec-20 set with no verification of its own, and the
-- cost of that showed up twice on the same day:
--
--   1. The checks that belong here were written into step 4's
--      verification as P6, where they could not pass -- step 5 is what
--      re-issues the two bodies P6 reads. Jose applied step 4, P6 failed,
--      and because the SQL Editor sends a paste as ONE statement, the
--      failure ABORTED the paste: step 4's own P7 and PASS row never ran.
--      P6 now lives here as T3.
--   2. Nothing called get_violation_by_view_token. The file's header
--      asserted that observed_at would arrive automatically through
--      to_jsonb(v.*); the live body uses an explicit projection and the
--      field never arrived at all. Every structural gate would have
--      passed while the motorist-facing citation showed no observed
--      time. T-EXEC is the answer to that: it CALLS the function.
--
-- Run AFTER the migration. Paste whole, Run once. The last statement
-- returns one PASS row; any failed gate raises and nothing after it
-- runs, so silence means the file did not run rather than that it passed.
--
-- ── WHAT THIS FILE CAN AND CANNOT PROVE ─────────────────────────────
--   • get_violation_by_view_token CAN be executed here: it is SECURITY
--     DEFINER and gates on the token alone, with no reference to the
--     caller's role, so the Editor's lack of a JWT does not matter.
--     That is why T-EXEC exists and why it is the gate that counts.
--   • get_pm_ticket_summary CANNOT be executed here -- it resolves the
--     caller's role, and the Editor carries no JWT. Its payload is
--     covered by `npm run verify:photoaddhide`, which signs in as a real
--     manager. 🔴 Treat this file as half the verification.
-- ══════════════════════════════════════════════════════════════════════

-- ── T0 — both functions exist, DEFINER, grants intact ───────────────
DO $t0$
DECLARE
  v_pm   oid := to_regprocedure('public.get_pm_ticket_summary(bigint)');
  v_vt   oid := to_regprocedure('public.get_violation_by_view_token(text)');
  v_sd   BOOLEAN;
  v_acl  TEXT;
BEGIN
  IF v_pm IS NULL THEN
    RAISE EXCEPTION 'VQ.T0: get_pm_ticket_summary(bigint) does not exist with that exact signature';
  END IF;
  IF v_vt IS NULL THEN
    RAISE EXCEPTION 'VQ.T0: get_violation_by_view_token(text) does not exist with that exact signature';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), '')
    INTO v_sd, v_acl FROM pg_proc WHERE oid = v_vt;
  IF NOT v_sd THEN
    RAISE EXCEPTION 'VQ.T0: get_violation_by_view_token is INVOKER. It must be DEFINER -- an anonymous motorist has no rights on violations at all, so as INVOKER every public ticket link returns nothing.';
  END IF;
  -- 🔴 anon MUST keep EXECUTE. This is the public capability URL; a lost
  -- grant turns every live ticket link into "not found" with no error
  -- anywhere in the logs.
  IF v_acl !~ 'anon=' THEN
    RAISE EXCEPTION 'VQ.T0: anon has NO EXECUTE on get_violation_by_view_token (acl %). Every ticket link printed on a windshield is dead.', v_acl;
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), '')
    INTO v_sd, v_acl FROM pg_proc WHERE oid = v_pm;
  IF NOT v_sd THEN
    RAISE EXCEPTION 'VQ.T0: get_pm_ticket_summary is INVOKER, must be DEFINER';
  END IF;
  IF v_acl ~ 'anon=' THEN
    RAISE EXCEPTION 'VQ.T0: 🔴 anon has EXECUTE on get_pm_ticket_summary (acl %). That is the MANAGER ticket, reached by violation id rather than by an unguessable token -- anon execution makes every ticket in the system enumerable.', v_acl;
  END IF;
END $t0$;


-- ── T1 — photo provenance is projected by both readers ──────────────
DO $t1$
DECLARE
  r RECORD;
  v_checked INT := 0;
BEGIN
  FOR r IN
    SELECT proname, regexp_replace(prosrc, '--[^\n]*', '', 'g') AS src
      FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('get_pm_ticket_summary', 'get_violation_by_view_token')
  LOOP
    v_checked := v_checked + 1;
    IF position('added_after_submit' IN r.src) = 0 THEN
      RAISE EXCEPTION 'VQ.T1: % does not project added_after_submit. "Added later" is the whole point of the provenance work -- a photo attached after the motorist was ticketed must be visibly distinguishable from the ones that were on the citation.', r.proname;
    END IF;
    IF position('added_by_name' IN r.src) = 0 THEN
      RAISE EXCEPTION 'VQ.T1: % does not project added_by_name', r.proname;
    END IF;
    -- 🔴 NAME, never email. These payloads are rendered to a motorist.
    IF position('added_by_email' IN r.src) > 0 THEN
      RAISE EXCEPTION 'VQ.T1: 🔴 % projects added_by_email. The public ticket link and the PM ticket both render this payload; a staff email address must never be on a document handed to the public.', r.proname;
    END IF;
  END LOOP;

  IF v_checked <> 2 THEN
    RAISE EXCEPTION 'VQ.T1: examined % of the 2 expected readers. One of get_pm_ticket_summary / get_violation_by_view_token does not exist, and a reader that is missing cannot be checked.', v_checked;
  END IF;
END $t1$;


-- ── T2 — observed_at is projected by both readers ───────────────────
-- 🔴 This is the gate whose absence let the gap ship. Asserted on BOTH,
-- separately, because the two were patched by different blocks of the
-- migration (PART 1 1c, PART 2 2c) and only one of them existed before
-- 2026-12-21.
DO $t2$
DECLARE
  v_pm TEXT;
  v_vt TEXT;
BEGIN
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_pm
    FROM pg_proc WHERE oid = to_regprocedure('public.get_pm_ticket_summary(bigint)');
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_vt
    FROM pg_proc WHERE oid = to_regprocedure('public.get_violation_by_view_token(text)');

  IF v_pm !~ '''observed_at''' THEN
    RAISE EXCEPTION 'VQ.T2: get_pm_ticket_summary does not project ''observed_at''. PART 1 block 1c did not apply.';
  END IF;
  IF v_pm !~ '''observed_at_corrected_at''' THEN
    RAISE EXCEPTION 'VQ.T2: get_pm_ticket_summary does not project ''observed_at_corrected_at''. /ticket/pm renders a "(corrected)" marker from it; without the field the marker silently never appears and a corrected time reads as an original one.';
  END IF;
  IF v_vt !~ '''observed_at''' THEN
    RAISE EXCEPTION 'VQ.T2: 🔴 get_violation_by_view_token does not project ''observed_at''. This is the exact defect measured on 2026-12-21: the public ticket rendered "Recorded ..." alone while the column held a value. PART 2 block 2c did not apply.';
  END IF;

  -- 🔴 ABSENCE IS THE CORRECT SHAPE HERE, and it is stated rather than
  -- asserted. The public page renders no "(corrected)" marker, so the
  -- field would change nothing; whether a motorist's copy should say the
  -- observed time was corrected is Jose's decision, not a default. If it
  -- is added later this NOTICE changes and no gate has to be rewritten.
  IF v_vt ~ '''observed_at_corrected_at''' THEN
    RAISE NOTICE 'VQ.T2 note — get_violation_by_view_token NOW projects observed_at_corrected_at. That is a product change: check that /ticket/view actually renders it, or it is a field nobody reads.';
  ELSE
    RAISE NOTICE 'VQ.T2 ok — observed_at on both readers; observed_at_corrected_at on the PM reader only, which is the intended shape (the public page renders no corrected marker).';
  END IF;
END $t2$;


-- ── T3 — both readers filter removed_at AND hidden_at ───────────────
-- MOVED HERE from the step 4 verification, where it was filed as P6 and
-- could not pass: step 5 is the file that adds the hidden_at filter.
-- A reader that filters only removed_at shows photos a company admin
-- deliberately hid -- which makes "hide" a no-op on the two surfaces
-- that matter most.
DO $t3$
DECLARE
  r RECORD;
  v_checked INT := 0;
BEGIN
  FOR r IN
    SELECT proname, regexp_replace(prosrc, '--[^\n]*', '', 'g') AS src
      FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname IN ('get_pm_ticket_summary', 'get_violation_by_view_token')
  LOOP
    IF position('violation_photos' IN r.src) = 0 THEN
      RAISE EXCEPTION 'VQ.T3: % no longer reads violation_photos at all. Read the body before trusting this gate -- a reader that stopped reading cannot be checked for how it filters.', r.proname;
    END IF;
    v_checked := v_checked + 1;
    IF r.src !~ '\mremoved_at\s+IS\s+NULL' THEN
      RAISE EXCEPTION 'VQ.T3: % reads violation_photos without filtering removed_at', r.proname;
    END IF;
    IF r.src !~ '\mhidden_at\s+IS\s+NULL' THEN
      RAISE EXCEPTION 'VQ.T3: 🔴 % reads violation_photos but does NOT filter hidden_at. A photo a company admin hid is still being shown there.', r.proname;
    END IF;
  END LOOP;

  IF v_checked <> 2 THEN
    RAISE EXCEPTION 'VQ.T3: examined % of the 2 expected readers, so one of them was not measured at all.', v_checked;
  END IF;
END $t3$;


-- ── T-EXEC — CALL the public reader and read observed_at back ───────
-- 🔴 THE GATE THAT WOULD HAVE CAUGHT THE ORIGINAL DEFECT. Every gate
-- above reads source text. Source text is what said this field arrived
-- automatically. This one writes a confirmed canary with a known
-- observed_at, calls get_violation_by_view_token the way an anonymous
-- motorist does, and asserts the value comes back.
--
-- 🔴 PROBE HYGIENE. The probe is written against ONE NAMED property --
-- 'Test Legacy Property' on Test-LEGACY -- and rolled back. There is no
-- fallback to "some other non-production property": that fallback is
-- what made an earlier run pick a DEACTIVATED property and die on a
-- 23514 from the dead-property guard, which says nothing about the
-- subject of the gate.
BEGIN;

DO $tx$
DECLARE
  c_company  CONSTANT TEXT := 'Test-LEGACY';
  c_name     CONSTANT TEXT := 'Test Legacy Property';
  v_property TEXT;
  v_active   BOOLEAN;
  v_env      TEXT;
  v_token    TEXT := repeat('t', 64);
  v_observed TIMESTAMPTZ := date_trunc('second', now() - INTERVAL '3 hours');
  v_id       BIGINT;
  v_payload  JSONB;
  v_violation JSONB;
  v_got      TEXT;
BEGIN
  SELECT p.name, p.is_active, c.company_env
    INTO v_property, v_active, v_env
    FROM public.properties p
    JOIN public.companies c ON lower(trim(c.name)) = lower(trim(p.company))
   WHERE lower(trim(p.company)) = lower(trim(c_company))
     AND lower(trim(p.name))    = lower(trim(c_name));

  IF v_property IS NULL THEN
    RAISE EXCEPTION 'VQ.T-EXEC SETUP FAILED — NOTHING VERIFIED: no property named "%" on company "%".', c_name, c_company;
  END IF;
  IF v_env IS DISTINCT FROM 'test' THEN
    RAISE EXCEPTION 'VQ.T-EXEC SETUP FAILED — NOTHING VERIFIED: company "%" has company_env = %, expected test. A probe row is written against a test tenant or it is not written.', c_company, COALESCE(v_env, 'NULL');
  END IF;
  IF NOT COALESCE(v_active, false) THEN
    RAISE EXCEPTION 'VQ.T-EXEC SETUP FAILED — NOTHING VERIFIED: property "%" is deactivated. The dead-property guard would refuse the probe with 23514, which says nothing about the payload.', v_property;
  END IF;
  IF NOT public.property_is_enforceable(v_property) THEN
    RAISE EXCEPTION 'VQ.T-EXEC SETUP FAILED — NOTHING VERIFIED: property_is_enforceable(%) is false although is_active is true. Read that function before changing anything here.', v_property;
  END IF;

  BEGIN
    INSERT INTO public.violations
      (plate, violation_type, property, is_confirmed, observed_at,
       view_token, view_token_expires_at)
    VALUES
      ('ZZTICKETPROBE', 'No Permit', v_property, true, v_observed,
       v_token, now() + INTERVAL '1 hour')
    RETURNING id INTO v_id;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'VQ.T-EXEC: the probe INSERT at "%" was refused — sqlstate %, message: %. If that message does not mention the ticket payload, ANOTHER trigger on public.violations refused the row and this gate has measured NOTHING.', v_property, SQLSTATE, SQLERRM;
  END;

  v_payload := public.get_violation_by_view_token(v_token);
  IF v_payload IS NULL THEN
    RAISE EXCEPTION 'VQ.T-EXEC: get_violation_by_view_token returned NULL for the probe token. Nothing about observed_at is verified.';
  END IF;
  IF v_payload ? 'error' THEN
    RAISE EXCEPTION 'VQ.T-EXEC: the RPC refused the probe token with %. The gate could not reach the payload, so observed_at is UNMEASURED -- it is not absent, it is unknown.', v_payload ->> 'error';
  END IF;

  v_violation := v_payload -> 'violation';
  IF v_violation IS NULL THEN
    RAISE EXCEPTION 'VQ.T-EXEC: the payload has no "violation" key at all. Keys present: %', (SELECT string_agg(k, ', ') FROM jsonb_object_keys(v_payload) k);
  END IF;

  -- 🔴 The key must be PRESENT, not merely non-null. An absent key and a
  -- NULL value both read as NULL through ->>, and they are different
  -- faults: absent means the projection never named the column (the
  -- 2026-12-21 defect), NULL means it did and the row had no value.
  IF NOT (v_violation ? 'observed_at') THEN
    RAISE EXCEPTION 'VQ.T-EXEC: 🔴 the payload has NO observed_at KEY. The projection does not name the column -- this is the defect measured on 2026-12-21, where the public ticket rendered "Recorded ..." alone while the column held a value. Keys returned (%): %', (SELECT count(*) FROM jsonb_object_keys(v_violation) k), (SELECT string_agg(k, ', ' ORDER BY k) FROM jsonb_object_keys(v_violation) k);
  END IF;

  v_got := v_violation ->> 'observed_at';
  IF v_got IS NULL THEN
    RAISE EXCEPTION 'VQ.T-EXEC: observed_at is present as a key but came back NULL, although the probe row was written with %. Something between the column and the payload dropped the value.', v_observed;
  END IF;
  IF v_got::TIMESTAMPTZ IS DISTINCT FROM v_observed THEN
    RAISE EXCEPTION 'VQ.T-EXEC: observed_at came back as % but the probe stored %. The payload is carrying a different instant than the column.', v_got, v_observed;
  END IF;

  RAISE NOTICE 'VQ.T-EXEC ok — the public reader returned observed_at = % on probe violation % (% keys in the violation payload)', v_got, v_id, (SELECT count(*) FROM jsonb_object_keys(v_violation) k);
END $tx$;

ROLLBACK;


-- ── T4 — post-rollback: the probe is gone ───────────────────────────
-- Runs OUTSIDE the transaction above, so it reads committed state.
DO $t4$
DECLARE
  v_left INT;
BEGIN
  SELECT count(*) INTO v_left
    FROM public.violations WHERE plate = 'ZZTICKETPROBE';
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'VQ.T4: % probe rows survived the rollback. A confirmed violation with a live view token is a REACHABLE PUBLIC TICKET -- delete them now: DELETE FROM public.violations WHERE plate = ''ZZTICKETPROBE'' RETURNING id;', v_left;
  END IF;
END $t4$;


-- ── PASS ─────────────────────────────────────────────────────────────
SELECT
  'PASS'::TEXT                              AS status,
  'ticket RPCs — observed_at + photo provenance'::TEXT AS subject,
  ARRAY['T0_both_exist_definer_grants',
        'T1_photo_provenance_projected_name_not_email',
        'T2_observed_at_projected_by_both',
        'T3_both_filter_removed_and_hidden',
        'T-EXEC_public_reader_returns_observed_at',
        'T4_probe_gone'] AS gates_verified,
  'was P6 in the step 4 file; moved here 2026-12-21 (T3)'::TEXT AS moved_note,
  'the PM reader needs a JWT: npm run verify:photoaddhide is the other half'::TEXT AS see_also,
  now()                                     AS verified_at;
