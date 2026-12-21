-- ══════════════════════════════════════════════════════════════════════
-- wip-20261220_violations_observed_at_verification.sql
--
-- Paired with wip-20261220_violations_observed_at.sql. Read-only except
-- for one probe row that is rolled back.
--
-- Run it AFTER the migration. Paste the whole file, Run once. On
-- success the LAST statement returns one PASS row; any failed gate
-- raises and nothing after it runs, so silence means the file did not
-- run rather than that it passed.
--
-- ── WHAT THIS FILE CAN AND CANNOT PROVE ─────────────────────────────
-- The SQL Editor runs as the table owner and carries no user JWT. So:
--
--   • It CAN prove the shape: the column, its default, the absence of
--     any grant on it, the guard's existence, verb coverage, and that
--     the guard is INVOKER rather than DEFINER.
--   • It CAN prove the DEFINER exemption works, by writing a probe row
--     with a deliberately out-of-range observed_at as the owner and
--     seeing it accepted. That matters: if the exemption did NOT work,
--     every RPC that touches violations would break.
--   • It CANNOT exercise the rule as an `authenticated` caller. Reaching
--     the guard's authenticated branch would need a temporary column
--     grant AND a permissive policy, i.e. standing up the exposure in
--     order to photograph it.
--
-- The behaviour is covered instead by `npm run verify:observedtime`,
-- which signs in as a real driver and a real company admin and calls
-- the RPCs. 🔴 Treat THIS file as half the verification. Both halves
-- are required before the UI is trusted.
--
-- 🔴 PROBE HYGIENE. The probe row is written against ONE named
-- property — 'Test Legacy Property' on Test-LEGACY, the same one
-- scripts/uat.ts pins to — and rolled back. It never touches an A1 row
-- or an A1 property, and it does not UPDATE any existing row. There is
-- no fallback to "some other non-production property": that fallback is
-- what made the 2026-12-20 run pick a DEACTIVATED property and die on a
-- 23514 from the dead-property guard. If the named property is missing,
-- not a test tenant, or deactivated, G-EXEC raises SETUP FAILED —
-- NOTHING VERIFIED rather than quietly measuring something else.
-- ══════════════════════════════════════════════════════════════════════

-- ── G1 — the column exists, is nullable, and has NO default ─────────
DO $g1$
DECLARE
  v_type     TEXT;
  v_notnull  BOOLEAN;
  v_default  TEXT;
BEGIN
  SELECT format_type(a.atttypid, a.atttypmod), a.attnotnull,
         pg_get_expr(d.adbin, d.adrelid)
    INTO v_type, v_notnull, v_default
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'public.violations'::regclass
     AND a.attname  = 'observed_at'
     AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_type IS NULL THEN
    RAISE EXCEPTION 'VQ.G1: violations.observed_at does not exist — the migration did not apply';
  END IF;
  IF v_type <> 'timestamp with time zone' THEN
    RAISE EXCEPTION 'VQ.G1: observed_at is %, expected timestamp with time zone', v_type;
  END IF;
  IF v_notnull THEN
    RAISE EXCEPTION 'VQ.G1: observed_at is NOT NULL. Every row created before today must stay NULL — a NOT NULL column would have forced a backfill that asserts an observation nobody made.';
  END IF;
  -- 🔴 INVERTED on the second pass. A now() default and a one-shot stamp
  -- that requires `observed_at IS NULL` cannot both be true: with a
  -- default every row is born non-null and every stamp is refused as
  -- already_set. The default also had the column asserting that someone
  -- observed the violation when the row was written, on paths where no
  -- human stated anything. NULL means nobody stated a time.
  IF v_default IS NOT NULL THEN
    RAISE EXCEPTION 'VQ.G1: 🔴 observed_at has a DEFAULT (%). It must have none — with one, every row is born non-null and the one-shot stamp is refused as already_set on every call, so the feature never works.', v_default;
  END IF;
END $g1$;


-- ── G2 — old rows are still NULL ────────────────────────────────────
-- Asserts the COUNT, not merely "some are NULL": a backfill that
-- touched even one historical row is the failure this gate exists for.
DO $g2$
DECLARE
  v_before_today INT;
  v_stamped      INT;
