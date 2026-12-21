-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_photos_add_and_hide_verification.sql
--
-- Paired with wip-20261220_violation_photos_add_and_hide.sql. Read-only.
-- Paste whole, Run once; the last statement returns one PASS row.
--
-- Behavioural half: `npm run verify:photoaddhide` (real sessions — a
-- driver at 23h and at 25h, another driver, a voided violation, a
-- non-CA hiding, and a hidden photo's absence from the PM view and the
-- public link).
-- ══════════════════════════════════════════════════════════════════════

-- ── P1 — the six columns, with the right nullability ────────────────
DO $p1$
DECLARE
  r RECORD;
  v_seen INT := 0;
BEGIN
  FOR r IN
    SELECT attname, format_type(atttypid, atttypmod) AS t, attnotnull
      FROM pg_attribute
     WHERE attrelid = 'public.violation_photos'::regclass
       AND attname IN ('added_by_email','added_by_name','added_after_submit',
                       'hidden_at','hidden_by','hidden_reason')
       AND attnum > 0 AND NOT attisdropped
  LOOP
    v_seen := v_seen + 1;
    IF r.attname = 'added_after_submit' THEN
      IF r.t <> 'boolean' THEN
        RAISE EXCEPTION 'VQ.P1: added_after_submit is %, expected boolean', r.t;
      END IF;
      IF NOT r.attnotnull THEN
        RAISE EXCEPTION 'VQ.P1: added_after_submit is nullable. A three-valued "was this added later" is a marker nobody can render — it must be TRUE or FALSE on every row.';
      END IF;
    ELSIF r.attname = 'hidden_at' THEN
      IF r.t <> 'timestamp with time zone' THEN
        RAISE EXCEPTION 'VQ.P1: hidden_at is %, expected timestamp with time zone', r.t;
      END IF;
      IF r.attnotnull THEN
        RAISE EXCEPTION 'VQ.P1: hidden_at is NOT NULL — nothing could be visible';
      END IF;
    ELSIF r.attnotnull THEN
      RAISE EXCEPTION 'VQ.P1: % is NOT NULL; it must be nullable (pre-existing rows have no value and NULL is the honest one)', r.attname;
    END IF;
  END LOOP;

  IF v_seen <> 6 THEN
    RAISE EXCEPTION 'VQ.P1: found % of the 6 new columns on violation_photos — the migration applied partially', v_seen;
  END IF;
END $p1$;


-- ── P2 — nothing was backfilled wrong ───────────────────────────────
-- 1,777 rows on the night this was written, all of them original
-- uploads. added_after_submit must be FALSE on every one, and the
-- added_by_* pair must be NULL: the uploader was not recorded then.
DO $p2$
DECLARE
  v_total    INT;
  v_after    INT;
  v_attrib   INT;
  v_hidden   INT;
BEGIN
  SELECT count(*) INTO v_total FROM public.violation_photos
   WHERE created_at < DATE '2026-12-20';
  IF v_total = 0 THEN
    RAISE EXCEPTION 'VQ.P2: no photo rows older than 2026-12-20 found. There were 1,777 when this was written — this gate is measuring the wrong thing, so nothing is verified.';
  END IF;

  SELECT count(*) INTO v_after FROM public.violation_photos
   WHERE created_at < DATE '2026-12-20' AND added_after_submit;
  IF v_after <> 0 THEN
    RAISE EXCEPTION 'VQ.P2: % of % pre-existing photos are marked added_after_submit. They were all attached in the create flow — the only add path that existed.', v_after, v_total;
  END IF;

  SELECT count(*) INTO v_attrib FROM public.violation_photos
   WHERE created_at < DATE '2026-12-20' AND added_by_email IS NOT NULL;
  IF v_attrib <> 0 THEN
    RAISE EXCEPTION 'VQ.P2: % pre-existing photos carry an added_by_email. Nobody recorded the uploader then; a backfill from violations.driver_name would be a guess dressed as a fact.', v_attrib;
  END IF;

  SELECT count(*) INTO v_hidden FROM public.violation_photos WHERE hidden_at IS NOT NULL;
  RAISE NOTICE 'VQ.P2 ok — % pre-existing photos, none attributed, none marked added-later; % hidden overall', v_total, v_hidden;
END $p2$;


