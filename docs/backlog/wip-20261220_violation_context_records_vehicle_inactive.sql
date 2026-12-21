-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_context_records_vehicle_inactive.sql
--
-- 🟡 NOT APPLIED. Add-on 1 of the 2026-12-20 GO.
--
-- Paired: wip-20261220_violation_context_records_vehicle_inactive_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block below into SQL Editor as ONE
-- block, then click Run ONCE.
-- ════════════════════════════════════════════════════════════════════
--
-- 🔴 THE GO NAMES A TABLE THAT DOES NOT EXIST.
-- The GO (and the Dec 19 note it came from) says
-- `violation_record_snapshots`. There is no such relation. The table is
-- `public.violation_context_records`, created by
-- 20260803_violation_snapshot.sql — the migration's FILE name carries
-- "snapshot", the TypeScript calls the payload `p_snapshot`, and the
-- column on `violations` is `snapshot_status`, which is where the wrong
-- name came from. 23 rows, not that it matters here.
--
-- Corrected rather than guessed at, because a migration written against
-- a non-existent table fails at the first statement and a reader then
-- has to work out whether the table was dropped or never existed.
--
-- ── WHAT THIS CHANGES ───────────────────────────────────────────────
-- record_type carries an inline CHECK listing ten literals. The Dec 19
-- lookup-precedence fix introduced an eleventh UI state,
-- `vehicle_inactive` — a vehicle row that is not active and whose status
-- is none of pending / declined / expired. 68 such rows exist on
-- `vehicles` today (is_active = false, status = 'active'), produced by
-- some write path that flips is_active without setting status, which is
-- still being traced.
--
-- Because the constraint would refuse it, the driver portal persists
-- that state as 'vehicle_expired' and says so in a comment at
-- app/driver/page.tsx. This file removes the reason for that, and the
-- same commit flips the client to write the real value.
--
-- ── NO BACKFILL, BY RULING ──────────────────────────────────────────
-- Rows already written as 'vehicle_expired' stay 'vehicle_expired'.
-- They are not wrong so much as imprecise, and rewriting them would
-- assert a distinction nobody drew at the time: the driver who submitted
-- those violations saw a screen that said EXPIRED, and the snapshot is a
-- record of what was on that screen. Re-labelling them would make the
-- evidence disagree with the citation.
--
-- The verification counts the pre-existing 'vehicle_expired' rows before
-- and asserts the same count after, so an accidental backfill shows up.
--
-- ── WHY DROP-AND-ADD RATHER THAN ALTER ──────────────────────────────
-- Postgres has no "add a value to a CHECK". The constraint is replaced.
-- Two things make that safe here and are asserted rather than assumed:
--   • The new list is a strict SUPERSET of the old one, so no existing
--     row can fail the new constraint. Checked explicitly below before
--     the swap, against the live data rather than against this comment.
--   • The constraint is INLINE and therefore system-named. The name is
--     looked up from pg_constraint rather than guessed, because
--     `violation_context_records_record_type_check` is only the name
--     Postgres happens to generate and a second CHECK on the same column
--     would have made it `..._check1`.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

DO $swap$
DECLARE
  v_name       TEXT;
  v_src        TEXT;
  v_bad        INT;
  v_total      INT;
  v_expired    INT;
  c_allowed CONSTANT TEXT[] := ARRAY[
    'visitor_pass_live', 'visitor_pass_recently_expired', 'guest_auth',
    'do_not_tow', 'vehicle_active', 'authorized_plate', 'vehicle_pending',
    'vehicle_declined', 'vehicle_expired', 'plate_under_review',
    'vehicle_inactive'   -- the new one
  ];
BEGIN
  -- ── Find the constraint by what it DOES, not by its name ──────────
  SELECT c.conname, pg_get_constraintdef(c.oid)
    INTO v_name, v_src
    FROM pg_constraint c
   WHERE c.conrelid = 'public.violation_context_records'::regclass
     AND c.contype  = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%record_type%'
   ORDER BY c.conname
   LIMIT 1;

  IF v_name IS NULL THEN
    RAISE EXCEPTION 'SWAP FAIL — NOTHING CHANGED: no CHECK constraint mentioning record_type found on violation_context_records. Either it was already dropped (in which case the column is unconstrained and that is the real finding) or the table has changed shape.';
  END IF;

  IF position('vehicle_inactive' IN v_src) > 0 THEN
    RAISE EXCEPTION 'SWAP FAIL — NOTHING CHANGED: % already permits vehicle_inactive. This file has been applied before.', v_name;
  END IF;

  -- ── The new list must admit every row that exists ─────────────────
  -- Asserted against the LIVE table, not against the superset claim in
  -- the header. A row the new constraint would reject means the swap
  -- fails on the ADD and leaves the table with NO constraint at all for
  -- the length of the transaction — which rolls back, but the useful
  -- thing is to know WHICH value before trying.
  SELECT count(*) INTO v_total FROM public.violation_context_records;
  SELECT count(*) INTO v_bad FROM public.violation_context_records
   WHERE NOT (record_type = ANY(c_allowed));
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'SWAP FAIL — NOTHING CHANGED: % of % rows carry a record_type the new list does not admit. Run: SELECT DISTINCT record_type FROM violation_context_records WHERE NOT (record_type = ANY(%L));', v_bad, v_total, c_allowed;
  END IF;

  SELECT count(*) INTO v_expired FROM public.violation_context_records
   WHERE record_type = 'vehicle_expired';
  PERFORM set_config('app.vci_expired_before', v_expired::TEXT, false);

  EXECUTE format('ALTER TABLE public.violation_context_records DROP CONSTRAINT %I', v_name);
  EXECUTE format(
    'ALTER TABLE public.violation_context_records ADD CONSTRAINT %I CHECK (record_type = ANY (%L))',
    v_name, c_allowed);

  RAISE NOTICE 'SWAP ok — % replaced; % rows admitted; % of them vehicle_expired (unchanged, no backfill)',
    v_name, v_total, v_expired;
END $swap$;

COMMENT ON COLUMN public.violation_context_records.record_type IS
  'What kind of record the driver was looking at when the violation was written. Constrained to eleven literals; a new kind needs a migration on purpose, so that the declared set and the CompositeRecord union in app/driver/page.tsx cannot drift silently. 2026-12-20 added vehicle_inactive — a vehicle row that is neither active nor one of pending/declined/expired, which the Dec 19 lookup-precedence fix surfaced as its own UI state and which the driver portal had been persisting as vehicle_expired because this constraint refused it. Rows written before that date keep vehicle_expired and were NOT backfilled: the snapshot records what was on the driver''s screen, and re-labelling it would make the evidence disagree with the citation.';

COMMIT;