BEGIN
  SELECT count(*) INTO v_before_today
    FROM public.violations
   WHERE created_at < DATE '2026-12-20';

  SELECT count(*) INTO v_stamped
    FROM public.violations
   WHERE created_at < DATE '2026-12-20'
     AND observed_at IS NOT NULL;

  IF v_before_today = 0 THEN
    RAISE EXCEPTION 'VQ.G2: found NO violations older than 2026-12-20. There were 270 on the night this was written — this gate is measuring the wrong thing, so nothing is verified.';
  END IF;
  IF v_stamped <> 0 THEN
    RAISE EXCEPTION 'VQ.G2: % of % pre-existing violations have a non-NULL observed_at. Something backfilled them. A stamped historical row claims an observation time that was never recorded.', v_stamped, v_before_today;
  END IF;
  RAISE NOTICE 'VQ.G2 ok — % pre-existing violations, all observed_at NULL', v_before_today;
END $g2$;


-- ── G3 — no INSERT or UPDATE grant on the column, for anyone ────────
-- 🔴 pg_attribute.attacl, NOT information_schema.column_privileges:
-- the information_schema views under-report grants in this project and
-- have been wrong here before. attacl NULL means "no column-specific
-- grant", which is what fail-closed looks like under the positive
-- allowlist from 20260904_violations_column_grant_tightening.sql.
DO $g3$
DECLARE
  v_acl      TEXT;
  v_tableacl TEXT;
BEGIN
  SELECT COALESCE(array_to_string(attacl::TEXT[], ', '), '')
    INTO v_acl
    FROM pg_attribute
   WHERE attrelid = 'public.violations'::regclass
     AND attname  = 'observed_at';

  IF v_acl <> '' THEN
    RAISE EXCEPTION 'VQ.G3: observed_at carries a column grant (%). It must carry none: the driver''s value is written by a DEFINER RPC, for which column grants do not apply, so any grant here is a direct-write hole and nothing more.', v_acl;
  END IF;

  -- The table-wide grant must ALSO still be absent, or the column
  -- allowlist is moot and the column is writable after all.
  SELECT COALESCE(array_to_string(relacl::TEXT[], ', '), '')
    INTO v_tableacl
    FROM pg_class WHERE oid = 'public.violations'::regclass;

  IF v_tableacl ~ 'authenticated=[a-zA-Z]*[aw]' THEN
    RAISE EXCEPTION 'VQ.G3: public.violations has a TABLE-wide INSERT/UPDATE grant to authenticated (%). Commit C revoked it in favour of a column allowlist; if it is back, someone followed the Postgres HINT on a 42501 and undid it. observed_at is writable directly and this migration''s protection is gone.', v_tableacl;
  END IF;
END $g3$;


-- ── G4 — the guard exists, is INVOKER, and covers both verbs ────────
DO $g4$
DECLARE
  v_oid      oid;
  v_secdef   BOOLEAN;
  v_src      TEXT;
  v_tgtype   SMALLINT;
