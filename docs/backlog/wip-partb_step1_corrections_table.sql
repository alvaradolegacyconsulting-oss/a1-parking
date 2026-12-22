-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 1 — violation_corrections table + the row marker
--
-- ONE-TIME. Creates new objects only; it patches no live function body,
-- so it needs no pre-flight. A second apply fails on "already exists",
-- which is the correct and self-explanatory outcome.
--
-- No explicit BEGIN/COMMIT: the Supabase SQL Editor sends a pasted file
-- as one simple query, so it is already one implicit transaction and the
-- first error aborts the whole thing. An explicit wrapper adds nothing
-- and has bitten this project before.
--
-- ── WHY A TABLE AND NOT FOUR AMENDMENT COLUMNS ──────────────────────
-- The ruling requires the full history: field, old value, new value, who,
-- when, and the reason. Columns on `violations` can hold "the last time
-- this changed" and nothing more, so a table is needed regardless;
-- per-field columns on top of it would be duplicate state to keep in
-- step.
--
-- ── AND WHY NOT audit_logs ALONE ────────────────────────────────────
-- The observed-time correction used audit_logs as its history store and
-- it cost a live bug inside a week: audit_logs.record_id is TEXT, so the
-- reader raised 42883 (text = bigint) on every call until step 3b cast
-- it. audit_logs also has no FK and no cascade, so its rows outlive the
-- violations they describe, and a PostgREST read of it silently stops at
-- 1,000 rows. A dedicated table with a real FK fixes all three.
--
-- 🔴 An audit row is STILL written per correction by the step 2 RPC
-- (action VIOLATION_CORRECTED). This table is the queryable history; the
-- audit row is the entry in the global trail. Neither replaces the other.
-- ══════════════════════════════════════════════════════════════════════


-- ── PART 1 — the history table ──────────────────────────────────────
CREATE TABLE public.violation_corrections (
  id             BIGSERIAL PRIMARY KEY,

  -- 🔴 REAL FK WITH CASCADE. The whole reason this is not audit_logs.
  violation_id   BIGINT      NOT NULL
                   REFERENCES public.violations(id) ON DELETE CASCADE,

  -- Which field was corrected. Constrained, because a typo here would
  -- make a correction invisible to every reader that filters on it.
  field          TEXT        NOT NULL,

  -- The value before. NULL is legitimate: a field that was empty.
  old_value      TEXT,

  -- 🔴 FOR field = 'notes_appended' THIS IS THE APPENDED TEXT, not the
  -- resulting notes column. The ruling is that the original note is
  -- never edited, so the full resulting value is always
  -- old_value || separator || new_value and is reconstructible. Storing
  -- the concatenation instead would make "what did the CA actually add"
  -- unanswerable, which is the only interesting question here.
  new_value      TEXT        NOT NULL,

  -- The CA's required reason for correcting. Not the violation's reason.
  reason         TEXT        NOT NULL,

  -- 🔴 THE 'Other' DESCRIPTION, per the Dec 21 ruling: when a reason is
  -- corrected TO 'other', its >= 10 character description is stored HERE
  -- and shown as the reason's description. It is NOT appended to
  -- violations.notes -- notes stay add-only and independent.
  other_description TEXT,

  corrected_by   TEXT        NOT NULL,
  corrected_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Only the fields the ruling makes correctable, plus the notes append.
  -- plate / property / observed_at / photos are deliberately absent:
  -- observed_at has its own CA correction and photos have add/hide.
  CONSTRAINT violation_corrections_field_check CHECK (
    field IN ('violation_type', 'location',
              'vehicle_make', 'vehicle_model', 'vehicle_color',
              'notes_appended')
  ),

  -- A reason that is whitespace is not a reason.
  CONSTRAINT violation_corrections_reason_present CHECK (
    length(trim(reason)) > 0
  ),

  -- 🔴 WRITTEN NULL-SAFE ON PURPOSE. A CHECK rejects a row only when it
  -- evaluates to FALSE -- UNKNOWN passes. `field` and `new_value` are
  -- NOT NULL so neither comparison below can be UNKNOWN, and the
  -- other_description IS NULL arm is explicit rather than relying on a
  -- comparison against NULL doing the right thing.
  CONSTRAINT violation_corrections_other_description_scope CHECK (
    other_description IS NULL
    OR (field = 'violation_type'
        AND new_value = 'other'
        AND length(trim(other_description)) >= 10)
  )
);

-- The history reader filters by violation_id on every call.
CREATE INDEX violation_corrections_violation_id_idx
  ON public.violation_corrections (violation_id, corrected_at DESC);

