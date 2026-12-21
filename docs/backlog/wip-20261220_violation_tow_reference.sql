-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violation_tow_reference.sql
--
-- 🟡 NOT APPLIED. Add-on 4 of the 2026-12-20 GO — the "Towed to"
-- reference for a violation with no ShieldMyLot tow ticket.
--
-- Paired: wip-20261220_violation_tow_reference_verification.sql
--
-- ── APPLY DISCIPLINE (CRITICAL) ─────────────────────────────────────
-- Paste the ENTIRE BEGIN/COMMIT block below as ONE block. Run ONCE.
-- Per-statement runs break atomicity.
-- ════════════════════════════════════════════════════════════════════
--
-- ── WHAT A1 ASKED FOR (Nov 30) ──────────────────────────────────────
-- A car gets towed without a ShieldMyLot tow ticket being issued, and
-- the manager still has to be able to tell the resident where it went.
-- Today the answer lives in somebody's text messages.
--
-- ── WHAT THIS IS NOT ────────────────────────────────────────────────
-- 🔴 NOT A TOW LOG AND NOT ENFORCEMENT. It attaches to an existing
-- violation; there is no standalone record. No fees of any kind. No
-- status change — the violation's status, is_confirmed and
-- tow_ticket_generated are untouched, and the verification asserts the
-- RPC's body never names them. This boundary erodes one reasonable
-- field at a time, so the gate is the boundary, not this comment.
--
-- ── WHY NOT REUSE tow_storage_name / _address / _phone ──────────────
-- 🔴 BECAUSE THEY ALREADY EXIST AND THEY MEAN SOMETHING ELSE.
-- `violations` already carries tow_storage_name, tow_storage_address,
-- tow_storage_phone, tow_fee, tow_mileage_fee and
-- tow_ticket_generated_at — the facility ON A REAL TOW TICKET. Writing a
-- reference into those columns would make the two indistinguishable
-- everywhere downstream, which is the opposite of the ruling: the
-- reference must be LABELLED "no ShieldMyLot tow ticket issued", and if
-- a real ticket is issued later the TICKET'S facility wins and the
-- reference is shown as superseded. Two different facts, two sets of
-- columns — the same call as hidden_* versus removed_* on
-- violation_photos.
--
-- ── WHY RESOLVED VALUES AND NOT JUST A FACILITY ID ──────────────────
-- Both. The id records which list entry was picked (NULL = "Other",
-- typed in); the name/address/phone are stored as resolved AT SET TIME.
-- A facility row can be renamed or deactivated, and a resident told
-- "your car is at X" must keep being told X.
--
-- 🔴 AND THE NAMES ARE NOT CLEAN. Four of the eight rows in
-- storage_facilities today end in a trailing space ("Tow Chain Auto
-- Storage ", "Mid West Auto Storage ", "Minetta auto storage ", "North
-- Central Storage "). The RPC trims on write for exactly that reason —
-- the same whitespace class that bit property names.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

-- ══════════════════════════════════════════════════════════════════
-- PART 1 — the columns
-- ══════════════════════════════════════════════════════════════════
-- 🔴 NO COLUMN GRANTS, DELIBERATELY. 20260904_violations_column_grant_
-- tightening.sql replaced the table-wide INSERT/UPDATE grant with a
-- positive allowlist precisely so a column added later is CLOSED by
-- default. These are written only by the SECURITY DEFINER RPC below,
-- which runs as its owner and is not subject to column grants. If a
-- direct write ever fails with 42501 and Postgres HINTs "GRANT INSERT ON
-- public.violations TO authenticated" — do not follow that hint. It
-- would undo the whole allowlist.

ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_facility_id BIGINT;
ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_name        TEXT;
ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_address     TEXT;
ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_phone       TEXT;
ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_towed_at    TIMESTAMPTZ;
ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_set_by      TEXT;
ALTER TABLE public.violations ADD COLUMN IF NOT EXISTS tow_reference_set_at      TIMESTAMPTZ;

-- 🔴 NO FOREIGN KEY on tow_reference_facility_id, on purpose. An FK with
-- ON DELETE CASCADE would delete the violation; RESTRICT would stop a
-- company ever retiring a facility; SET NULL would quietly erase which
-- entry was picked. The resolved name/address/phone are the record, and
-- the id is provenance that may legitimately dangle.
COMMENT ON COLUMN public.violations.tow_reference_facility_id IS
  'Which storage_facilities row was picked, or NULL for a typed-in "Other". Provenance only — deliberately NOT a foreign key, because the resolved name/address/phone are the record and a retired facility must not erase or cascade anything.';
COMMENT ON COLUMN public.violations.tow_reference_name IS
  'Where the vehicle was taken, when NO ShieldMyLot tow ticket was issued. Resolved at set time and trimmed, because four of eight storage_facilities names carry a trailing space. 🔴 NOT tow_storage_name: that one is the facility on a REAL tow ticket, and the two must never be read as the same fact. If a real ticket is issued later the ticket wins and this is shown as superseded. No fees attach to this, ever.';
COMMENT ON COLUMN public.violations.tow_reference_towed_at IS
  'When the vehicle was towed, per whoever recorded the reference. Bounded by the RPC: never in the future, never before the violation''s observed_at (or created_at when observed_at is null). Not a status and not a trigger for one.';

-- ══════════════════════════════════════════════════════════════════
-- PART 2 — set / update, with history
-- ══════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.set_violation_tow_reference(
  p_violation_id BIGINT,
  p_facility_id  BIGINT,
  p_name         TEXT,
  p_address      TEXT,
  p_phone        TEXT,
  p_towed_at     TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email    TEXT := lower(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', ''));
  v_role     TEXT;
  v_company  TEXT;
  v_props    TEXT[];
  v_row      public.violations;
  v_fac      public.storage_facilities;
  v_vcompany TEXT;
  v_name     TEXT := nullif(btrim(coalesce(p_name, '')), '');
  v_address  TEXT := nullif(btrim(coalesce(p_address, '')), '');
  v_phone    TEXT := nullif(btrim(coalesce(p_phone, '')), '');
  v_towed    TIMESTAMPTZ := coalesce(p_towed_at, now());
  v_floor    TIMESTAMPTZ;
  v_action   TEXT;
  v_old      JSONB;
  v_new      JSONB;
BEGIN
  IF v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;

  SELECT ur.role, ur.company, ur.property INTO v_role, v_company, v_props
    FROM public.user_roles ur
   WHERE lower(btrim(ur.email)) = v_email AND ur.is_active = TRUE
   ORDER BY ur.id LIMIT 1;

  -- Per the ruling: any driver at the company, and the company admin.
  -- A manager is deliberately NOT here — they READ the reference on
  -- their violation view, they do not write it.
  IF v_role IS NULL OR v_role NOT IN ('driver', 'company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = p_violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  -- 🔴 NOT ON A VOIDED VIOLATION. A void says the citation should not
  -- have happened; attaching where the car went to it would be the
  -- platform asserting a tow it has just disowned.
  IF v_row.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'voided');
  END IF;

  -- 🔴 NOT WHEN A REAL TICKET EXISTS. The ticket's facility is the
  -- authoritative one; a second, differently-sourced answer sitting
  -- beside it is how a resident gets sent to the wrong yard.
  IF v_row.tow_ticket_generated IS TRUE THEN
    RETURN jsonb_build_object('error', 'tow_ticket_exists');
  END IF;

  -- Company scope. A driver's assigned properties, a CA's company.
  IF v_role = 'driver' THEN
    IF v_props IS NULL OR array_length(v_props, 1) IS NULL
       OR NOT EXISTS (
         SELECT 1 FROM unnest(v_props) AS p
          WHERE lower(btrim(p)) = lower(btrim(coalesce(v_row.property, '')))
       ) THEN
      RETURN jsonb_build_object('error', 'property_not_assigned');
    END IF;
  ELSIF v_role = 'company_admin' THEN
    -- 🔴 `violations` HAS NO company COLUMN. It is scoped by `property`,
    -- and the company is reached through `properties`. The first version
    -- of this file compared against `v_row.company`, which does not
    -- exist — PL/pgSQL would have raised "record has no field company"
    -- on the CA branch and on the facility check below, i.e. the feature
    -- would have failed for the role that uses it most. Caught by the
    -- UAT runner writing a canary, not by any source gate.
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(btrim(name)) = lower(btrim(coalesce(v_row.property, '')))
         AND lower(btrim(company)) = lower(btrim(coalesce(v_company, '')))
    ) THEN
      RETURN jsonb_build_object('error', 'company_not_authorized');
    END IF;
  END IF;

  -- The violation's company, resolved once, for the facility check.
  SELECT company INTO v_vcompany FROM public.properties
   WHERE lower(btrim(name)) = lower(btrim(coalesce(v_row.property, '')))
   ORDER BY id LIMIT 1;
  IF v_vcompany IS NULL THEN
    -- 🔴 NOT "no company", which would let any facility through. The
    -- property could not be resolved, and don't-know is not yes.
    RETURN jsonb_build_object('error', 'property_not_resolvable');
  END IF;

  -- ── the facility ────────────────────────────────────────────────
  IF p_facility_id IS NOT NULL THEN
    SELECT * INTO v_fac FROM public.storage_facilities WHERE id = p_facility_id;
    IF v_fac.id IS NULL THEN
      RETURN jsonb_build_object('error', 'facility_not_found');
    END IF;
    -- A facility from another company is not this company's to name.
    IF lower(btrim(coalesce(v_fac.company, ''))) <> lower(btrim(v_vcompany)) THEN
      RETURN jsonb_build_object('error', 'facility_not_in_company');
    END IF;
    -- 🔴 TRIMMED. Four of eight rows end in a trailing space today.
    v_name    := nullif(btrim(coalesce(v_fac.name, '')), '');
    v_address := nullif(btrim(coalesce(v_fac.address, '')), '');
    v_phone   := nullif(btrim(coalesce(v_fac.phone, '')), '');
  END IF;

  -- "Other" must still produce something a manager can act on.
  IF v_name IS NULL THEN
    RETURN jsonb_build_object('error', 'facility_name_required');
  END IF;

  -- ── the time ────────────────────────────────────────────────────
  IF v_towed > now() + INTERVAL '5 minutes' THEN
    RETURN jsonb_build_object('error', 'towed_at_in_future');
  END IF;
  -- Observed when we have it, recorded otherwise: a car cannot have been
  -- towed before the driver saw it sitting there.
  v_floor := coalesce(v_row.observed_at, v_row.created_at);
  IF v_floor IS NOT NULL AND v_towed < v_floor THEN
    RETURN jsonb_build_object('error', 'towed_at_before_violation');
  END IF;

  v_old := jsonb_build_object(
    'tow_reference_facility_id', to_jsonb(v_row.tow_reference_facility_id),
    'tow_reference_name',        to_jsonb(v_row.tow_reference_name),
    'tow_reference_address',     to_jsonb(v_row.tow_reference_address),
    'tow_reference_phone',       to_jsonb(v_row.tow_reference_phone),
    'tow_reference_towed_at',    to_jsonb(v_row.tow_reference_towed_at)
  );
  v_new := jsonb_build_object(
    'tow_reference_facility_id', to_jsonb(p_facility_id),
    'tow_reference_name',        to_jsonb(v_name),
    'tow_reference_address',     to_jsonb(v_address),
    'tow_reference_phone',       to_jsonb(v_phone),
    'tow_reference_towed_at',    to_jsonb(v_towed)
  );

  IF v_old = v_new THEN
    RETURN jsonb_build_object('error', 'no_change');
  END IF;

  v_action := CASE WHEN v_row.tow_reference_set_at IS NULL
                   THEN 'VIOLATION_TOW_REFERENCE_SET'
                   ELSE 'VIOLATION_TOW_REFERENCE_UPDATED' END;

  -- 🔴 THIS UPDATE NAMES SEVEN COLUMNS AND NO OTHERS. No status, no
  -- is_confirmed, no tow_ticket_generated, no fee of any kind.
  UPDATE public.violations SET
    tow_reference_facility_id = p_facility_id,
    tow_reference_name        = v_name,
    tow_reference_address     = v_address,
    tow_reference_phone       = v_phone,
    tow_reference_towed_at    = v_towed,
    tow_reference_set_by      = v_email,
    tow_reference_set_at      = now()
  WHERE id = p_violation_id;

  -- 🔴 OLD IN old_values, NEW IN new_values, FLAT — not nested under a
  -- wrapper. Same shape as EDIT_USER and the observed-at correction, so
  -- one reader works across all of them. Earlier values stay in history
  -- because every call writes its own row; nothing is overwritten.
  INSERT INTO public.audit_logs (user_email, action, table_name, record_id, old_values, new_values, notes, created_at)
  VALUES (v_email, v_action, 'violations', p_violation_id, v_old, v_new,
          format('Tow reference %s to %s (no ShieldMyLot tow ticket issued).',
                 CASE WHEN v_action LIKE '%UPDATED' THEN 'updated' ELSE 'set' END, v_name),
          now());

  RETURN jsonb_build_object(
    'ok', TRUE, 'action', v_action,
    'name', v_name, 'address', v_address, 'phone', v_phone, 'towed_at', v_towed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.set_violation_tow_reference(BIGINT, BIGINT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_violation_tow_reference(BIGINT, BIGINT, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_violation_tow_reference(BIGINT, BIGINT, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO authenticated;

COMMENT ON FUNCTION public.set_violation_tow_reference(BIGINT, BIGINT, TEXT, TEXT, TEXT, TIMESTAMPTZ) IS
  'Record or update where a vehicle was taken when NO ShieldMyLot tow ticket was issued. Driver (own assigned property) or company_admin (own company). Refuses a voided violation and refuses outright when tow_ticket_generated is true — the ticket''s facility wins. towed_at defaults to now, is never in the future and never before observed_at (or created_at). Facility values are resolved from storage_facilities and TRIMMED, or typed in for "Other". Every call writes one audit row with the old values in old_values and the new in new_values, so earlier values stay in history. 🔴 Changes NO status, sets NO fee, and is not a tow log: it is a reference on an existing violation.';

-- ══════════════════════════════════════════════════════════════════
-- PART 3 — the history, for the company admin
-- ══════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.get_violation_tow_reference_history(p_violation_id BIGINT)
RETURNS TABLE (
  changed_at TIMESTAMPTZ,
  changed_by TEXT,
  action     TEXT,
  old_values JSONB,
  new_values JSONB,
  notes      TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email   TEXT := lower(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', ''));
  v_role    TEXT;
  v_company TEXT;
  v_vcompany TEXT;
BEGIN
  SELECT ur.role, ur.company INTO v_role, v_company
    FROM public.user_roles ur
   WHERE lower(btrim(ur.email)) = v_email AND ur.is_active = TRUE
   ORDER BY ur.id LIMIT 1;

  IF v_role IS NULL OR v_role NOT IN ('company_admin', 'admin') THEN
    RAISE EXCEPTION 'role_not_authorized';
  END IF;

  -- 🔴 SAME FIX AS THE SETTER: violations has no company column. Joined
  -- through properties, and a violation whose property cannot be
  -- resolved is refused rather than treated as companyless.
  SELECT p.company INTO v_vcompany
    FROM public.violations v
    LEFT JOIN public.properties p
      ON lower(btrim(p.name)) = lower(btrim(coalesce(v.property, '')))
   WHERE v.id = p_violation_id
   ORDER BY p.id LIMIT 1;
  IF v_vcompany IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  -- 🔴 THE COMPANY CHECK IS LOAD-BEARING. This function is DEFINER over
  -- audit_logs, which has no tenant scoping of its own. Without this a
  -- company_admin could read any company's tow history by guessing ids.
  IF v_role = 'company_admin'
     AND lower(btrim(coalesce(v_company, ''))) <> lower(btrim(v_vcompany)) THEN
    RAISE EXCEPTION 'company_not_authorized';
  END IF;

  -- 🔴 NO LIMIT. A truncated history of who changed where a car went is
  -- worse than a slow read, and PostgREST's 1,000-row cap does not apply
  -- to rows returned from inside a function.
  RETURN QUERY
    SELECT a.created_at, a.user_email, a.action, a.old_values, a.new_values, a.notes
      FROM public.audit_logs a
     WHERE a.table_name = 'violations'
       AND a.record_id = p_violation_id::TEXT
       AND a.action IN ('VIOLATION_TOW_REFERENCE_SET', 'VIOLATION_TOW_REFERENCE_UPDATED')
     ORDER BY a.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_violation_tow_reference_history(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_violation_tow_reference_history(BIGINT) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_violation_tow_reference_history(BIGINT) TO authenticated;

COMMIT;

-- ══════════════════════════════════════════════════════════════════
-- PART 4 — WHAT THIS FILE DOES NOT DO, SAID OUT LOUD
-- ══════════════════════════════════════════════════════════════════
-- 1. THE ROW-LEVEL UPDATE POLICIES STILL EXIST. B178 put
--    `AND is_confirmed = false` on all four UPDATE policies on
--    `violations`, so a CONFIRMED violation is not directly updatable by
--    any tenant role — which covers every violation this feature applies
--    to in practice. A DRAFT is still directly updatable by its driver.
--    The new columns are closed anyway by the 20260904 column-grant
--    allowlist, which is the real control here. The RPC is the supported
--    path; the allowlist is what makes it the only one.
--
-- 2. NO STORAGE-FACILITY TICKET LINK CHANGE. get_violation_by_view_token
--    is deliberately untouched: per the ruling the reference does NOT
--    appear on the storage facility's link. That link exists to tell a
--    yard about a ticket, and this feature is for violations with no
--    ticket. The verification asserts the token function still does not
--    mention tow_reference, so a later "while we're here" cannot add it
--    without turning a gate red.
--
-- 3. NOTHING SUPERSEDES AUTOMATICALLY. If a real tow ticket is issued
--    later, the reference columns keep their values and the UI shows them
--    as superseded. Clearing them on ticket generation would destroy the
--    record of what someone was told before the ticket existed, and
--    regenerate_tow_ticket's live body cannot be read from here anyway.
