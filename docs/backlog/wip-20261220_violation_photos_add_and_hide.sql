-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_photos_add_and_hide.sql
--
-- 🟡 NOT APPLIED. Commit 4 of the 2026-12-20 GO. Independent of the
-- observed_at files; apply order between them does not matter, but the
-- ticket-RPC file (wip-20261220_ticket_rpcs_observed_and_photo_
-- provenance.sql) must be applied AFTER this one, because it references
-- the columns added here.
--
-- Paired: wip-20261220_violation_photos_add_and_hide_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block below into SQL Editor as ONE
-- block, then click Run ONCE. Do NOT click Run on individual
-- statements — that breaks BEGIN/COMMIT atomicity and can produce a
-- partial-apply state.
-- ════════════════════════════════════════════════════════════════════
--
-- WHAT THIS IS
-- ────────────
-- "Nobody deletes. The company admin can hide a photo, with a required
-- reason. It stays on file and is logged." Plus: the issuing driver can
-- add photos for 24 hours after the violation was recorded, the CA any
-- time, not on voided violations, allowed after a tow ticket.
--
-- ── WHAT WAS MEASURED FIRST (2026-12-20, live) ──────────────────────
--   • violation_photos: 1,777 rows   (the GO says ~1,303 — stale)
--   • violation_videos:     0 rows   (the video half has never been used)
--   • removed_at NOT NULL:  0 rows   ← on BOTH tables
--   • violations.photos (legacy array): 0 non-null — fully migrated
--   • photos on one violation: max 17; 116 violations carry at least one
--
-- ── 🔴 THE HIDE FEATURE ALREADY HALF-EXISTS, UNDER ANOTHER NAME ─────
-- violation_photos has carried removed_at / removed_by_email /
-- removed_by_role / removal_reason since 2026-05-14, written by
-- MediaRemovalDialog, whose reason list literally includes "Wrong photo
-- attached" — the GO's stated main use. It is a soft delete: the row
-- stays, the storage object is untouched, an audit row is written.
--
-- So the GO's hide is this, with three differences: it is CA-only, it
-- can be undone, and the CA can still see what was hidden. ZERO rows
-- have ever used it, which is the fact that decides how to proceed.
--
-- DECISION (safe default, flagged for Jose): keep BOTH, with a clean
-- split along the line the GO itself draws —
--
--   removed_*  = PRE-CONFIRM DISCARD. A driver reviewing a draft deletes
--                a photo they just took. Nothing was ever part of the
--                record. Stays available to driver/manager/CA on drafts.
--   hidden_*   = POST-SUBMIT HIDE. CA only, reason required, reversible,
--                still visible to the CA. This is the GO's feature.
--
-- The alternative — reusing removed_* for hide — was rejected because
-- the word is wrong on a record nobody deletes, the audit actions are
-- already named *_REMOVE_VIOLATION_PHOTO, and unhide would mean
-- un-removing. The cost of two column sets is one shared predicate,
-- written once below and once in TypeScript, and asserted by the gate.
--
-- 🔴 EVERY READER MUST FILTER BOTH. A reader that filters only
-- removed_at shows hidden photos. There are nine such readers today and
-- the verification counts them.
--
-- ── added_at IS DELIBERATELY NOT ADDED ──────────────────────────────
-- The GO lists added_by, added_at, added_after_submit. created_at on
-- this table IS the add time: it is NOT NULL, defaults to now(), and is
-- populated on all 1,777 existing rows. A second column holding the
-- same fact is the drift class this project keeps paying for (the tier
-- caps in TS and in SQL; canceled vs cancelled). So: created_at is the
-- add time, and nothing is backfilled.
--
-- added_by is split into added_by_email and added_by_name. The public
-- storage-facility link has to render "Added later by [name]", and
-- resolving an email to a name there would mean either a join the anon
-- RPC should not make or an email address printed on a document handed
-- to a member of the public. The name is snapshotted at add time, which
-- is what violations already does with driver_name and driver_license.
--
-- ── BACKFILL: added_after_submit = FALSE, and why that is honest ────
-- All 1,777 existing photos were attached during the create flow, before
-- the confirm step — the only add path that has ever existed. FALSE is
-- not an assumption, it is the only possible value. added_by_email and
-- added_by_name stay NULL on those rows: the uploader was not recorded
-- at the time, and NULL says that, where the violation's driver_name
-- would be a guess dressed as a fact.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

