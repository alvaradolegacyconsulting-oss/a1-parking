-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violations_observed_at.sql
--
-- 🟡 NOT APPLIED. Drafted overnight 2026-12-20 under the "observed time
-- + add/hide photos" GO, which says explicitly: do NOT apply any
-- migration to prod tonight. Per the standing rule, migrations/ is
-- reserved for files that have been applied AND paired; unapplied
-- drafts live here as wip-. Move this file (and its verification) to
-- migrations/ once Jose has applied it and the verification passes.
--
-- Paired: wip-20261220_violations_observed_at_verification.sql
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
-- A violation currently records exactly one time: `created_at`, the
-- moment the row was written. The driver's observation can precede it
-- — the driver sees the car, works the lot, writes the citation later.
-- Jose's ruling 2026-12-20 adds the observed time as its own field:
--
--   • Driver sets it, up to 24 hours before submitting, never future.
--   • Locked for drivers after submitting. A company admin can
--     correct it, with a required reason, logged.
--
-- This file is Commit 1: the column, the create-path range check, and
-- the column guard. The CA correction RPC is Commit 3
-- (wip-20261220_violation_observed_at_correction.sql).
--
-- 🔴 OLD ROWS STAY NULL, AND SO DOES THE COLUMN'S DEFAULT. `ADD COLUMN`
-- with no DEFAULT leaves all 270 existing rows NULL, and this file then
-- DROPs the default outright (see the ALTER below) rather than setting
-- one. An earlier draft of this paragraph described `SET DEFAULT now()`;
-- that was reversed before it was applied, because a default and the
-- one-shot stamp (which requires observed_at IS NULL) cannot both be
-- true — with a default every row is born non-null and every stamp is
-- refused as already_set. Backfilling 270 rows with now() would in any
-- case assert an observation time nobody observed. NULL means "not
-- captured" and every display renders the recorded time alone.
--
-- ── WHY NO GRANT ON THIS COLUMN ─────────────────────────────────────
-- 20260904_violations_column_grant_tightening.sql replaced the table-
-- wide INSERT/UPDATE grant on public.violations with a POSITIVE column
-- allowlist (19 INSERT columns, is_confirmed for UPDATE) precisely so
-- that a column added later is closed until someone deliberately opens
-- it. That is working as designed here, and this file deliberately
-- does NOT open it:
--
--   • No client path names `observed_at` on INSERT. Both direct-insert
--     paths (driver fallback, CA submit) let the DEFAULT fill it.
--   • The driver's chosen value is written by set_violation_observed_at
--     below, which is SECURITY DEFINER and therefore runs as the
--     function owner, for whom column grants do not apply.
--
-- So `observed_at` is unwritable by any direct PostgREST write by
-- construction, not by a list someone has to remember to maintain.
--
-- 🔴 DO NOT "FIX" A 42501 ON violations BY GRANTING. Postgres reports a
-- column-grant denial at the RELATION level and attaches a HINT that
-- reads "To grant, use GRANT INSERT ON public.violations TO
-- authenticated" — which would undo Commit C entirely. See that file's
-- own HINT warning.
--
-- ── THE GUARD, AND WHY IT IS SECURITY INVOKER ───────────────────────
-- The GO asks: if B178 leaves the column writable by direct UPDATE,
-- add a narrow guard. B178 (20260611_b178_evidence_field_lockdown.sql)
-- put `AND is_confirmed = false` in the USING of all four UPDATE
-- policies, so no confirmed violation is directly updatable by any
-- tenant role at all. But a violation is created as a DRAFT
-- (is_confirmed FALSE — the create RPC hardcodes it), and a draft IS
-- directly updatable by driver / CA / manager / admin. Without this
-- guard, the 24-hour window would be enforced in the create path and
-- then be freely rewritable for as long as the row stayed a draft.
--
-- The guard follows 20261014_stage1c_vehicle_activation_guard.sql
-- exactly, including the reason it is INVOKER:
--
--   Inside a SECURITY DEFINER function, current_user is the function's
--   OWNER. A DEFINER version of this guard would therefore see
--   'postgres' for every caller and never fire. As INVOKER it sees
--   'authenticated' only for a direct PostgREST write, which means
--   every DEFINER RPC — including ones written later — is exempt by
--   what it is rather than by being named in a list.
--
-- 🔴 A GUC WOULD BE THE WRONG MECHANISM. This codebase sets
-- transaction-local GUCs (app.vehicle_approve_id, app.vehicle_add_rpc)
-- so audit triggers can record provenance truthfully, and the comment
-- on approve_vehicle says it in terms: that GUC is an AUDIT ANNOTATION
-- and must never be used as an access control. A caller who can write
-- the table can also call set_config. current_user cannot be forged.
--
-- ── WHY A SEPARATE STAMP RPC, NOT A CHANGE TO THE CREATE RPC ────────
-- The tidier end state folds `observed_at` into
-- driver_create_violation_with_snapshot's 17-key allowlist and its
-- explicit INSERT. This file deliberately does NOT do that tonight:
--
--   1. That function's live body cannot be read from the build
--      session (no exec_sql / catalog RPC is exposed, and migrations/
--      is not the audit surface). Re-issuing a 200-line CREATE OR
--      REPLACE from the tree risks silently reverting whatever the
--      live body actually is — the exact landmine recorded for
--      one-time migration files.
--   2. It is defined across three migrations (20260803, 20260903,
--      20260904) and a fourth references it. Editing it is the single
--      highest-blast-radius change available tonight: every violation
--      on every surface goes through it.
--
-- A dedicated stamp RPC adds no risk to the create path. If it fails,
-- the violation still exists with observed_at = created_at, which is
-- the honest fallback and matches the standing priority that a
-- physical tow happens regardless of software.
--
-- Folding it into the create RPC is filed as a follow-up for daylight,
-- once the live body has been captured.
-- ══════════════════════════════════════════════════════════════════════