-- ── P3 — the three RPCs: DEFINER, grants, role sets ─────────────────
DO $p3$
DECLARE
  r RECORD;
  v_src TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.add_violation_photo(bigint, text)'),
    ('public.hide_violation_photo(bigint, text)'),
    ('public.unhide_violation_photo(bigint)')
  ) AS t(sig)
  LOOP
    DECLARE
      v_oid oid := to_regprocedure(r.sig);
      v_secdef BOOLEAN;
      v_acl TEXT;
    BEGIN
      IF v_oid IS NULL THEN
        RAISE EXCEPTION 'VQ.P3: % does not exist with that exact signature', r.sig;
      END IF;
      SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), '')
        INTO v_secdef, v_acl FROM pg_proc WHERE oid = v_oid;
      IF NOT v_secdef THEN
        RAISE EXCEPTION 'VQ.P3: % is INVOKER, must be DEFINER', r.sig;
      END IF;
      IF v_acl ~ '(^|,)\s*=' OR v_acl ~ 'anon=' THEN
        RAISE EXCEPTION 'VQ.P3: % is executable by PUBLIC or anon (%)', r.sig, v_acl;
      END IF;
      IF v_acl !~ 'authenticated=' THEN
        RAISE EXCEPTION 'VQ.P3: % has no EXECUTE for authenticated (%)', r.sig, v_acl;
      END IF;
    END;
  END LOOP;

  -- hide / unhide are CA-only. A driver in either list defeats the
  -- reason this is a hide rather than a delete.
  FOREACH v_src IN ARRAY ARRAY['public.hide_violation_photo(bigint, text)',
                               'public.unhide_violation_photo(bigint)']
  LOOP
    DECLARE v_body TEXT;
    BEGIN
      SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_body
        FROM pg_proc WHERE oid = to_regprocedure(v_src);
      IF v_body !~ 'NOT IN\s*\(\s*''company_admin''\s*,\s*''admin''\s*\)' THEN
        RAISE EXCEPTION 'VQ.P3: %''s role gate is not the exact set (company_admin, admin). A driver who can hide evidence they produced is what this design exists to prevent.', v_src;
      END IF;
    END;
  END LOOP;
END $p3$;


-- ── P4 — add_violation_photo's own rules are still in the body ──────
DO $p4$
DECLARE
  v_src TEXT;