-- ══════════════════════════════════════════════════════════════════════
-- PART 1 — Columns
-- ══════════════════════════════════════════════════════════════════════
ALTER TABLE public.violation_photos
  ADD COLUMN IF NOT EXISTS added_by_email     TEXT,
  ADD COLUMN IF NOT EXISTS added_by_name      TEXT,
  ADD COLUMN IF NOT EXISTS added_after_submit BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS hidden_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS hidden_by          TEXT,
  ADD COLUMN IF NOT EXISTS hidden_reason      TEXT;

COMMENT ON COLUMN public.violation_photos.added_by_email IS
  'Email of whoever attached this photo. NULL on every row created before 2026-12-20: the uploader was not recorded then, and NULL says so, where the violation''s driver_name would be a guess dressed as a fact.';

COMMENT ON COLUMN public.violation_photos.added_by_name IS
  'Display name of whoever attached this photo, snapshotted at add time. Exists because the public storage-facility link must render "Added later by [name]" — resolving an email there would mean either a join the anon RPC should not make, or an email address printed on a document handed to a member of the public. Same reason violations snapshots driver_name.';

COMMENT ON COLUMN public.violation_photos.added_after_submit IS
  'TRUE when this photo was attached AFTER the violation was submitted, via add_violation_photo. FALSE on all 1,777 pre-existing rows — not an assumption: the create flow was the only add path that had ever existed, so FALSE is the only possible value. Drives the "Added later by X on Y" marker on every viewer including the public ticket link.';

COMMENT ON COLUMN public.violation_photos.hidden_at IS
  'Set when a company admin hides this photo. The storage object is NEVER touched and the row is NEVER deleted. 🔴 DISTINCT FROM removed_at, which predates this and means a PRE-CONFIRM DISCARD by the driver reviewing their own draft. A photo is visible iff removed_at IS NULL AND hidden_at IS NULL — a reader that checks only one of them shows photos it should not. The CA still sees hidden photos, greyed, with the reason.';

COMMENT ON COLUMN public.violation_photos.hidden_reason IS
  'Why the photo was hidden. Required by hide_violation_photo (5 characters minimum). The main case is a driver attaching the wrong photo.';

CREATE INDEX IF NOT EXISTS idx_violation_photos_hidden_at
  ON public.violation_photos (hidden_at);


-- ══════════════════════════════════════════════════════════════════════
-- PART 2 — add_violation_photo
-- ══════════════════════════════════════════════════════════════════════
-- The UPLOAD still happens client-side to the same bucket by the same
-- code; this RPC writes the ROW. Splitting it that way keeps the upload
-- path identical to today, which the GO asks for, and means a failed
-- row-write leaves an orphaned object rather than a photo nobody can
-- account for. Orphan cleanup already exists (B26).
--
-- 🔴 "THE ISSUING DRIVER" IS APPROXIMATED, AND HERE IS HOW.
-- violations has no created_by_email. The only trace of who issued it is
-- driver_name, a snapshot of drivers.name taken at insert. So a driver
-- caller must match on BOTH:
--   • drivers.name for the caller's own email equals violations.driver_name
--   • the violation's property is in the caller's assignment list
-- At A1 today there are 7 drivers with 7 distinct names, so this is
-- exact. It is NOT exact in general: two drivers sharing a name would
-- each be able to add to the other's violations. Filed as a backlog
-- item (violations needs created_by_email); the property-assignment half
-- keeps the blast radius inside one company's own lots meanwhile.
--
-- The CA path has no such weakness: it is role plus company scope.