COMMENT ON TABLE public.violation_corrections IS
  'Append-only history of company-admin corrections to a violation''s reason, vehicle details, location, and appended notes (Part B of the Dec 12 2026 scope, ruled Dec 21). One row per field per correction. Never updated and never deleted except by the FK cascade when its violation is deleted. Written only by correct_violation_fields(); read only by get_violation_corrections(). Carries no grant to anon or authenticated and has RLS enabled with NO policies, so the DEFINER functions are the only access path. For field = ''notes_appended'', new_value is the text that was APPENDED, not the resulting notes column.';

COMMENT ON COLUMN public.violation_corrections.other_description IS
  'The >= 10 character description required when a reason is corrected TO ''other'' (Dec 21 ruling). Shown as the reason''s description wherever the reason is displayed. Deliberately NOT appended to violations.notes: notes are add-only and independent, and the create form''s own ''other'' path still puts its description in notes, so a reader resolves the description as "latest correction to other, else notes".';


-- ── PART 2 — deny-all posture ───────────────────────────────────────
-- 🔴 RLS ENABLED WITH NO POLICIES = deny all, for every role that is
-- subject to RLS. The table owner and SECURITY DEFINER functions owned
-- by it are not subject to it, which is exactly the intended access
-- path. service_role bypasses RLS and keeps its grant so the UAT can
-- clean up after itself.
ALTER TABLE public.violation_corrections ENABLE ROW LEVEL SECURITY;

-- Standing rule in this project: REVOKE anon on every new public-schema
-- table, explicitly, rather than trusting a default.
REVOKE ALL ON public.violation_corrections FROM anon;
REVOKE ALL ON public.violation_corrections FROM authenticated;
REVOKE ALL ON SEQUENCE public.violation_corrections_id_seq FROM anon;
REVOKE ALL ON SEQUENCE public.violation_corrections_id_seq FROM authenticated;


-- ── PART 3 — the row marker ─────────────────────────────────────────
-- 🔴 A FIELD READ, NOT A JOIN. Same reasoning as
-- observed_at_corrected_at: a list card would otherwise need a second
-- query per render, and audit_logs-style reads stop silently at 1,000
-- rows -- so a join-based marker would stop appearing on the OLDEST
-- corrections first, which is backwards for a tamper marker.
--
-- ONE shared column rather than one per field: the lists only need to
-- say THAT this violation was corrected. WHICH fields, and to what,
-- comes from the table on the detail views.
ALTER TABLE public.violations ADD COLUMN corrected_at TIMESTAMPTZ;

COMMENT ON COLUMN public.violations.corrected_at IS
  'Set by correct_violation_fields() when a company admin corrects any of this violation''s reason, vehicle details, location, or appends a note. NULL means never corrected. Exists so the "Corrected" marker on a list card is a field read rather than a per-row join against violation_corrections. Carries no column grant: only the RPC writes it. The table remains the record of WHAT changed; this column only says THAT something did.';

-- 🔴 THERE IS DELIBERATELY NO COLUMN-LEVEL REVOKE HERE, because one
-- would not work and would read as protection that is not there.
--
-- MEASURED on a throwaway Postgres 16, 2026-12-21, rather than assumed:
--   GRANT INSERT, UPDATE ON t TO authenticated;
--   REVOKE UPDATE (corrected_at) ON t FROM authenticated;
--   -- as authenticated: UPDATE t SET corrected_at = now();  -> UPDATE 1
--   -- pg_class.relacl:   authenticated=arw/postgres
--   -- pg_attribute.attacl for that column: (none)
-- A column-level REVOKE cannot narrow a table-level grant. It is
-- accepted, changes nothing, and leaves no trace in the catalog.
-- public.violations carries exactly that table-level grant, from
-- migrations/20260722_grant_remediation_deny_by_default.sql:
--   GRANT INSERT, UPDATE ON public.violations TO authenticated;
--
-- SO WHAT ACTUALLY PROTECTS THIS COLUMN:
--   • CONFIRMED rows -- B178. Every UPDATE policy on violations gates on
--     is_confirmed = false, so a confirmed row cannot be updated through
--     RLS at all. Step 0 proves this before anything here is relied on.
--   • DRAFT rows -- nothing but the application. An in-scope role can
--     set this column directly on a draft of its own. The consequence is
--     a cosmetic false "Corrected" marker on a row that is not yet an
--     evidence record; it cannot forge a history row, because
--     violation_corrections denies every role that is subject to RLS.
--
-- Narrowing it properly means revoking the table-level UPDATE and
-- re-granting column by column, which would touch every draft write path
-- in the product. That is a separate piece of work, filed, not smuggled
-- into this step. The same is true of observed_at, whose own COMMENT
-- currently claims it "carries no column grant" -- that claim is wrong in
-- the same way and is corrected in step 1b.