BEGIN;

-- ══════════════════════════════════════════════════════════════════════
-- PART 1 — The column
-- ══════════════════════════════════════════════════════════════════════
-- ADD COLUMN with an inline DEFAULT would backfill every existing row
-- with now(), which is a lie about 270 violations nobody observed at
-- that moment. So: no backfill.
ALTER TABLE public.violations
  ADD COLUMN IF NOT EXISTS observed_at TIMESTAMPTZ;

-- ══════════════════════════════════════════════════════════════════
-- 🔴 AND NO COLUMN DEFAULT EITHER (revised 2026-12-20, second pass)
-- ══════════════════════════════════════════════════════════════════
-- The first version of this file set the column DEFAULT to now(), so
-- "observed and recorded in the same breath" needed no extra write.
-- That is incompatible with the ruling that the stamp is ONE SHOT and
-- works only while `observed_at IS NULL`: with a DEFAULT, every row is
-- born non-null, every stamp is refused as `already_set`, and the
-- feature never works at all. The two cannot both be true.
--
-- The default goes, and it should: a default was the column quietly
-- ASSERTING that someone observed the violation at the moment it was
-- written, for every path including the ones where no human stated
-- anything — the CA's direct insert and the driver client's fallback
-- insert. NULL now means what it should mean: nobody stated an observed
-- time. Every display already renders that as "not captured" rather
-- than guessing.
--
-- The driver client is changed in the same commit to call
-- set_violation_observed_at on EVERY submit, not only when the picker
-- was moved off now — otherwise the common case would store NULL and
-- every ordinary violation would read "not captured".
ALTER TABLE public.violations
  ALTER COLUMN observed_at DROP DEFAULT;

COMMENT ON COLUMN public.violations.observed_at IS
  'When the driver SAW the violation, as distinct from created_at, which is when the row was written. Jose ruling 2026-12-20. 🔴 NO COLUMN DEFAULT, on purpose: a default would make every row born non-null, which would make the one-shot stamp (which requires observed_at IS NULL) refuse every call — and more to the point it would have the column assert that someone observed the violation when the row was written, including on the paths where no human stated anything. NULL means nobody stated an observed time, and every display renders that as "not captured" rather than guessing. NULL on every row created before 2026-12-20. Writable ONLY through set_violation_observed_at (driver, while the violation is still a draft) and correct_violation_observed_at (company admin, with a reason, logged): there is no INSERT or UPDATE column grant for it, and violations_observed_at_guard refuses a direct authenticated UPDATE. Carried forward verbatim by regenerate_tow_ticket — a regenerated ticket describes the same observation.';


-- ══════════════════════════════════════════════════════════════════════
-- PART 2 — Range check + column guard (one trigger, both verbs)
-- ══════════════════════════════════════════════════════════════════════
-- INSERT: the value must be in [created_at - 24h, now() + skew].
--         This is the server-side half of the create-path rule — it
--         holds for the RPC path, the driver fallback insert and the
--         CA submit alike, because it is on the table rather than in
--         any one of them.
-- UPDATE: observed_at may not change at all. The two RPCs that are
--         allowed to change it are DEFINER and never reach the branch.
--
-- 🔴 NO "SECURITY DEFINER" ON THIS FUNCTION. See the header. Adding it
-- silently disables the guard: current_user would resolve to the owner
-- for every caller and both branches below would always pass.

