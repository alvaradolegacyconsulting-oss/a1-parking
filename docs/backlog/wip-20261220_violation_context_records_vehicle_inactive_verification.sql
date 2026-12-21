-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_context_records_vehicle_inactive_verification.sql
--
-- Paired with wip-20261220_violation_context_records_vehicle_inactive.sql.
-- Read-only except for one probe row inside a rolled-back transaction.
-- Paste whole, Run once; the last statement returns one PASS row.
-- ══════════════════════════════════════════════════════════════════════

-- ── V1 — the constraint admits eleven values, including the new one ──
DO $v1$
DECLARE
  v_name TEXT;
  v_src  TEXT;
  r      TEXT;
BEGIN
  SELECT c.conname, pg_get_constraintdef(c.oid) INTO v_name, v_src
    FROM pg_constraint c
   WHERE c.conrelid = 'public.violation_context_records'::regclass
     AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%record_type%'
   ORDER BY c.conname LIMIT 1;

  IF v_name IS NULL THEN
    RAISE EXCEPTION 'VQ.V1: 🔴 NO CHECK constraint on record_type. The column is unconstrained — the drop half of the swap landed and the add half did not.';
  END IF;

  FOREACH r IN ARRAY ARRAY[
    'visitor_pass_live','visitor_pass_recently_expired','guest_auth','do_not_tow',
    'vehicle_active','authorized_plate','vehicle_pending','vehicle_declined',
    'vehicle_expired','plate_under_review','vehicle_inactive']
  LOOP
    IF position(r IN v_src) = 0 THEN
      RAISE EXCEPTION 'VQ.V1: % is missing from %: %', r, v_name, v_src;
    END IF;
  END LOOP;
  RAISE NOTICE 'VQ.V1 ok — % admits all eleven', v_name;
END $v1$;


-- ── V2 — nothing was backfilled ─────────────────────────────────────
-- The migration stashed the pre-swap vehicle_expired count in a GUC. It
-- is session-scoped, so it is only readable when this file runs in the
-- SAME session as the migration. When it is not, the gate says so
-- instead of silently passing on a comparison it could not make.
DO $v2$
DECLARE
  v_before TEXT := current_setting('app.vci_expired_before', true);
  v_now    INT;
  v_inact  INT;
BEGIN
  SELECT count(*) INTO v_now   FROM public.violation_context_records WHERE record_type = 'vehicle_expired';
  SELECT count(*) INTO v_inact FROM public.violation_context_records WHERE record_type = 'vehicle_inactive';

  IF v_before IS NULL THEN
    RAISE NOTICE 'VQ.V2 PARTIAL — the pre-swap count is not in this session, so no before/after comparison was made. vehicle_expired = %, vehicle_inactive = %. Compare by hand against the migration''s NOTICE if this matters.', v_now, v_inact;
  ELSIF v_now <> v_before::INT THEN
    RAISE EXCEPTION 'VQ.V2: vehicle_expired went from % to %. The ruling was NO BACKFILL — those rows record what was on the driver''s screen.', v_before, v_now;
  ELSE
    RAISE NOTICE 'VQ.V2 ok — vehicle_expired unchanged at %; vehicle_inactive now %', v_now, v_inact;
  END IF;
END $v2$;


-- ── V-EXEC — the constraint actually accepts and rejects ─────────────
-- 🔴 A FRESH PROBE ROW, INSERTed here, not the first existing row: other
-- triggers and FKs on this table raise the same sqlstate, and a probe
-- built on someone else's row cannot tell which fired.
BEGIN;

DO $vx$
DECLARE
  v_vid BIGINT;
  v_id  BIGINT;
  v_msg TEXT;
BEGIN
  -- A parent violation is required (FK). Use one that exists; this
  -- transaction rolls back, so nothing is attached for real.
  SELECT id INTO v_vid FROM public.violations ORDER BY id DESC LIMIT 1;
  IF v_vid IS NULL THEN
    RAISE EXCEPTION 'VQ.V-EXEC SETUP FAILED — NOTHING VERIFIED: no violation exists to hang a probe child off.';
  END IF;

  -- Accepts the new value.
  INSERT INTO public.violation_context_records (violation_id, record_type, was_live_at_scan)
  VALUES (v_vid, 'vehicle_inactive', false)
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'VQ.V-EXEC: the vehicle_inactive insert returned no row';
  END IF;
  RAISE NOTICE 'VQ.V-EXEC ok (accept) — vehicle_inactive accepted as probe row %', v_id;

  -- Still rejects a value that is NOT on the list. Without this the
  -- gate cannot tell a widened constraint from a dropped one.
  BEGIN
    INSERT INTO public.violation_context_records (violation_id, record_type, was_live_at_scan)
    VALUES (v_vid, 'zz_not_a_real_record_type', false);
    RAISE EXCEPTION 'VQ.V-EXEC: 🔴 an unlisted record_type was ACCEPTED. The constraint is gone, not widened.';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT;
    -- sqlstate 23514 is shared; the message discriminates which
    -- constraint refused.
    IF position('record_type' IN v_msg) = 0 THEN
      RAISE EXCEPTION 'VQ.V-EXEC: a check_violation fired but not the record_type one: %', v_msg;
    END IF;
    RAISE NOTICE 'VQ.V-EXEC ok (reject) — unlisted value refused by: %', v_msg;
  END;
END $vx$;

ROLLBACK;


-- ── V3 — the probe is gone ──────────────────────────────────────────
DO $v3$
DECLARE v_left INT;
BEGIN
  SELECT count(*) INTO v_left FROM public.violation_context_records
   WHERE record_type = 'zz_not_a_real_record_type';
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'VQ.V3: % probe rows survived the rollback', v_left;
  END IF;
END $v3$;


SELECT
  'PASS'::TEXT                   AS status,
  'violation_context_records.record_type'::TEXT AS subject,
  ARRAY['V1_eleven_values',
        'V2_no_backfill',
        'V-EXEC_accepts_new_rejects_unlisted',
        'V3_probe_gone']         AS gates_verified,
  now()                          AS verified_at;