BEGIN
  v_oid := to_regprocedure('public.violations_observed_at_guard()');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'VQ.G4: violations_observed_at_guard() does not exist';
  END IF;

  SELECT prosecdef, prosrc INTO v_secdef, v_src FROM pg_proc WHERE oid = v_oid;

  IF v_secdef THEN
    RAISE EXCEPTION 'VQ.G4: 🔴 the guard is SECURITY DEFINER. current_user then resolves to the OWNER for every caller, so the guard silently permits everything. It must be INVOKER.';
  END IF;

  -- Strip -- comments before matching, so a comment that quotes the
  -- thing being asserted cannot satisfy the assertion.
  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');

  IF position('current_user' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: the guard no longer reads current_user — the discriminator is gone, and with it the exemption that keeps every DEFINER RPC working';
  END IF;
  IF position('current_setting' IN v_src) > 0 THEN
    RAISE EXCEPTION 'VQ.G4: the guard reads a GUC. A caller who can write the table can also call set_config; this project already records that the app.* GUCs are audit annotations and must never be access controls.';
  END IF;
  IF position('observed_at_rpc_only' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: the guard no longer refuses an UPDATE (observed_at_rpc_only is gone)';
  END IF;
  IF position('observed_at_in_future' IN v_src) = 0
     OR position('observed_at_too_old' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: the guard no longer range-checks on INSERT (one of observed_at_in_future / observed_at_too_old is gone)';
  END IF;

  SELECT tgtype INTO v_tgtype
    FROM pg_trigger
   WHERE tgrelid = 'public.violations'::regclass
     AND tgname  = 'violations_observed_at_guard_trigger'
     AND NOT tgisinternal;

  IF v_tgtype IS NULL THEN
    RAISE EXCEPTION 'VQ.G4: the trigger violations_observed_at_guard_trigger is not attached to public.violations. The function existing proves nothing fires.';
  END IF;
  -- tgtype bits: 1 = ROW, 2 = BEFORE, 4 = INSERT, 16 = UPDATE
  IF (v_tgtype & 1) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: trigger is not FOR EACH ROW (tgtype %)', v_tgtype;
  END IF;
  IF (v_tgtype & 2) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: trigger is not BEFORE (tgtype %). An AFTER trigger cannot refuse the write.', v_tgtype;
  END IF;
  IF (v_tgtype & 4) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: trigger does not cover INSERT (tgtype %)', v_tgtype;
  END IF;
  IF (v_tgtype & 16) = 0 THEN
    RAISE EXCEPTION 'VQ.G4: trigger does not cover UPDATE (tgtype %) — the column would be rewritable for as long as the violation stayed a draft', v_tgtype;
  END IF;
END $g4$;


-- ── G5 — set_violation_observed_at: signature, DEFINER, grants ──────
DO $g5$
DECLARE
  v_oid    oid;
  v_secdef BOOLEAN;
  v_acl    TEXT;
  v_src    TEXT;
BEGIN
  -- to_regprocedure, because parameter type MODIFIERS are stripped from
  -- pg_get_function_arguments and a name comparison would drift.
  v_oid := to_regprocedure('public.set_violation_observed_at(bigint, timestamptz)');
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'VQ.G5: set_violation_observed_at(bigint, timestamptz) does not exist with that exact signature';
  END IF;

  SELECT prosecdef, COALESCE(array_to_string(proacl::TEXT[], ', '), ''), prosrc
    INTO v_secdef, v_acl, v_src
    FROM pg_proc WHERE oid = v_oid;

  IF NOT v_secdef THEN
    RAISE EXCEPTION 'VQ.G5: set_violation_observed_at is INVOKER. It must be DEFINER — as INVOKER its own UPDATE is refused by the guard and by the missing column grant, so it would never work at all.';
  END IF;
  IF v_acl ~ '(^|,)\s*=' OR v_acl ~ 'anon=' THEN
    RAISE EXCEPTION 'VQ.G5: set_violation_observed_at is executable by PUBLIC or anon (%). SECURITY DEFINER functions inherit EXECUTE to PUBLIC by default in this project; the explicit REVOKEs did not take.', v_acl;
  END IF;
  IF v_acl !~ 'authenticated=' THEN
    RAISE EXCEPTION 'VQ.G5: authenticated has no EXECUTE on set_violation_observed_at (acl %) — the driver cannot call it', v_acl;
  END IF;

  v_src := regexp_replace(v_src, '--[^\n]*', '', 'g');
  IF position('is_confirmed' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G5: the RPC no longer checks is_confirmed. "Locked for drivers after submitting" is that check and nothing else.';
  END IF;
  IF position('observed_at_in_future' IN v_src) = 0
     OR position('observed_at_too_old' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G5: the RPC no longer range-checks. The trigger exempts it (DEFINER ⇒ current_user is the owner), so the RPC is the ONLY check on the path the driver uses.';
  END IF;

  -- ── 🔴 ONE SHOT (2026-12-20 ruling) ─────────────────────────────
  -- Three separate conditions, asserted separately, because any one of
  -- them missing lets a driver restate the timestamp the citation rests
  -- on — with no reason and no audit row, which is precisely what the
  -- CA correction RPC was built to prevent.
  IF v_src !~ 'v_row\.observed_at IS NOT NULL' OR position('already_set' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G5: 🔴 the RPC is NOT one-shot — it does not refuse a row that already has an observed_at. A draft lives between create and submit, and in that gap the value could be rewritten any number of times.';
  END IF;
  IF position('stamp_window_closed' IN v_src) = 0 OR v_src !~ 'created_at \+ c_stamp' THEN
    RAISE EXCEPTION 'VQ.G5: 🔴 the RPC no longer bounds the stamp to minutes after creation. It exists to be the follow-up call to the create and nothing else.';
  END IF;
  IF position('not_the_issuing_driver' IN v_src) = 0
     OR position('issuing_driver_unknown' IN v_src) = 0 THEN
    RAISE EXCEPTION 'VQ.G5: 🔴 the driver branch no longer identifies the ISSUING driver. Property scope alone lets any driver on that property stamp a colleague''s draft, and A1 runs several drivers per property. Both refusals must be present: the blank-name guard is what stops two NULL names comparing EQUAL.';
  END IF;
  -- The stamp window must key on created_at, never on observed_at —
  -- the driver supplies observed_at and could otherwise widen their own
  -- window with it.
  IF v_src ~ 'observed_at \+ c_stamp' THEN
    RAISE EXCEPTION 'VQ.G5: 🔴 the stamp window keys on observed_at, which the caller supplies. It must key on created_at.';
  END IF;
END $g5$;


-- ── G6 — regenerate_tow_ticket still drops observed_at ──────────────
-- This gate asserts a KNOWN GAP rather than a fix, so it cannot be
-- forgotten quietly. When the carry-forward line is added, this gate
-- must be INVERTED in the same commit — it will start failing, which is
-- the point.
DO $g6$
DECLARE
  v_src     TEXT;
  v_regens  INT;
BEGIN
  SELECT prosrc INTO v_src
    FROM pg_proc
   WHERE pronamespace = 'public'::regnamespace
     AND proname = 'regenerate_tow_ticket';

  IF v_src IS NULL THEN
    RAISE EXCEPTION 'VQ.G6: regenerate_tow_ticket not found — cannot measure the carry-forward gap, so nothing is verified here';
  END IF;

  SELECT count(*) INTO v_regens
    FROM public.violations WHERE regenerated_from IS NOT NULL;

  IF position('observed_at' IN v_src) > 0 THEN
    RAISE EXCEPTION 'VQ.G6: regenerate_tow_ticket NOW mentions observed_at. If the carry-forward was added deliberately, invert this gate in the same commit. If it was not, read the body — something else changed.';
  END IF;

  IF v_regens > 0 THEN
    RAISE EXCEPTION 'VQ.G6: % violations have been regenerated and regenerate_tow_ticket does NOT carry observed_at forward. Those rows lost their observation time. This was a latent gap when it was filed (0 regenerated rows); it is now live.', v_regens;
  END IF;

  RAISE NOTICE 'VQ.G6 ok — carry-forward gap still OPEN and still latent (% regenerated rows). Filed, not fixed.', v_regens;
END $g6$;


-- ── G-EXEC — the DEFINER/owner exemption actually works ─────────────
-- Writes ONE probe violation with a deliberately out-of-range
-- observed_at as the owner, asserts it was accepted, and rolls back.
-- If the exemption did not work, every DEFINER RPC that writes
-- violations would start failing — so this is the gate that catches a
-- guard which is too strict, not too loose.
BEGIN;

DO $gx$
DECLARE
  c_company  CONSTANT TEXT := 'Test-LEGACY';
  c_name     CONSTANT TEXT := 'Test Legacy Property';
  v_property TEXT;
  v_active   BOOLEAN;
  v_env      TEXT;
  v_id       BIGINT;
  v_stored   TIMESTAMPTZ;
  v_wild     TIMESTAMPTZ := now() - INTERVAL '400 days';
BEGIN
  -- 🔴 Setup first, and it must FAIL LOUDLY. A probe that silently
  -- skips leaves a green run that measured nothing.
  --
  -- 🔴 PINNED TO ONE NAMED PROPERTY (2026-12-21), NOT "the first
  -- non-production one". The first version ordered by name and took
  -- whatever came out, which on this database is "Alias Probe Two" — a
  -- DEACTIVATED Test-LEGACY property. reject_violation_at_dead_property
  -- refused the insert with 23514 'Enforcement is not active at Alias
  -- Probe Two', the paste stopped there, and G7 and the PASS row never
  -- ran. The gate asked "can the owner write an out-of-range
  -- observed_at" and got an answer about something else entirely.
  --
  -- "Not production" was never a strong enough condition for a probe
  -- target: a deactivated property, or a name matching no property at
  -- all, is unenforceable too — absence is not permission. This is the
  -- same property scripts/uat.ts pins to, so both halves of the
  -- verification write against the same tenant.
  SELECT p.name, p.is_active, c.company_env
    INTO v_property, v_active, v_env
    FROM public.properties p
    JOIN public.companies c ON lower(trim(c.name)) = lower(trim(p.company))
   WHERE lower(trim(p.company)) = lower(trim(c_company))
     AND lower(trim(p.name))    = lower(trim(c_name));

  IF v_property IS NULL THEN
    RAISE EXCEPTION 'VQ.G-EXEC SETUP FAILED — NOTHING VERIFIED: no property named "%" on company "%". The probe deliberately does NOT fall back to another property — the fallback is what picked a deactivated one.', c_name, c_company;
  END IF;
  -- 🔴 company_env = 'test', not merely <> 'production'. A probe row is
  -- written against a test tenant or it is not written.
  IF v_env IS DISTINCT FROM 'test' THEN
    RAISE EXCEPTION 'VQ.G-EXEC SETUP FAILED — NOTHING VERIFIED: company "%" has company_env = %, expected test.', c_company, COALESCE(v_env, 'NULL');
  END IF;
  IF NOT COALESCE(v_active, false) THEN
    RAISE EXCEPTION 'VQ.G-EXEC SETUP FAILED — NOTHING VERIFIED: property "%" is deactivated (is_active = %). reject_violation_at_dead_property would refuse the probe with 23514, which says nothing about observed_at. Point c_name at an active Test-LEGACY property.', v_property, COALESCE(v_active::TEXT, 'NULL');
  END IF;
  -- And then ask the predicate the trigger ITSELF asks, rather than the
  -- proxy for it read above. is_active is the reason; this is the gate.
  IF NOT public.property_is_enforceable(v_property) THEN
    RAISE EXCEPTION 'VQ.G-EXEC SETUP FAILED — NOTHING VERIFIED: property_is_enforceable(%) is false although is_active is true. The insert guard will refuse the probe for a reason this gate has not accounted for — read the function before changing anything.', v_property;
  END IF;

  BEGIN
    INSERT INTO public.violations (plate, violation_type, property, is_confirmed, observed_at)
    VALUES ('ZZOBSPROBE', 'No Permit', v_property, false, v_wild)
    RETURNING id, observed_at INTO v_id, v_stored;
  EXCEPTION WHEN OTHERS THEN
    -- 🔴 NAME THE REFUSAL. A bare error here reads as "observed_at was
    -- rejected" when in fact it is one of the other BEFORE INSERT
    -- triggers on public.violations refusing the row for its own
    -- reasons — which is exactly how the 2026-12-20 run was misread.
    RAISE EXCEPTION 'VQ.G-EXEC: the probe INSERT at "%" was refused — sqlstate %, message: %. If that message does not mention observed_at, ANOTHER trigger on public.violations refused the row and the owner exemption is still UNMEASURED.', v_property, SQLSTATE, SQLERRM;
  END;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'VQ.G-EXEC: the probe INSERT returned no row';
  END IF;
  IF v_stored IS DISTINCT FROM v_wild THEN
    RAISE EXCEPTION 'VQ.G-EXEC: the owner path stored % instead of the % it was given. Something rewrote the value.', v_stored, v_wild;
  END IF;

  RAISE NOTICE 'VQ.G-EXEC ok — owner path accepted an out-of-range observed_at on probe violation % at property %; the DEFINER exemption holds', v_id, v_property;
END $gx$;

ROLLBACK;


-- ── G7 — post-rollback: the probe is gone and no grant leaked ───────
-- Runs OUTSIDE the transaction above, so it reads committed state.
DO $g7$
DECLARE
  v_left INT;
  v_acl  TEXT;
BEGIN
  SELECT count(*) INTO v_left
    FROM public.violations WHERE plate = 'ZZOBSPROBE';
  IF v_left <> 0 THEN
    RAISE EXCEPTION 'VQ.G7: % probe rows survived the rollback. Delete them: DELETE FROM public.violations WHERE plate = ''ZZOBSPROBE'' RETURNING id;', v_left;
  END IF;

  SELECT COALESCE(array_to_string(attacl::TEXT[], ', '), '') INTO v_acl
    FROM pg_attribute
   WHERE attrelid = 'public.violations'::regclass AND attname = 'observed_at';
  IF v_acl <> '' THEN
    RAISE EXCEPTION 'VQ.G7: a column grant on observed_at is present after the probe (%). Nothing in this file grants one — read the audit log.', v_acl;
  END IF;
END $g7$;


-- ── PASS ─────────────────────────────────────────────────────────────
-- Last statement in the paste, so the SQL Editor shows it.
SELECT
  'PASS'::TEXT                       AS status,
  'violations.observed_at'::TEXT     AS subject,
  ARRAY['G1_column_shape',
        'G2_old_rows_still_null',
        'G3_no_column_or_table_grant',
        'G4_guard_invoker_both_verbs',
        'G5_rpc_definer_and_checks',
        'G6_regenerate_gap_still_open',
        'G-EXEC_owner_exemption_holds',
        'G7_probe_gone_no_grant_leaked'] AS gates_verified,
  'behaviour is the OTHER half: npm run verify:observedtime'::TEXT AS see_also,
  now()                              AS verified_at;