BEGIN
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_src
    FROM pg_proc WHERE oid = to_regprocedure('public.add_violation_photo(bigint, text)');

  IF position('driver_window_closed' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.P4: the 24-hour driver window is gone';
  END IF;
  -- The window must key on created_at, NOT observed_at. A driver sets
  -- observed_at, so keying on it would let them extend their own window.
  IF v_src !~ 'v_row\.created_at\s*\+\s*c_driver_window' THEN
    RAISE EXCEPTION 'VQ.P4: 🔴 the driver window no longer keys on created_at + the window interval. If it keys on observed_at, a driver can extend their own window by backdating the observation.';
  END IF;
  IF position('observed_at' IN v_src) > 0 THEN
    RAISE EXCEPTION 'VQ.P4: 🔴 add_violation_photo mentions observed_at. The driver controls that value; the add window must be measured from the recorded time only.';
  END IF;
  IF position('not_the_issuing_driver' IN v_src) = 0
     OR position('issuing_driver_unknown' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.P4: the issuing-driver check is incomplete. Both branches are needed — without issuing_driver_unknown, two NULL names compare EQUAL and any unnamed driver can add to any unnamed violation.';
  END IF;
  IF position('''voided''' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.P4: voided violations are no longer refused';
  END IF;
  -- Deliberately permitted; assert it stays permitted.
  IF position('tow_ticket_generated' IN v_src) > 0 THEN
    RAISE EXCEPTION 'VQ.P4: add_violation_photo now consults tow_ticket_generated. Adding after a tow ticket is ALLOWED by ruling — a tow is exactly when more evidence turns up.';
  END IF;
END $p4$;


-- ── P5 — a direct write would be detectable, and is counted ─────────
-- The 2026-05-16 UPDATE policies on violation_photos gate rows, not
-- columns, so a manager or driver CAN write hidden_at via PostgREST.
-- That is a known, filed gap. What must stay true is that such a write
-- is VISIBLE: every hidden photo should have a matching audit row.
DO $p5$
DECLARE
  v_hidden   INT;
  v_audited  INT;
BEGIN
  SELECT count(*) INTO v_hidden FROM public.violation_photos WHERE hidden_at IS NOT NULL;
  SELECT count(DISTINCT record_id) INTO v_audited
    FROM public.audit_logs
   WHERE table_name = 'violation_photos' AND action = 'VIOLATION_PHOTO_HIDDEN';

  IF v_hidden > v_audited THEN
    RAISE EXCEPTION 'VQ.P5: % photos are hidden but only % have a VIOLATION_PHOTO_HIDDEN audit row. The difference was written WITHOUT the RPC — a direct PostgREST UPDATE through the row-level policies. Find them: SELECT id, violation_id, hidden_by, hidden_at FROM violation_photos WHERE hidden_at IS NOT NULL AND id::TEXT NOT IN (SELECT record_id FROM audit_logs WHERE table_name = ''violation_photos'' AND action = ''VIOLATION_PHOTO_HIDDEN'');', v_hidden, v_audited;
  END IF;
  RAISE NOTICE 'VQ.P5 ok — % hidden, % audited (unhidden rows keep their HIDDEN audit row, so audited >= hidden is expected)', v_hidden, v_audited;
END $p5$;


-- ── P6 — both VIEWER readers filter BOTH removed_at AND hidden_at ───
-- A reader that filters only removed_at shows hidden photos. These two
-- are re-issued by wip-20261220_ticket_rpcs_observed_and_photo_
-- provenance.sql, which must be applied BEFORE this gate can pass.
DO $p6$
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
      RAISE EXCEPTION 'VQ.P6: % no longer reads violation_photos at all. Read it before trusting this gate — a reader that stopped reading cannot be checked for how it filters.', r.proname;
    END IF;
    v_checked := v_checked + 1;
    IF position('removed_at IS NULL' IN r.src) = 0 THEN
      RAISE EXCEPTION 'VQ.P6: % reads violation_photos without filtering removed_at', r.proname;
    END IF;
    IF position('hidden_at IS NULL' IN r.src) = 0 THEN
      RAISE EXCEPTION 'VQ.P6: 🔴 % reads violation_photos but does NOT filter hidden_at. A photo a company admin hid is still being shown there. Apply wip-20261220_ticket_rpcs_observed_and_photo_provenance.sql.', r.proname;
    END IF;
  END LOOP;

  -- 🔴 Assert the COUNT, so a function that is missing entirely cannot
  -- pass by simply not appearing in the loop.
  IF v_checked <> 2 THEN
    RAISE EXCEPTION 'VQ.P6: examined % of the 2 expected viewer readers. One of get_pm_ticket_summary / get_violation_by_view_token does not exist.', v_checked;
  END IF;
END $p6$;


-- ── P7 — regenerate_tow_ticket would COPY a hidden photo (open gap) ─
-- Its carry-forward INSERT filters removed_at and not hidden_at, so
-- regenerating a ticket re-creates hidden photos as visible rows on the
-- new violation — an un-hide by side effect. NOT fixed here: that
-- function's live body cannot be read from a build session, and
-- re-issuing a CREATE OR REPLACE from the tree risks reverting whatever
-- is actually live.
--
-- Latent today: regenerated_from is NULL on every violation. This gate
-- keeps it from going live unnoticed, and must be INVERTED in the same
-- commit that adds the filter.
DO $p7$
DECLARE
  v_src    TEXT;
  v_regens INT;
  v_hidden INT;
BEGIN
  SELECT regexp_replace(prosrc, '--[^\n]*', '', 'g') INTO v_src
    FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace AND proname = 'regenerate_tow_ticket';
  IF v_src IS NULL THEN
    RAISE EXCEPTION 'VQ.P7: regenerate_tow_ticket not found — cannot measure the gap, so nothing is verified here';
  END IF;

  SELECT count(*) INTO v_regens FROM public.violations WHERE regenerated_from IS NOT NULL;
  SELECT count(*) INTO v_hidden FROM public.violation_photos WHERE hidden_at IS NOT NULL;

  IF position('hidden_at' IN v_src) > 0 THEN
    RAISE EXCEPTION 'VQ.P7: regenerate_tow_ticket NOW mentions hidden_at. If the filter was added deliberately, invert this gate in the same commit.';
  END IF;

  IF v_regens > 0 AND v_hidden > 0 THEN
    RAISE EXCEPTION 'VQ.P7: 🔴 % regenerated violations exist AND % photos are hidden. regenerate_tow_ticket copies photos filtered only on removed_at, so a hidden photo may have been re-created as a visible row on a new violation. Check: SELECT p.id, p.violation_id FROM violation_photos p JOIN violations v ON v.id = p.violation_id WHERE v.regenerated_from IS NOT NULL AND p.hidden_at IS NULL;', v_regens, v_hidden;
  END IF;

  RAISE NOTICE 'VQ.P7 ok — gap still OPEN and still latent (% regenerated, % hidden). Filed, not fixed.', v_regens, v_hidden;
END $p7$;


-- ── PASS ─────────────────────────────────────────────────────────────
SELECT
  'PASS'::TEXT                      AS status,
  'violation_photos add + hide'::TEXT AS subject,
  ARRAY['P1_six_columns_nullability',
        'P2_no_wrong_backfill',
        'P3_rpcs_definer_grants_roles',
        'P4_add_rules_in_body',
        'P5_direct_writes_detectable',
        'P6_viewer_readers_filter_both',
        'P7_regenerate_copy_gap_still_open'] AS gates_verified,
  'behaviour is the OTHER half: npm run verify:photoaddhide'::TEXT AS see_also,
  now()                             AS verified_at;