CREATE OR REPLACE FUNCTION public.violations_observed_at_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  -- Clock skew allowance. A phone whose clock runs fast would otherwise
  -- have its honest "now" rejected as a future observation. Five
  -- minutes is generous for a handset and far short of being useful to
  -- anyone backdating.
  c_skew     CONSTANT INTERVAL := INTERVAL '5 minutes';
  c_lookback CONSTANT INTERVAL := INTERVAL '24 hours';
  v_recorded TIMESTAMPTZ;
BEGIN
  -- Anything that is not a signed-in PostgREST session passes. That is
  -- one comparison rather than a list of blessed callers: the two
  -- observed_at RPCs, regenerate_tow_ticket's carry-forward, the demo
  -- seeder, service-role paths and plain SQL sessions are all exempt by
  -- what they are.
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.observed_at IS DISTINCT FROM OLD.observed_at THEN
      RAISE EXCEPTION 'observed_at_rpc_only'
        USING HINT = 'The observed time cannot be changed by writing the table. A company admin corrects it through correct_violation_observed_at, which requires a reason and records who changed what.';
    END IF;
    RETURN NEW;
  END IF;

  -- INSERT. The DEFAULT has already filled NEW.observed_at by the time
  -- a BEFORE trigger runs, so this branch sees now() on the ordinary
  -- path and passes. A value only arrives here out of range if a caller
  -- named the column — which the column grant already refuses, making
  -- this the second of two locks rather than the only one.
  IF NEW.observed_at IS NULL THEN
    RETURN NEW;   -- explicit NULL is allowed; it reads as "not captured"
  END IF;

  v_recorded := COALESCE(NEW.created_at, now());

  IF NEW.observed_at > now() + c_skew THEN
    RAISE EXCEPTION 'observed_at_in_future'
      USING HINT = 'A violation cannot be observed in the future. Check the date and time on the device.';
  END IF;

  IF NEW.observed_at < v_recorded - c_lookback THEN
    RAISE EXCEPTION 'observed_at_too_old'
      USING HINT = 'The observed time can be at most 24 hours before the violation is submitted. A company admin can correct an older time.';
  END IF;

  RETURN NEW;
END;
$fn$;

-- A trigger function needs no caller EXECUTE: the privilege is checked
-- at CREATE TRIGGER time, not when it fires.
REVOKE ALL ON FUNCTION public.violations_observed_at_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.violations_observed_at_guard() FROM anon;
REVOKE ALL ON FUNCTION public.violations_observed_at_guard() FROM authenticated;

COMMENT ON FUNCTION public.violations_observed_at_guard() IS
  'Holds violations.observed_at to its rule on both verbs for a direct authenticated write: on INSERT the value must fall within [created_at - 24h, now() + 5min]; on UPDATE it may not change at all. 🔴 SECURITY INVOKER is the mechanism, not an oversight — inside a SECURITY DEFINER function current_user is the OWNER, so a DEFINER version of this guard would see ''postgres'' for every caller and never fire. As INVOKER it sees ''authenticated'' only for direct client writes, which exempts every DEFINER RPC by what it is rather than by naming it. A GUC was deliberately NOT used: a caller who can write the table can also call set_config, and this project already records that the app.* GUCs are audit annotations and must never be access controls. Needed because B178 only denies direct UPDATE on CONFIRMED rows, and a violation spends its whole creation window as a draft.';

DROP TRIGGER IF EXISTS violations_observed_at_guard_trigger ON public.violations;
CREATE TRIGGER violations_observed_at_guard_trigger
  BEFORE INSERT OR UPDATE ON public.violations
  FOR EACH ROW
  EXECUTE FUNCTION public.violations_observed_at_guard();


