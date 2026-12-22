-- ══════════════════════════════════════════════════════════════════════
-- Part B · STEP 0 — B178 pre-flight: is `violations` really drafts-only
-- for UPDATE, in the LIVE catalog?
--
-- READ-ONLY. No DDL, no DML, no transaction wrap. Safe to re-run.
--
-- WHY THIS IS A STEP AND NOT AN ASSUMPTION
-- ────────────────────────────────────────
-- The repo says B178 is closed: 20260611_b178_evidence_field_lockdown.sql
-- added `AND is_confirmed = false` to all four UPDATE policies, the
-- 20260703 RLS perf sweep rewrote them and kept the clause, and nothing
-- after that touches a violations policy. But migrations are not the
-- audit surface — a policy changed in the dashboard never enters this
-- tree. Part B's whole premise is that confirmed violations change ONLY
-- through the DEFINER function, so that premise gets measured before a
-- single line is written against it.
--
-- 🔴 THE FAILURE MODE THIS IS LOOKING FOR is not a missing clause. It is
-- a `FOR ALL` policy. 20260518_b40_violations_rls_capture.sql created
-- `admin_all_violations` as FOR ALL; the B155.2 F10 sweep was supposed to
-- replace every FOR ALL with per-command policies. A surviving FOR ALL
-- grants UPDATE with no is_confirmed clause and reopens B178 silently,
-- while all four named UPDATE policies still read as correct.
--
-- WHAT TO DO WITH THE RESULT
-- Read `verdict` on the last row. READY means build Part B on the
-- premise as written. Anything else means the premise is wrong and the
-- B178 work becomes a real step in this arc rather than a confirmation.
-- ══════════════════════════════════════════════════════════════════════

-- ── Every policy on the table, in full ──────────────────────────────
SELECT
  polname                                               AS policy,
  CASE polcmd
    WHEN 'r' THEN 'SELECT'
    WHEN 'a' THEN 'INSERT'
    WHEN 'w' THEN 'UPDATE'
    WHEN 'd' THEN 'DELETE'
    WHEN '*' THEN '🔴 ALL'
    ELSE polcmd::TEXT
  END                                                   AS command,
  polpermissive                                         AS permissive,
  (SELECT array_agg(rolname ORDER BY rolname)
     FROM pg_roles WHERE oid = ANY(polroles))           AS roles,
  pg_get_expr(polqual,      polrelid)                   AS using_clause,
  pg_get_expr(polwithcheck, polrelid)                   AS with_check
FROM pg_policy
WHERE polrelid = 'public.violations'::regclass
ORDER BY command, polname;


-- ── Grants on the table, from the authoritative catalog ─────────────
-- 🔴 information_schema.*_privileges UNDER-REPORTS grants in this
-- project's experience; pg_class.relacl and pg_attribute.attacl are the
-- authoritative source. Printed here because Part B's step 1 asserts, in
-- a comment that will outlive this session, that `authenticated` holds a
-- TABLE-level UPDATE grant on violations and that no column-level REVOKE
-- can narrow it. This is where that claim gets measured rather than
-- trusted.
SELECT
  'table' AS level, '-' AS column_name, relacl::TEXT AS acl
  FROM pg_class WHERE oid = 'public.violations'::regclass
UNION ALL
SELECT 'column', attname, coalesce(attacl::TEXT, '(none — table grant applies)')
  FROM pg_attribute
 WHERE attrelid = 'public.violations'::regclass
   AND attnum > 0 AND NOT attisdropped
   AND attname IN ('observed_at', 'corrected_at', 'violation_type',
                   'location', 'notes', 'is_confirmed')
 ORDER BY level DESC, column_name;


-- ── The verdict ─────────────────────────────────────────────────────
WITH p AS (
  SELECT polname, polcmd,
         pg_get_expr(polqual, polrelid) AS q
    FROM pg_policy
   WHERE polrelid = 'public.violations'::regclass
),
counts AS (
  SELECT
    count(*) FILTER (WHERE polcmd = '*')                      AS for_all,
    count(*) FILTER (WHERE polcmd = 'w')                      AS updates,
    count(*) FILTER (WHERE polcmd = 'w'
                       AND coalesce(q, '') ~ 'is_confirmed\s*=\s*false') AS updates_gated,
    count(*)                                                  AS total
  FROM p
),
-- 🔴 RLS being DISABLED on the table would make every policy above
-- decorative. Checked separately, because a policy list reads exactly
-- the same either way.
rls AS (
  SELECT relrowsecurity AS enabled, relforcerowsecurity AS forced
    FROM pg_class WHERE oid = 'public.violations'::regclass
)
SELECT
  CASE
    WHEN NOT rls.enabled THEN
      '🔴 BLOCKED_RLS_DISABLED'
    WHEN counts.for_all > 0 THEN
      '🔴 BLOCKED_FOR_ALL_POLICY_PRESENT'
    WHEN counts.updates = 0 THEN
      '🔶 BLOCKED_NO_UPDATE_POLICY — nothing can UPDATE via RLS at all; confirm that is intended before relying on it'
    WHEN counts.updates <> counts.updates_gated THEN
      '🔴 BLOCKED_UNGATED_UPDATE_POLICY'
    ELSE
      '✅ READY'
  END                                                          AS verdict,
  CASE
    WHEN NOT rls.enabled THEN
      'Row security is OFF on public.violations. Every policy listed above is inert and ANY role with the table grant can rewrite a confirmed violation. Stop; this is a bigger finding than Part B.'
    WHEN counts.for_all > 0 THEN
      'A FOR ALL policy exists. It grants UPDATE with no is_confirmed clause, so confirmed violations ARE rewritable through RLS and B178 is open. Part B must close it as a real step.'
    WHEN counts.updates <> counts.updates_gated THEN
      'At least one UPDATE policy has no is_confirmed = false in USING. Confirmed violations are rewritable by that role. B178 is open.'
    WHEN counts.updates = 0 THEN
      'No UPDATE policy at all. Safer than expected, but it means the confirm transition cannot be running through RLS either — find out what does it before building on this.'
    ELSE
      'All ' || counts.updates || ' UPDATE policies gate on is_confirmed = false, no FOR ALL policy exists, and row security is enabled. Confirmed violations are not rewritable through RLS, so Part B can be built on that premise.'
  END                                                          AS what_it_means,
  rls.enabled                                                  AS rls_enabled,
  rls.forced                                                   AS rls_forced,
  counts.total                                                 AS policies_total,
  counts.updates                                               AS update_policies,
  counts.updates_gated                                         AS update_policies_gated,
  counts.for_all                                               AS for_all_policies,
  now()                                                        AS checked_at
FROM counts, rls;
