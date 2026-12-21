-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 2 — correct_violation_fields()
--
-- ONE-TIME. Creates a NEW function; it patches no live body, so it needs
-- no body-md5 pre-flight. Requires step 1.
--
-- No explicit BEGIN/COMMIT: the SQL Editor sends the file as one
-- implicit transaction already.
--
-- ── WHAT THIS IS ────────────────────────────────────────────────────
-- The single audited writer for every Part B correction. Per the Dec 21
-- rulings: company admin only, a required reason, blocked once a tow
-- ticket exists, never on a voided violation, append-only history.
--
-- NULL means LEAVE THIS FIELD ALONE. There is deliberately no way to
-- CLEAR a field in v1 -- a CA can correct a wrong location to a right
-- one, but not back to empty. Nobody asked for clearing, and "set it to
-- nothing" and "do not touch it" would otherwise need two signals in one
-- parameter.
--
-- 🔴 THE REASON VOCABULARY IS DUPLICATED HERE, AND THAT IS A KNOWN RISK.
-- The 17 canonical codes live in app/lib/tow-reasons.ts, which is the
-- source of truth; this function needs its own copy because SQL cannot
-- read a TypeScript file. That is the B34 config-drift shape (tier
-- limits split across a TS config and a SQL CASE), and the mitigation is
-- the same: a gate that PARSES BOTH and asserts they are equal, in
-- scripts/verify-violation-corrections.ts. Do not edit the list below
-- without running it.
-- ══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.correct_violation_fields(
  p_violation_id      BIGINT,
  p_reason            TEXT,
  p_violation_type    TEXT DEFAULT NULL,
  p_other_description TEXT DEFAULT NULL,
  p_location          TEXT DEFAULT NULL,
  p_vehicle_make      TEXT DEFAULT NULL,
  p_vehicle_model     TEXT DEFAULT NULL,
  p_vehicle_color     TEXT DEFAULT NULL,
  p_append_note       TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  -- Mirrors correct_violation_observed_at, so a CA meets one rule.
  c_reason_min  CONSTANT INT := 5;
  c_value_max   CONSTANT INT := 120;
  c_note_max    CONSTANT INT := 1000;
  c_other_min   CONSTANT INT := 10;

  -- 🔴 KEEP IN STEP WITH app/lib/tow-reasons.ts — see the header.
  c_codes CONSTANT TEXT[] := ARRAY[
    'abandoned_vehicle', 'blocking_access', 'compact_cars_only',
    'double_parked', 'expired_visitor_pass', 'fire_lane',
    'handicap_zone', 'inoperable_vehicle', 'no_parking_permit',
    'no_parking_zone', 'not_registered_visitor', 'parked_on_grass',
    'reserved_parking', 'tow_away_zone', 'visitor_parking_only',
    'wrong_space', 'other'
  ];

  v_role     TEXT;
  v_email    TEXT;
  v_row      public.violations%ROWTYPE;
  v_reason   TEXT;
  v_desc     TEXT;
  v_note     TEXT;

  -- New values after trimming; NULL still means "not supplied".
  v_type     TEXT;
  v_loc      TEXT;
  v_make     TEXT;
  v_model    TEXT;
  v_color    TEXT;

  -- 🔴 Every append below casts the literal: `v_changed || 'location'`
  -- without it resolves to anyarray || anyarray, Postgres tries to read
  -- the untyped literal as an array, and the call dies with "malformed
  -- array literal: location" -- at runtime, on the happy path only, with
  -- a message that names a column and sounds like a data problem. Found
  -- on a throwaway fixture; no source gate would have seen it.
  v_changed  TEXT[] := ARRAY[]::TEXT[];
  v_old      JSONB  := '{}'::JSONB;
  v_new      JSONB  := '{}'::JSONB;
  v_notes_after TEXT;
BEGIN
  -- ── Who ───────────────────────────────────────────────────────────
  v_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;

  v_role := public.get_my_role();
  IF v_role IS NULL THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;

  -- Company admin and super-admin only, per decision 1. A driver who
  -- could rewrite the reason after submitting would make "locked for
  -- drivers" mean nothing; a manager does not own the record (B182
  -- already settled that PMs view evidence and do not alter it).
  IF v_role NOT IN ('company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  -- ── A reason, before anything is read ─────────────────────────────
  v_reason := trim(COALESCE(p_reason, ''));
  IF length(v_reason) < c_reason_min THEN
    RETURN jsonb_build_object('error', 'reason_required');
  END IF;

  -- ── The row, and the two absolute blocks ──────────────────────────
  SELECT * INTO v_row FROM public.violations WHERE id = p_violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;
  IF v_row.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'voided');
  END IF;

  -- 🔴 GATED ON THE FLAG, NOT ON status. Measured 2026-12-21 across all
  -- 275 production violations: 35 carry tow_ticket_generated = true but
  -- only 30 carry status = 'tow_ticket' -- the other 5 have advanced to
  -- 'resolved' or 'disputed', and none go the other way. The flag is set
  -- once and never cleared; status is a lifecycle value that moves past
  -- it. Gating on status would leave those 5 towed violations
  -- correctable, and that set grows over time.
  --
  -- IS TRUE, not = true: a NULL flag means no ticket and must pass.
  IF v_row.tow_ticket_generated IS TRUE THEN
    RETURN jsonb_build_object('error', 'tow_ticket_exists');
  END IF;

  -- Own company. admin falls through: super-admin, not a tenant.
  IF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;

  -- ── Normalise what was supplied ───────────────────────────────────
  -- trim() of NULL is NULL, so "not supplied" survives normalisation
  -- and is not turned into an empty string.
  v_type  := trim(p_violation_type);
  v_loc   := trim(p_location);
  v_make  := trim(p_vehicle_make);
  v_model := trim(p_vehicle_model);
  v_color := trim(p_vehicle_color);
  v_desc  := trim(p_other_description);
  v_note  := trim(p_append_note);

  IF v_type IS NULL AND v_loc IS NULL AND v_make IS NULL
     AND v_model IS NULL AND v_color IS NULL AND v_note IS NULL THEN
    RETURN jsonb_build_object('error', 'nothing_to_correct');
  END IF;

  -- A field supplied as whitespace is a mistake, not a clear. v1 has no
  -- way to clear a field, so this is refused rather than guessed at.
  IF v_type = '' OR v_loc = '' OR v_make = '' OR v_model = '' OR v_color = '' OR v_note = '' THEN
    RETURN jsonb_build_object('error', 'empty_after_trim');
  END IF;

  IF length(coalesce(v_loc,  '')) > c_value_max
     OR length(coalesce(v_make,  '')) > c_value_max
     OR length(coalesce(v_model, '')) > c_value_max
     OR length(coalesce(v_color, '')) > c_value_max THEN
    RETURN jsonb_build_object('error', 'value_too_long');
  END IF;
  IF length(coalesce(v_note, '')) > c_note_max THEN
    RETURN jsonb_build_object('error', 'note_too_long');
  END IF;

  -- ── The reason, and its Other description ─────────────────────────
  IF v_type IS NOT NULL AND NOT (v_type = ANY (c_codes)) THEN
    RETURN jsonb_build_object('error', 'invalid_violation_type');
  END IF;

  -- Per the Dec 21 ruling the description is stored on the correction,
  -- NOT appended to notes.
  IF v_type IS NOT DISTINCT FROM 'other' THEN
    IF v_desc IS NULL THEN
      RETURN jsonb_build_object('error', 'other_requires_description');
    END IF;
    IF length(v_desc) < c_other_min THEN
      RETURN jsonb_build_object('error', 'other_description_too_short');
    END IF;
  ELSIF v_desc IS NOT NULL THEN
    -- A description with no reason correction to 'other' has nowhere to
    -- live: the step 1 CHECK would reject the row, so refuse in words
    -- rather than surfacing a constraint violation to a CA.
    RETURN jsonb_build_object('error', 'description_without_other');
  END IF;

  -- ── What actually changes ────────────────────────────────────────
  IF v_type IS NOT NULL AND v_type IS DISTINCT FROM v_row.violation_type THEN
    v_changed := v_changed || 'violation_type'::TEXT;
    v_old := v_old || jsonb_build_object('violation_type', to_jsonb(v_row.violation_type));
    v_new := v_new || jsonb_build_object('violation_type', to_jsonb(v_type));
  END IF;
  IF v_loc IS NOT NULL AND v_loc IS DISTINCT FROM v_row.location THEN
    v_changed := v_changed || 'location'::TEXT;
    v_old := v_old || jsonb_build_object('location', to_jsonb(v_row.location));
    v_new := v_new || jsonb_build_object('location', to_jsonb(v_loc));
  END IF;
  IF v_make IS NOT NULL AND v_make IS DISTINCT FROM v_row.vehicle_make THEN
    v_changed := v_changed || 'vehicle_make'::TEXT;
    v_old := v_old || jsonb_build_object('vehicle_make', to_jsonb(v_row.vehicle_make));
    v_new := v_new || jsonb_build_object('vehicle_make', to_jsonb(v_make));
  END IF;
  IF v_model IS NOT NULL AND v_model IS DISTINCT FROM v_row.vehicle_model THEN
    v_changed := v_changed || 'vehicle_model'::TEXT;
    v_old := v_old || jsonb_build_object('vehicle_model', to_jsonb(v_row.vehicle_model));
    v_new := v_new || jsonb_build_object('vehicle_model', to_jsonb(v_model));
  END IF;
  IF v_color IS NOT NULL AND v_color IS DISTINCT FROM v_row.vehicle_color THEN
    v_changed := v_changed || 'vehicle_color'::TEXT;
    v_old := v_old || jsonb_build_object('vehicle_color', to_jsonb(v_row.vehicle_color));
    v_new := v_new || jsonb_build_object('vehicle_color', to_jsonb(v_color));
  END IF;

  -- A note append is always a change: appending the same text twice is
  -- still two notes, which is what "add only" means.
  IF v_note IS NOT NULL THEN
    v_changed := v_changed || 'notes_appended'::TEXT;
  END IF;

  IF array_length(v_changed, 1) IS NULL THEN
    -- Every supplied value already equals what is stored. Refused, so no
    -- correction row ever describes a correction in which nothing moved.
    RETURN jsonb_build_object('error', 'no_change');
  END IF;

  -- ── Write ────────────────────────────────────────────────────────
  -- 🔴 chr(10), not an E-string. A backslash escape inside E'' has bitten
  -- this project before (E'\1' is octal, not a backreference), and the
  -- failure mode is an error that names nothing.
  IF v_note IS NOT NULL THEN
    v_notes_after := CASE
      WHEN coalesce(trim(v_row.notes), '') = '' THEN v_note
      ELSE v_row.notes || chr(10) || chr(10) || v_note
    END;
    v_old := v_old || jsonb_build_object('notes', to_jsonb(v_row.notes));
    v_new := v_new || jsonb_build_object('notes', to_jsonb(v_notes_after));
  END IF;

  UPDATE public.violations
     SET violation_type = COALESCE(v_type,  violation_type),
         location       = COALESCE(v_loc,   location),
         vehicle_make   = COALESCE(v_make,  vehicle_make),
         vehicle_model  = COALESCE(v_model, vehicle_model),
         vehicle_color  = COALESCE(v_color, vehicle_color),
         notes          = CASE WHEN v_note IS NULL THEN notes ELSE v_notes_after END,
         corrected_at   = now()
   WHERE id = p_violation_id;

  -- One history row per corrected field.
  IF 'violation_type' = ANY (v_changed) THEN
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, other_description, corrected_by)
    VALUES (p_violation_id, 'violation_type', v_row.violation_type, v_type, v_reason,
            CASE WHEN v_type = 'other' THEN v_desc ELSE NULL END, v_email);
  END IF;
  IF 'location' = ANY (v_changed) THEN
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (p_violation_id, 'location', v_row.location, v_loc, v_reason, v_email);
  END IF;
  IF 'vehicle_make' = ANY (v_changed) THEN
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (p_violation_id, 'vehicle_make', v_row.vehicle_make, v_make, v_reason, v_email);
  END IF;
  IF 'vehicle_model' = ANY (v_changed) THEN
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (p_violation_id, 'vehicle_model', v_row.vehicle_model, v_model, v_reason, v_email);
  END IF;
  IF 'vehicle_color' = ANY (v_changed) THEN
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (p_violation_id, 'vehicle_color', v_row.vehicle_color, v_color, v_reason, v_email);
  END IF;
  IF 'notes_appended' = ANY (v_changed) THEN
    -- new_value is the APPENDED TEXT, not the resulting notes column.
    -- See the table COMMENT; the whole point is that "what did the CA
    -- add" stays answerable.
    INSERT INTO public.violation_corrections
      (violation_id, field, old_value, new_value, reason, corrected_by)
    VALUES (p_violation_id, 'notes_appended', v_row.notes, v_note, v_reason, v_email);
  END IF;

  -- ── One audit row for the whole correction ───────────────────────
  -- Flat old/new, per the Aug 20 EDIT_USER finding: a nested
  -- {field: {old, new}} is unqueryable without knowing the shape.
  INSERT INTO public.audit_logs (
    user_email, action, table_name, record_id, old_values, new_values, notes, created_at
  ) VALUES (
    v_email,
    'VIOLATION_CORRECTED',
    'violations',
    p_violation_id,
    v_old,
    v_new,
    v_reason,
    now()
  );

  RETURN jsonb_build_object(
    'ok',             true,
    'fields',         to_jsonb(v_changed),
    'corrected_at',   now()
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.correct_violation_fields(BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.correct_violation_fields(BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public.correct_violation_fields(BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

COMMENT ON FUNCTION public.correct_violation_fields(BIGINT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) IS
  'The single audited writer for Part B corrections (Dec 21 2026 rulings): reason/type, vehicle make/model/colour, location, and appended notes. company_admin (own company) and admin only. Requires a reason of at least 5 characters. NULL means leave that field alone; there is no way to CLEAR a field in v1. Refuses: a voided violation, a violation whose tow_ticket_generated IS TRUE (the flag, NOT status = ''tow_ticket'' — 5 of 35 towed violations have advanced past that status and would otherwise stay correctable), a reason outside the 17 canonical codes in app/lib/tow-reasons.ts, ''other'' without a description of at least 10 characters, a description supplied without a correction to ''other'', a value over 120 characters, a note over 1000, a field supplied as whitespace, and a call in which nothing would change. Notes are ADD-ONLY: the new text is appended after a blank line and the original is never edited. Writes one violation_corrections row per changed field and exactly one audit row (VIOLATION_CORRECTED) with flat old_values/new_values and the reason in notes, and stamps violations.corrected_at so the list marker is a field read. 🔴 The reason code list is duplicated from TypeScript and is kept in step by a gate that parses both — see scripts/verify-violation-corrections.ts.';