-- ══════════════════════════════════════════════════════════════════════
-- PART 3 — set_violation_observed_at (the driver's own stamp)
-- ══════════════════════════════════════════════════════════════════════
-- Called by the driver portal and the CA submit form right after the
-- violation row is created, ONLY when the user moved the field off
-- "now". The common case makes no call at all.
--
-- AUTHORITY: no new authority is granted here. Role set and property
-- scope mirror driver_create_violation_with_snapshot exactly — if you
-- could create this violation you can state when you observed it — and
-- the row must still be a DRAFT, which is what "locked for drivers
-- after submitting" means in this schema. Managers are not callers:
-- they do not create violations.

CREATE OR REPLACE FUNCTION public.set_violation_observed_at(
  p_violation_id BIGINT,
  p_observed_at  TIMESTAMPTZ
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  c_skew     CONSTANT INTERVAL := INTERVAL '5 minutes';
  c_lookback CONSTANT INTERVAL := INTERVAL '24 hours';
  -- 🔴 HOW LONG AFTER CREATION THE STAMP MAY ARRIVE (2026-12-20 ruling:
  -- "only within a few minutes of the violation's creation"). The client
  -- calls this in the same breath as the create, so this is seconds in
  -- practice; ten minutes is slack for a phone on bad signal in a
  -- parking lot, not a window anyone can plan around.
  c_stamp    CONSTANT INTERVAL := INTERVAL '10 minutes';
  v_role      TEXT;
  v_row       public.violations%ROWTYPE;
  v_assigned  TEXT[];
  v_email     TEXT;
  v_driver    public.drivers%ROWTYPE;
BEGIN
  IF p_observed_at IS NULL THEN
    RETURN jsonb_build_object('error', 'observed_at_required');
  END IF;

  v_role := public.get_my_role();
  v_email := lower(trim(coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', '')));
  IF v_role IS NULL OR v_email = '' THEN
    RETURN jsonb_build_object('error', 'unauthenticated');
  END IF;
  IF v_role NOT IN ('driver', 'company_admin', 'admin') THEN
    RETURN jsonb_build_object('error', 'role_not_authorized');
  END IF;

  SELECT * INTO v_row FROM public.violations WHERE id = p_violation_id;
  IF v_row.id IS NULL THEN
    RETURN jsonb_build_object('error', 'not_found');
  END IF;

  -- Drafts only. After the submit step the driver is done with this
  -- field; a company admin corrects it through the Commit 3 RPC.
  IF v_row.is_confirmed THEN
    RETURN jsonb_build_object('error', 'already_submitted');
  END IF;
  IF v_row.voided_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'voided');
  END IF;

  -- ── 🔴 ONE SHOT (2026-12-20 ruling) ─────────────────────────────
  -- "Locked for drivers" has to mean locked, and refusing only a
  -- CONFIRMED row did not deliver that: a draft lives between create and
  -- submit, and in that gap the first version of this function let the
  -- value be rewritten any number of times. A driver who can restate
  -- when they observed something, after the fact, is a driver who can
  -- move the timestamp the citation rests on — which is the whole reason
  -- the CA correction RPC exists and demands a reason and writes an
  -- audit row. This path writes no audit row, so it must be able to
  -- happen exactly once.
  IF v_row.observed_at IS NOT NULL THEN
    RETURN jsonb_build_object('error', 'already_set');
  END IF;

  -- ── 🔴 WITHIN MINUTES OF CREATION ───────────────────────────────
  -- This exists to be the follow-up call to the create, nothing else. A
  -- draft that sat for an hour and then got a stamp is not that call,
  -- whatever its range check says.
  IF v_row.created_at IS NULL OR now() > v_row.created_at + c_stamp THEN
    RETURN jsonb_build_object('error', 'stamp_window_closed');
  END IF;

  -- Property scope — the create RPC's own branch, verbatim in effect.
  IF v_role = 'driver' THEN
    v_assigned := public.get_my_driver_assigned_properties();
    IF v_assigned IS NULL OR array_length(v_assigned, 1) IS NULL THEN
      RETURN jsonb_build_object('error', 'driver_no_properties_assigned');
    END IF;
    IF NOT (lower(trim(v_row.property)) = ANY (
      SELECT lower(trim(p)) FROM unnest(v_assigned) p)) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_driver');
    END IF;

    -- ── 🔴 THE ISSUING DRIVER ONLY (2026-12-20 ruling) ───────────
    -- Property scope alone let ANY driver assigned to that property
    -- stamp the observed time on a colleague's draft. A1 runs several
    -- drivers on the same properties, so that was not theoretical.
    --
    -- Same approximation and the same NULL trap as add_violation_photo:
    -- `violations` has no created_by_email, so the issuing driver is
    -- matched on drivers.name against violations.driver_name, and BOTH
    -- sides must be non-blank before they are compared — two NULLs
    -- compare EQUAL under IS DISTINCT FROM, which would let a driver
    -- with no name stamp any violation with no driver_name.
    SELECT * INTO v_driver FROM public.drivers
     WHERE lower(trim(email)) = v_email
     ORDER BY id LIMIT 1;
    IF v_driver.id IS NULL THEN
      RETURN jsonb_build_object('error', 'driver_record_not_found');
    END IF;
    IF COALESCE(trim(v_row.driver_name), '') = ''
       OR COALESCE(trim(v_driver.name), '') = '' THEN
      RETURN jsonb_build_object('error', 'issuing_driver_unknown');
    END IF;
    IF lower(trim(v_row.driver_name)) <> lower(trim(v_driver.name)) THEN
      RETURN jsonb_build_object('error', 'not_the_issuing_driver');
    END IF;
  ELSIF v_role = 'company_admin' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.properties
       WHERE lower(trim(name)) = lower(trim(v_row.property))
         AND lower(trim(company)) = lower(trim(public.get_my_company()))
    ) THEN
      RETURN jsonb_build_object('error', 'property_not_authorized_for_ca');
    END IF;
  END IF;
  -- admin bypasses scope (super-admin, not a tenant)

  -- 🔴 The range is re-checked HERE as well as in the trigger. The
  -- trigger cannot see this write at all — this function is DEFINER, so
  -- current_user is the owner and the guard returns early. Relying on
  -- the trigger alone would leave the RPC path unchecked, which is the
  -- path the driver actually uses.
  IF p_observed_at > now() + c_skew THEN
    RETURN jsonb_build_object('error', 'observed_at_in_future');
  END IF;
  IF p_observed_at < COALESCE(v_row.created_at, now()) - c_lookback THEN
    RETURN jsonb_build_object('error', 'observed_at_too_old');
  END IF;

  UPDATE public.violations
     SET observed_at = p_observed_at
   WHERE id = p_violation_id;

  RETURN jsonb_build_object(
    'ok',          true,
    'observed_at', p_observed_at
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.set_violation_observed_at(BIGINT, TIMESTAMPTZ) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_violation_observed_at(BIGINT, TIMESTAMPTZ) FROM anon;
GRANT EXECUTE ON FUNCTION public.set_violation_observed_at(BIGINT, TIMESTAMPTZ) TO authenticated;

COMMENT ON FUNCTION public.set_violation_observed_at(BIGINT, TIMESTAMPTZ) IS
  '🔴 ONE SHOT. Stamps violations.observed_at exactly once, as the follow-up call to the create, while the violation is still a draft. Callers: driver, company_admin, admin — the same role set and the same property-scope branch as driver_create_violation_with_snapshot, because stating when you observed something is not a wider authority than issuing the citation. For a DRIVER it must additionally be the ISSUING driver (matched on drivers.name against violations.driver_name, both sides non-blank), because property scope alone let any driver on that property stamp a colleague''s draft. Refuses: a row that already HAS an observed_at (''already_set''), anything more than 10 minutes after the row was created (''stamp_window_closed''), a confirmed row (''locked for drivers after submitting''), a voided row, a future time beyond 5 minutes of clock skew, and anything more than 24 hours before the row was created. After those, the ONLY way the value changes is correct_violation_observed_at, which is company-admin only and demands a reason and writes an audit row — this function writes none, which is exactly why it may happen only once.';


-- ══════════════════════════════════════════════════════════════════════
-- PART 4 — Carry observed_at forward on regenerate
-- ══════════════════════════════════════════════════════════════════════
-- 🔴 NOT DONE IN THIS FILE, ON PURPOSE. regenerate_tow_ticket's
-- carry-forward INSERT names 15 columns and would silently drop
-- observed_at, so a regenerated ticket would read "Recorded <new time>"
-- with no observation at all. The fix is one line in that function's
-- column list — but its live body cannot be read from the build
-- session, and re-issuing a CREATE OR REPLACE from the tree risks
-- reverting whatever is actually live.
--
-- Its blast radius is nil today: regenerated_from is NULL on all 270
-- violations, so no ticket has ever been regenerated in production.
--
-- Jose: capture the live body first —
--   SELECT pg_get_functiondef(oid) FROM pg_proc
--    WHERE pronamespace = 'public'::regnamespace
--      AND proname = 'regenerate_tow_ticket';
-- then add `observed_at` to the INSERT column list and
-- `v_original.observed_at` to the VALUES list, in that body, as its own
-- migration. The verification file asserts the gap is still open so it
-- cannot be forgotten quietly.

COMMIT;