CREATE OR REPLACE FUNCTION public.add_violation_photo(
  p_violation_id BIGINT,
  p_photo_url    TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_driver_window CONSTANT INTERVAL := INTERVAL '24 hours';
  v_role        TEXT;
  v_email       TEXT;
  v_row         public.violations%ROWTYPE;
  v_driver      public.drivers%ROWTYPE;
  v_name        TEXT;
  v_photo_id    BIGINT;
  v_after       BOOLEAN;
BEGIN
  v_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;

  v_role := public.get_my_role();
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;
  IF v_role NOT IN ('driver', 'company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  IF p_photo_url IS NULL OR length(trim(p_photo_url)) = 0 THEN
    RETURN jsonb_build_object('error', 'photo_url_required');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = p_violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  -- Not on voided violations. Allowed after a tow ticket, deliberately:
  -- a tow is exactly when more evidence turns up.
  IF v_row.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'voided');
  END IF;

  IF v_role = 'driver' THEN
    SELECT * INTO v_driver FROM public.drivers
     WHERE lower(trim(email)) = v_email
     ORDER BY id LIMIT 1;
    IF v_driver.id IS NULL THEN
      RETURN jsonb_build_object('error', 'driver_record_not_found');
    END IF;

    -- The issuing driver, as closely as the schema can say.
    --
    -- 🔴 Both sides must be NON-BLANK before they are compared. A plain
    -- `IS DISTINCT FROM` on two NULLs reports them EQUAL, so a violation
    -- with no driver_name (every CA-issued one: that path writes the
    -- CA's email there, and older rows may have none at all) would match
    -- a driver whose own name is unset, and any such driver could add
    -- photos to it. Absence must not read as a match.
    IF COALESCE(trim(v_row.driver_name), '') = ''
       OR COALESCE(trim(v_driver.name), '') = '' THEN
      RETURN jsonb_build_object('error', 'issuing_driver_unknown');
    END IF;
    IF lower(trim(v_row.driver_name)) <> lower(trim(v_driver.name)) THEN
      RETURN jsonb_build_object('error', 'not_the_issuing_driver');
    END IF;

    IF v_driver.assigned_properties IS NULL
       OR NOT (lower(trim(v_row.property)) = ANY (
            SELECT lower(trim(p)) FROM unnest(v_driver.assigned_properties) p)) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_driver');
    END IF;

    -- 24 hours from the RECORDED time, which is what the GO says —
    -- not from the observed time, which a driver controls and could
    -- therefore use to extend their own window.
    IF now() > v_row.created_at + c_driver_window THEN
      RETURN jsonb_build_object('error', 'driver_window_closed');
    END IF;

    v_name := v_driver.name;

  ELSIF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
    SELECT name INTO v_name FROM public.user_roles
     WHERE lower(trim(email)) = v_email AND role = 'company_admin'
     ORDER BY id LIMIT 1;
  ELSE
    v_name := 'Administrator';
  END IF;

  -- Added-later is a fact about the violation's state, not about who
  -- added it: a CA attaching a photo to a still-unconfirmed draft is
  -- part of the create flow, same as the driver's own upload.
  v_after := v_row.is_confirmed;

  INSERT INTO public.violation_photos (
    violation_id, photo_url, added_by_email, added_by_name, added_after_submit
  ) VALUES (
    p_violation_id, trim(p_photo_url), v_email,
    NULLIF(trim(COALESCE(v_name, '')), ''), v_after
  )
  RETURNING id INTO v_photo_id;

  INSERT INTO public.audit_logs (
    user_email, action, table_name, record_id, old_values, new_values, notes, created_at
  ) VALUES (
    v_email,
    'VIOLATION_PHOTO_ADDED',
    'violation_photos',
    v_photo_id,
    NULL,
    jsonb_build_object(
      'violation_id',       p_violation_id,
      'photo_url',          trim(p_photo_url),
      'added_after_submit', v_after,
      'added_by_name',      v_name
    ),
    format('Added by %s (%s)%s', COALESCE(v_name, v_email), v_role,
           CASE WHEN v_after THEN ' after the violation was submitted' ELSE '' END),
    now()
  );

  RETURN jsonb_build_object(
    'ok', true, 'photo_id', v_photo_id, 'added_after_submit', v_after,
    'added_by_name', v_name
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.add_violation_photo(BIGINT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.add_violation_photo(BIGINT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.add_violation_photo(BIGINT, TEXT) TO authenticated;

COMMENT ON FUNCTION public.add_violation_photo(BIGINT, TEXT) IS
  'Attaches a photo row to an existing violation. The issuing driver within 24 hours of the RECORDED time (not the observed time, which the driver controls and could otherwise use to extend their own window); a company admin in the same company at any time; super-admin always. Refused on a voided violation; deliberately ALLOWED after a tow ticket, because a tow is exactly when more evidence turns up. 🔴 "The issuing driver" is approximated by matching drivers.name against violations.driver_name, because violations has no created_by_email — exact for A1''s 7 distinct driver names today, not exact in general, and backstopped by the property-assignment check. The UPLOAD stays client-side on the existing path; this writes only the row, so a failure leaves an orphaned object that B26 cleanup already handles rather than a photo nobody can account for.';


-- ══════════════════════════════════════════════════════════════════════
-- PART 3 — hide / unhide
-- ══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.hide_violation_photo(
  p_photo_id BIGINT,
  p_reason   TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_reason_min CONSTANT INT := 5;
  v_role   TEXT;
  v_email  TEXT;
  v_photo  public.violation_photos%ROWTYPE;
  v_row    public.violations%ROWTYPE;
  v_reason TEXT;
BEGIN
  v_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;
  v_role := public.get_my_role();
  -- CA only, per the ruling. A driver who could hide evidence they
  -- themselves produced is the whole reason this is not a delete.
  IF v_role NOT IN ('company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  v_reason := trim(COALESCE(p_reason, ''));
  IF length(v_reason) < c_reason_min THEN
    RETURN jsonb_build_object('error', 'reason_required');
  END IF;

  SELECT * INTO v_photo FROM public.violation_photos WHERE id = p_photo_id;
  IF v_photo.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_photo.hidden_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'already_hidden');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = v_photo.violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'violation_not_found');
  END IF;

  IF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;

  UPDATE public.violation_photos
     SET hidden_at = now(), hidden_by = v_email, hidden_reason = v_reason
   WHERE id = p_photo_id;

  INSERT INTO public.audit_logs (
    user_email, action, table_name, record_id, old_values, new_values, notes, created_at
  ) VALUES (
    v_email, 'VIOLATION_PHOTO_HIDDEN', 'violation_photos', p_photo_id,
    jsonb_build_object('hidden_at', NULL),
    jsonb_build_object('hidden_at', to_jsonb(now()), 'violation_id', v_photo.violation_id),
    v_reason, now()
  );

  RETURN jsonb_build_object('ok', true, 'photo_id', p_photo_id, 'hidden_reason', v_reason);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.unhide_violation_photo(
  p_photo_id BIGINT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_role  TEXT;
  v_email TEXT;
  v_photo public.violation_photos%ROWTYPE;
  v_row   public.violations%ROWTYPE;
  v_was   TEXT;
BEGIN
  v_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;
  v_role := public.get_my_role();
  IF v_role NOT IN ('company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  SELECT * INTO v_photo FROM public.violation_photos WHERE id = p_photo_id;
  IF v_photo.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_photo.hidden_at IS NULL THEN
    RETURN jsonb_build_object('error', 'not_hidden');
  END IF;

  -- 🔴 A pre-confirm DISCARD is not an unhide. removed_* is the
  -- driver's own draft edit and was never part of the record; bringing
  -- one back through this door would resurrect a photo nobody ever
  -- submitted. Refused explicitly rather than silently un-hiding a row
  -- that stays invisible anyway because removed_at is still set.
  IF v_photo.removed_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'discarded_not_hidden');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = v_photo.violation_id;
  IF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;

  v_was := v_photo.hidden_reason;

  UPDATE public.violation_photos
     SET hidden_at = NULL, hidden_by = NULL, hidden_reason = NULL
   WHERE id = p_photo_id;

  INSERT INTO public.audit_logs (
    user_email, action, table_name, record_id, old_values, new_values, notes, created_at
  ) VALUES (
    v_email, 'VIOLATION_PHOTO_UNHIDDEN', 'violation_photos', p_photo_id,
    jsonb_build_object('hidden_at', to_jsonb(v_photo.hidden_at), 'hidden_reason', to_jsonb(v_was)),
    jsonb_build_object('hidden_at', NULL, 'hidden_reason', NULL),
    format('Unhidden; had been hidden for: %s', COALESCE(v_was, '(no reason recorded)')),
    now()
  );

  RETURN jsonb_build_object('ok', true, 'photo_id', p_photo_id);
END;
$fn$;

REVOKE ALL ON FUNCTION public.hide_violation_photo(BIGINT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.hide_violation_photo(BIGINT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.hide_violation_photo(BIGINT, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.unhide_violation_photo(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.unhide_violation_photo(BIGINT) FROM anon;
GRANT EXECUTE ON FUNCTION public.unhide_violation_photo(BIGINT) TO authenticated;

COMMENT ON FUNCTION public.hide_violation_photo(BIGINT, TEXT) IS
  'Hides a violation photo from the driver, manager and public ticket views, with a required reason of at least 5 characters. Company admin (own company) and super-admin only — a driver who could hide evidence they produced is the reason this is a hide and not a delete. The storage object is never touched and the row is never deleted; the CA keeps seeing it, greyed, with the reason. Works on original photos as well as later additions, which is the main case (a driver attached the wrong photo).';

COMMENT ON FUNCTION public.unhide_violation_photo(BIGINT) IS
  'Reverses hide_violation_photo. Company admin (own company) and super-admin only. 🔴 Refuses a row whose removed_at is set: that is a PRE-CONFIRM DISCARD by the driver editing their own draft, a photo that was never part of the record, and bringing it back through this door would resurrect something nobody submitted.';


-- ══════════════════════════════════════════════════════════════════════
-- PART 4 — RLS: no new direct-write policy, deliberately
-- ══════════════════════════════════════════════════════════════════════
-- violation_photos already carries UPDATE policies for manager, CA and
-- driver-preconfirm from 2026-05-16, with no column list. That is how
-- MediaRemovalDialog writes removed_* today, and this file leaves it
-- alone: the pre-confirm discard still has to work.
--
-- 🔴 A CONSEQUENCE WORTH STATING PLAINLY: those same policies mean a
-- manager or a driver CAN write hidden_at directly via PostgREST, because
-- the policies gate rows and not columns. The RPCs are therefore the
-- SUPPORTED path, not the only one. Closing it properly means column
-- grants on violation_photos — the same positive-allowlist treatment
-- 20260904 gave violations — which is a bigger change than this GO
-- authorises and would need its own pre-flight against every writer.
--
-- Filed: docs/backlog/violation-photos-column-grants-2026-12-20.md
--
-- What that gap does NOT allow: it cannot DELETE a photo (no DELETE
-- policy for those roles), it cannot touch the storage object, and
-- anything it writes is missing the audit row the RPCs write — so a
-- direct write is detectable by comparing hidden_at against
-- VIOLATION_PHOTO_HIDDEN audit rows. The verification file does exactly
-- that count, so a bypass shows up rather than being assumed away.

COMMIT;
