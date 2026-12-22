-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 4b PRE-FLIGHT — the two ticket readers, before patching
--
-- READ-ONLY. No DDL, no DML. Safe to re-run. Run this BEFORE
-- wip-partb_step4b_ticket_readers.sql and compare body_md5 against the
-- backup of each function.
--
-- WHY THIS EXISTS
-- ───────────────
-- Step 4b is the only step in Part B that rewrites a function body that
-- is already live and already serving motorists. Everything before it
-- creates new objects. A patch that lands on a body other than the one it
-- was written against either fails loudly or -- worse -- succeeds against
-- the wrong projection, and the public ticket then carries a key nobody
-- expected or loses one it had. The Dec 21 arc already produced one of
-- these: the public reader projects an EXPLICIT key list, a comment
-- claimed to_jsonb(v.*) made new columns automatic, and observed_at was
-- missing from the motorist ticket for a day because of it.
--
-- READ THE VERDICT ON THE LAST ROW. Only READY means apply step 4b.
-- ══════════════════════════════════════════════════════════════════════

WITH fns AS (
  SELECT
    f.label,
    f.sig,
    to_regprocedure(f.sig) AS oid
  FROM (VALUES
    ('public ticket (motorist)', 'public.get_violation_by_view_token(text)'),
    ('PM ticket summary',        'public.get_pm_ticket_summary(bigint)')
  ) AS f(label, sig)
),
bodies AS (
  SELECT
    fns.label,
    fns.sig,
    fns.oid,
    CASE WHEN fns.oid IS NULL THEN NULL
         ELSE pg_get_functiondef(fns.oid) END AS def,
    CASE WHEN fns.oid IS NULL THEN NULL
         ELSE (SELECT prosecdef FROM pg_proc WHERE oid = fns.oid) END AS is_definer,
    CASE WHEN fns.oid IS NULL THEN NULL
         ELSE (SELECT coalesce(array_to_string(proacl,' '),'(default)')
                 FROM pg_proc WHERE oid = fns.oid) END AS grants
  FROM fns
),
measured AS (
  SELECT
    label, sig, def, is_definer, grants,
    md5(coalesce(def,''))                                   AS body_md5,
    length(coalesce(def,''))                                AS body_chars,
    -- The anchor step 4b inserts after. observed_at was added to BOTH
    -- readers by the Dec 20 batch's step 5, so it is present in each and
    -- appears once per projection.
    (SELECT count(*) FROM regexp_matches(
        coalesce(def,''), '''observed_at''\s*,', 'g'))      AS anchor_hits,
    -- Already patched?
    (position('violation_correction_public_view' IN coalesce(def,'')) > 0)
                                                            AS already_patched,
    (position('corrections_view' IN coalesce(def,'')) > 0)  AS key_present
  FROM bodies
)
SELECT
  label,
  CASE
    WHEN def IS NULL              THEN '🔴 BLOCKED_NO_SUCH_FUNCTION'
    WHEN already_patched OR key_present
                                  THEN '🔶 ALREADY_APPLIED'
    WHEN NOT is_definer           THEN '🔴 BLOCKED_NOT_SECURITY_DEFINER'
    WHEN anchor_hits = 0          THEN '🔴 BLOCKED_ANCHOR_MISSING'
    WHEN anchor_hits > 1          THEN '🔴 BLOCKED_ANCHOR_AMBIGUOUS'
    ELSE '✅ READY'
  END                                                        AS verdict,
  CASE
    WHEN def IS NULL THEN
      'The function does not exist under this signature. Check pg_proc before anything else -- a signature drift here means a caller is already broken.'
    WHEN already_patched OR key_present THEN
      'This body already calls violation_correction_public_view or already projects corrections_view. Step 4b refuses to run twice; re-applying would double the key. Nothing to do for this function.'
    WHEN NOT is_definer THEN
      'The function is INVOKER. It could not read violation_corrections at all (RLS there has no policies), so the patch would apply and then return an empty view for every violation.'
    WHEN anchor_hits = 0 THEN
      'No ''observed_at'' projection found. Either the Dec 20 batch step 5 was never applied to this function, or the body has drifted. Do NOT apply step 4b -- it anchors on that key.'
    WHEN anchor_hits > 1 THEN
      'The ''observed_at'' key appears ' || anchor_hits || ' times, so the patch cannot tell which projection to extend. Resolve by hand.'
    ELSE
      'One ''observed_at'' anchor, SECURITY DEFINER, not yet patched. Compare body_md5 below against your backup of this function, then apply step 4b.'
  END                                                        AS what_to_do,
  anchor_hits,
  already_patched,
  is_definer,
  grants,
  body_md5,
  body_chars,
  now() AS checked_at
FROM measured
ORDER BY label;
