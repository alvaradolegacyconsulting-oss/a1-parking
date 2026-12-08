'use client'
// B228 Phase 1 — Super-Admin Console (replaces analytics + role-portal nav).
//
// 3-tab nav: Console / Onboarding / System. Existing /admin coexists
// until the new console proves complete (Jose's spec). NavBar trims
// role-portal links for admin role; the admin still has /admin via
// direct URL for CRUD until later phases migrate it here.
//
// Phase 1 scope:
//   - Console tab: Row 0 health strip + Subscribers CRM + drawer
//   - Onboarding tab: link to proposal-codes/new (stub)
//   - System tab: placeholder ("TBD" tiles per §0.4 — Phase 4)
//
// Deferred to later phases:
//   - Phase 2: scan-plate metering + cost section + spike flags
//   - Phase 3: deactivate-subscriber DEFINER RPC + type-to-confirm UI
//   - Phase 4: error-rate tile (audit_logs) + honest "TBD" elsewhere

import { useState, useEffect, useRef } from 'react'
import ImportQueue from './ImportQueue'
import { useSearchParams, useRouter } from 'next/navigation'
import { supabase } from '../supabase'
import { pageAll } from '../lib/paged-read'

type Tab = 'console' | 'properties' | 'onboarding' | 'imports' | 'system'

// 2026-08-21 — Super-admin console Commit 2. Per-property activity row
// returned by public.get_console_per_property_activity() (migration
// 20260821). One row per active property; company_env in the row so the
// client can filter to production default (Commit 1 discipline).
//
// Server does NOT classify mode — inferMode() below does that in JS so
// Jose can see the classification alongside the raw numbers and refute
// it visually for a week before per-mode anomaly flags can be trusted.
interface PerPropertyActivity {
  property_id:         number
  property_name:       string
  company_id:          number
  company_name:        string
  company_env:         'production' | 'test' | 'demo' | null
  property_created_at: string
  residents_active:    number
  vehicles_active:     number
  spaces_active:       number
  violations_30d:      number
  passes_30d:          number
  last_activity_at:    string
}

// 2026-08-21 — Super-admin console red-warnings row. Returned by
// public.get_console_red_warnings() (migration 20260821). One row per
// vehicle matching the surviving red predicate:
//   enforcement_authorized_portal_pending (status=pending AND is_active=true)
//
// 🟢 2026-08-22 — kind 'portal_approved_enforcement_denied' RETIRED
//    from both this file and the SQL mirror. See app/lib/property-
//    warnings.ts WarningKind alias comment + migration
//    20260822_get_console_red_warnings_retire_kind1.sql for the
//    alignment-arc history (22c7da1 count + 74e8934 badge fix closed
//    the divergence; predicate had no consumer post-alignment).
//
// 🔴 The surviving predicate is ALSO in TypeScript at app/lib/property-
//    warnings.ts (kind #5). This RPC is a DELIBERATE mirror — if the
//    red predicate changes, change TypeScript first and mirror in
//    the same commit. See migration header for the tradeoff.
interface RedWarning {
  company_id:          number | null
  company_name:        string | null
  company_env:         'production' | 'test' | 'demo' | null
  property:            string
  unit:                string | null
  plate:               string | null
  kind:                'enforcement_authorized_portal_pending'
  vehicle_status:      string
  vehicle_is_active:   boolean
  vehicle_id:          number
  vehicle_created_at:  string
}

// 4-way inferred mode from the property's activity profile. Server keeps
// no opinion; this function is the whole classifier + must match the
// Mateo Aug 21 census table shape:
//   Green Acres      residents>0 && passes>0            → full-service
//   Sugarberry Place residents=0 && passes>0            → visitor-only
//   Southfork Lake   residents>0 && passes=0            → enforcement-only
//   Miramar          all zeros                          → not-started
// The residents>0/passes=0 branch also catches enforcement-only.
type InferredMode = 'full-service' | 'visitor-only' | 'enforcement-only' | 'not-started'
function inferMode(row: PerPropertyActivity): InferredMode {
  const anyActivity = row.residents_active + row.vehicles_active + row.spaces_active
                    + row.violations_30d + row.passes_30d
  if (anyActivity === 0) return 'not-started'
  if (row.residents_active === 0 && row.passes_30d  > 0) return 'visitor-only'
  if (row.residents_active >  0 && row.passes_30d  > 0) return 'full-service'
  return 'enforcement-only'   // residents>0 && passes=0, or violations/spaces only
}

interface CompanyAggregate {
  company_id:        number
  company_name:      string
  company_tier:      string | null
  company_tier_type: string | null
  account_state:     string | null
  is_active:         boolean
  properties_count:  number
  vehicles_active:   number
  vehicles_pending:  number
  violations_30d:    number
  passes_30d:        number
  plate_reads_24h:   number
  plate_reads_30d:   number  // B228 Phase 2 — extended
  active_flags:      number  // B228 Phase 2 — extended (placeholder; spike flags live in their own state)
  // Client-side join from companies.company_env (2026-07-20 — company_env
  // console-toggle commit). Optional for defensive rendering if the join
  // ever misses (unknown id in the env map → undefined). Values from the
  // company_env_enum: 'production' | 'test' | 'demo'.
  company_env?:      'production' | 'test' | 'demo'
}

// Filter for the subscribers list — 4-way (matches company_env_enum
// values + 'all'). Default 'all' — never a silently-filtered subset on
// load. URL param ?env= preserves state across reloads + browser history.
type EnvFilter = 'all' | 'production' | 'test' | 'demo'

// B228 Phase 2 — spike flag row from get_console_spike_flags
interface SpikeFlag {
  company_id:      number
  company_name:    string
  flag_type:       'plate_reads' | 'visitor_passes' | 'self_registrations' | 'bulk_uploads'
  last_24h:        number
  baseline_7d_avg: number
  threshold_pct:   number
  dismissed:       boolean
  dismissed_until: string | null
}

// B228 Phase 2 — per-property permit count for PM-track drawer
interface PmPropertyPermit {
  property_name:    string
  approved_permits: number
}

// 2026-07-20 — subscriber-footprint counts for the drawer. Read-only
// counts fetched client-side via admin cross-company RLS on
// user_roles (admin_all_user_roles, migration 20260611), residents
// (residents_admin_all, migration 20260702), and drivers
// (admin_all_drivers, TO public + get_my_role()='admin' qual — Jose
// verified 2026-07-20 via pg_policies query). No RPC surface added.
//
// All counts is_active-agnostic — a suspended resident is still on
// the books per the deactivation model, and the panel now says so on
// the tile rather than leaving the reader to assume otherwise.
//
// 🔴 ADOPTION IS NOT MEASURED FROM user_roles. See FootprintLogins:
// the gap is residents_on_file − accounts_created, where
// accounts_created comes from auth.users through
// /api/admin/footprint-logins.
interface FootprintCounts {
  residents:              number   // full footprint (residents table)
  /* 🔴 NO resident_role_logins FIELD, DELIBERATELY. It counted
   * user_roles rows with role='resident' and the tile called it
   * "Resident logins". Bulk import creates that row at UPLOAD time,
   * before the person has an account: for A1 on 2026-12-08, 714 of
   * 1,281 had no auth user at all. Removed rather than left unrendered,
   * because its error could still blank every tile in the panel for a
   * number nothing displayed. The honest numbers are in
   * FootprintLogins, from the Admin API. */
  managers:               number
  leasing_agents:         number
  company_admins:         number
  drivers:                number   // full footprint (drivers table)
  by_property:            Array<{ property: string; residents: number }>
}

/**
 * The auth-side truth, from /api/admin/footprint-logins.
 *
 * Separate from FootprintCounts and separately nullable: it is a second
 * request that can fail on its own, and when it does the panel says so
 * rather than falling back to the role-row count that caused this.
 */
interface FootprintLogins {
  role_rows:        number
  accounts_created: number
  ever_signed_in:   number
}

/**
 * Every resident's property for one company, or an honest "incomplete".
 *
 * Shaped to drop into the Footprint Promise.all in place of the single
 * unpaged read it replaces: same `.error` field the collector already
 * checks, plus `.incomplete` and `.rows`.
 */
async function pageAllResidentProperties(company: string) {
  const r = await pageAll<{ property: string | null }>((from, to) =>
    supabase.from('residents')
      .select('property', { count: 'exact' })
      .eq('company', company)
      .range(from, to))
  return { rows: r.rows, error: r.error, incomplete: r.incomplete, expected: r.expected }
}

// B228 Phase 4 — platform_settings row shape (subset the console cares
// about; there are more fields but we only read/write the ones the
// migrated sections touch, matching legacy /admin behavior).
interface PermitTier {
  up_to:      number | null
  rate_cents: number
}
interface PlatformSettingsRow {
  default_logo_url?:                   string | null
  default_theme?:                      string | null
  default_support_phone?:              string | null
  default_support_email?:              string | null
  default_support_website?:            string | null
  price_pm_only_base?:                 number | null
  price_pm_only_per_property?:         number | null
  price_enforcement_only_base?:        number | null
  price_enforcement_only_per_property?: number | null
  permit_tiers?:                       PermitTier[] | null
}

interface CompanyDetail {
  id:                   number
  name:                 string
  primary_contact_name: string | null
  billing_email:        string | null
  phone:                string | null
  address:              string | null
  tier:                 string | null
  tier_type:            string | null
  account_state:        string | null
  is_active:            boolean
  created_at:           string | null
  stripe_customer_id:   string | null
  tdlr_license_number:  string | null
  // Phase A — the only thing that lets a tenant submit a resident
  // onboarding file. Written through set_company_bulk_onboarding(),
  // never by a direct UPDATE: companies_protected_columns_guard
  // refuses an `authenticated` write to this column, and the RPC is
  // what audits the PRIOR value.
  bulk_onboarding_enabled: boolean | null
}

const GOLD = '#C9A227'

export default function AdminConsolePage() {
  const [tab, setTab] = useState<Tab>('console')
  const [loading, setLoading] = useState(true)
  const [authErr, setAuthErr] = useState<string | null>(null)
  const [aggregates, setAggregates] = useState<CompanyAggregate[]>([])
  const [drawerCompany, setDrawerCompany] = useState<CompanyDetail | null>(null)
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [searchQ, setSearchQ] = useState('')
  // 2026-07-20 company_env console toggle — 4-way filter.
  //
  // 🔴 2026-08-21 default changed from 'all' → 'production' (Mateo).
  //    Census shows 4 of 5 companies are test/demo noise, exactly one
  //    is production (A1). Console at default was 20% signal; production-
  //    default flips that to 100%. Test-only / Demo-only remain available
  //    via the toggle for smokes. See docs/backlog/property-settings-
  //    surface-preflight for the census evidence.
  //
  // Initialized from ?env= URL param (via useSearchParams below) so a
  // reloaded/bookmarked filtered view survives; when no param, default
  // to production. Every setter also pushes the router so browser
  // back/forward reflects the state.
  const searchParams = useSearchParams()
  const router = useRouter()
  const initialEnv: EnvFilter = ((): EnvFilter => {
    const p = searchParams?.get('env')
    if (p === 'production' || p === 'test' || p === 'demo' || p === 'all') return p
    return 'production'   // 🔴 was 'all' pre-2026-08-21 (Mateo)
  })()
  const [envFilter, setEnvFilterState] = useState<EnvFilter>(initialEnv)
  function setEnvFilter(next: EnvFilter) {
    setEnvFilterState(next)
    // URL sync — strip ?env when it matches the DEFAULT (production);
    // otherwise set explicitly. Pre-2026-08-21 the default was 'all'
    // so `all → strip` was correct; the flip inverts that.
    const url = new URL(window.location.href)
    if (next === 'production') url.searchParams.delete('env')   // 🔴 was 'all' pre-2026-08-21
    else                        url.searchParams.set('env', next)
    router.replace(url.pathname + url.search, { scroll: false })
  }
  // B228 Phase 2 — spike flags, PM per-property drill, cost rates
  const [spikeFlags, setSpikeFlags] = useState<SpikeFlag[]>([])
  const [pmPropertyPermits, setPmPropertyPermits] = useState<PmPropertyPermit[] | null>(null)
  // 2026-07-20 — subscriber-footprint counts + collapsed/nested toggle state.
  // footprint = null → not loaded yet; error via a separate boolean.
  // Collapsed by default so drawer doesn't grow to a wall of numbers.
  const [footprint,         setFootprint]         = useState<FootprintCounts | null>(null)
  const [footprintError,    setFootprintError]    = useState<string | null>(null)
  const [footprintExpanded, setFootprintExpanded] = useState(false)
  const [byPropExpanded,    setByPropExpanded]    = useState(false)
  const [fpLogins,          setFpLogins]          = useState<FootprintLogins | null>(null)
  const [fpLoginsFailed,    setFpLoginsFailed]    = useState(false)
  const [costRates, setCostRates] = useState<{ plate_read_usd: number; vin_lookup_usd: number }>({ plate_read_usd: 0.012, vin_lookup_usd: 0.05 })
  const [acking, setAcking] = useState<string | null>(null)
  // B228 Phase 3 — deactivate-subscriber state
  const [deactivateOpen, setDeactivateOpen] = useState(false)
  const [confirmTyped, setConfirmTyped] = useState('')
  const [deactivateReason, setDeactivateReason] = useState('')
  const [deactivating, setDeactivating] = useState(false)
  const [reactivating, setReactivating] = useState(false)
  const [bulkToggling, setBulkToggling] = useState(false)
  // B228 Phase 4 — platform_settings state (Default Branding + Default
  // Support Info + Base Subscription Pricing). SAME id=1 row as legacy
  // /admin Platform tab writes — no fork; both surfaces write to
  // platform_settings.upsert({id:1, ...}). Coexistence discipline per
  // Jose: functionality moved, write path shared.
  //
  // permit_tiers JSONB: rate_cents INSIDE the JSON; UI shows dollars
  // (÷100 load, ×100 save). Matches the legacy editor exactly so a
  // catalog script run against the same DB produces the same result
  // regardless of which surface saved it.
  const [platformSettings, setPlatformSettings] = useState<PlatformSettingsRow>({})
  const [savingBranding, setSavingBranding] = useState(false)
  const [savingSupport, setSavingSupport] = useState(false)
  const [savingPricing, setSavingPricing] = useState(false)
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null)
  const [pricingMsg, setPricingMsg] = useState<string | null>(null)
  // B228 Phase 4 — System tab error-rate tile (real audit_logs number)
  const [errorRate24h, setErrorRate24h] = useState<number | null>(null)

  // 2026-08-21 — Commit 2 per-property activity state. Lazy-loaded on
  // first Properties-tab open (RPC is admin-gated + already role-checked
  // once at page mount, but the aggregate query touches 5 tables so we
  // pay for it only when the tab is opened, not on every console load).
  const [perProperty,        setPerProperty]        = useState<PerPropertyActivity[]>([])
  const [perPropertyLoading, setPerPropertyLoading] = useState(false)
  const [perPropertyError,   setPerPropertyError]   = useState<string | null>(null)
  const [perPropertyLoaded,  setPerPropertyLoaded]  = useState(false)
  // 🔴 A REF, NOT STATE. This is in-flight bookkeeping and nothing
  // renders from it; as state it ended up in the effect's dep array and
  // made the effect cancel its own request. See the effect below.
  const perPropertyInFlight = useRef(false)
  // company_id → bulk_onboarding_enabled, for the row badge. Separate
  // from the aggregate rows so an aggregates refresh cannot drop it.
  const [bulkFlags, setBulkFlags] = useState<Map<number, boolean>>(new Map())
  // 🔴 Batches awaiting a decision, for the tab badge. Jose could not
  // find the queue at all — a tab labelled "Imports" among four others
  // says nothing about whether anything is waiting in it, and an
  // operator does not open a tab on the off-chance. The badge is the
  // difference between a queue and a page you have to remember exists.
  const [awaitingReview, setAwaitingReview] = useState(0)
  // Sort state. Default 'last_activity_at' ASC = "top of list is the
  // property nobody's touched" — the call-sheet ordering Mateo asked for.
  // Sort keys are hardcoded to PerPropertyActivity keys the header
  // buttons expose (no arbitrary user-provided keys → no injection surface).
  type PPSortCol = 'property_name' | 'company_name' | 'residents_active' | 'vehicles_active'
                 | 'spaces_active' | 'violations_30d' | 'passes_30d' | 'last_activity_at'
  const [ppSortCol, setPpSortCol] = useState<PPSortCol>('last_activity_at')
  const [ppSortDir, setPpSortDir] = useState<'asc' | 'desc'>('asc')

  // 2026-08-21 — red-warnings rollup state (Mateo: small standalone
  // panel Jose asked for; provisional mirror of TS #1+#5 predicates).
  // Fetched on mount so the panel is always ready when Console opens;
  // page-level envFilter drives client-side filtering so toggling the
  // env is instant (no RPC re-call). RPC's own DEFAULT is 'production'
  // but we call with NULL to get all envs and filter here.
  const [redWarnings, setRedWarnings] = useState<RedWarning[]>([])
  const [redWarningsError, setRedWarningsError] = useState<string | null>(null)
  // 2026-08-21 Defect 2 fix (Mateo): error state and empty state must be
  // mutually exclusive. Track when the last successful load happened so
  // the panel can distinguish "loaded, zero rows" from "failed, no rows
  // yet." A null loadedAt with non-null error = never successfully
  // loaded → header count is (—), not (0). Also drives the "Last loaded
  // HH:MM" line so a console open all day doesn't quietly go stale.
  const [redWarningsLoadedAt, setRedWarningsLoadedAt] = useState<string | null>(null)
  const [redWarningsRetrying, setRedWarningsRetrying] = useState(false)

  // Role gate — admin only.
  useEffect(() => {
    let cancelled = false
    async function gate() {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { window.location.href = '/login'; return }
      const { data: role } = await supabase.from('user_roles').select('role').ilike('email', user.email!).single()
      if (cancelled) return
      if (!role || role.role !== 'admin') {
        setAuthErr('Super-admin access required.')
        setLoading(false)
        return
      }
      // B228 Phase 1 + 2 + 4 — load aggregates, spike flags, cost rates,
      // full platform_settings row (Phase 4 branding/support/pricing),
      // and the error-rate 24h count. All super-admin-gated; role check
      // above already passed.
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const [aggRes, flagsRes, settingsRes, errorRateRes, envRes, redWarningsRes, queueRes] = await Promise.all([
        supabase.rpc('get_console_aggregates'),
        supabase.rpc('get_console_spike_flags'),
        supabase.from('platform_settings').select('*').eq('id', 1).maybeSingle(),
        // B228 Phase 4 — error-rate tile: 24h count of audit_logs rows
        // whose action carries FAIL/ERROR/FAILED semantics OR whose
        // new_values carries an error_class. head:true returns metadata
        // only — never crosses the row data over the wire.
        supabase.from('audit_logs')
          .select('id', { count: 'exact', head: true })
          .gte('created_at', twentyFourHoursAgo)
          .or('action.ilike.%FAIL%,new_values->>error_class.not.is.null'),
        // 2026-07-20 company_env console toggle — companion query for the
        // client-side env join. get_console_aggregates() does not return
        // company_env (added post-RPC); rather than extend the RPC (a
        // migration surface for a UI feature), fetch a lightweight id →
        // env map and join in JS below. Indexed on company_env
        // (companies_company_env_idx from 20260708 layer1), tiny payload.
        // 🔴 bulk_onboarding_enabled rides along on this existing query.
        // It is the switch Jose could not find: it lives in the company
        // DRAWER (correctly — a switch inside a clickable row is a
        // misclick that opens a tenant's bulk-write path), but nothing
        // on the row said which companies had it on, so finding it
        // meant opening every drawer in turn. One more column on a
        // query that was already being made.
        supabase.from('companies').select('id, company_env, bulk_onboarding_enabled'),
        // 2026-08-21 — red-warnings rollup. Call with NULL to receive
        // all envs; client-side filter on the shared envFilter drives
        // display. RPC's server-side default is 'production' but pass
        // NULL so a toggle to All doesn't require re-fetching.
        supabase.rpc('get_console_red_warnings', { p_company_env: null }),
        // 🔴 LAST IN THE ARRAY, BECAUSE queueRes IS LAST IN THE
        // DESTRUCTURE. The first version put this after the companies
        // select and only appended the NAME at the end — so every
        // result from there on was handed to the wrong variable, and
        // the red-warnings cast was the only thing that complained.
        // A positional destructure is a contract between two lists that
        // nothing checks but the types.
        //
        // Submitted AND approved both count: one is waiting on a
        // decision, the other on a load, and a badge that counted only
        // the first would read zero while a batch sat approved and
        // unloaded.
        supabase.from('import_batches').select('id, status').in('status', ['submitted', 'approved']),
      ])
      if (cancelled) return
      if (aggRes.error) {
        setAuthErr('Could not load console data: ' + aggRes.error.message)
        setLoading(false)
        return
      }
      // Build id → company_env map from the companion query, then join.
      // Defensive: if envRes errored (non-fatal), the map is empty and
      // aggregates render with company_env=undefined (Env pill shows '—',
      // filter shows all rows regardless of envFilter — never hides A1).
      const envMap = new Map<number, 'production' | 'test' | 'demo'>()
      // 🔴 Its OWN map, not a field spread onto the aggregate rows.
      // refreshAggregates (the Refresh button) replaces aggregates with
      // the raw RPC result and does NOT redo this join — so company_env
      // is lost on refresh and the Env pill falls back to '—'. That is
      // pre-existing and reported, not fixed here; keeping the bulk flag
      // in a separate map means the badge does not inherit it.
      const bulkMap = new Map<number, boolean>()
      for (const r of (envRes.data ?? []) as Array<{ id: number; company_env: 'production' | 'test' | 'demo'; bulk_onboarding_enabled: boolean | null }>) {
        envMap.set(r.id, r.company_env)
        bulkMap.set(r.id, r.bulk_onboarding_enabled === true)
      }
      setBulkFlags(bulkMap)
      setAwaitingReview(((queueRes.data ?? []) as Array<{ id: number }>).length)
      const aggWithEnv = ((aggRes.data ?? []) as CompanyAggregate[]).map(a => ({
        ...a,
        company_env: envMap.get(a.company_id),
      }))
      setAggregates(aggWithEnv)
      // Spike flags + settings + error-rate are non-fatal — console
      // renders without them (with sensible defaults).
      if (!flagsRes.error) setSpikeFlags((flagsRes.data ?? []) as SpikeFlag[])
      else console.warn('[admin_console] spike flags load failed:', flagsRes.error.message)
      if (!settingsRes.error && settingsRes.data) {
        const row = settingsRes.data as PlatformSettingsRow & { api_cost_rates?: { plate_read_usd: number; vin_lookup_usd: number } }
        setPlatformSettings(row)
        if (row.api_cost_rates) setCostRates(row.api_cost_rates)
      } else if (settingsRes.error) {
        console.warn('[admin_console] platform_settings load failed:', settingsRes.error.message)
      }
      if (!errorRateRes.error) setErrorRate24h(errorRateRes.count ?? 0)
      else console.warn('[admin_console] error-rate load failed:', errorRateRes.error.message)
      // Red-warnings rollup — non-fatal; if it errors, panel shows the
      // error inline rather than blocking the whole console.
      if (!redWarningsRes.error) {
        setRedWarnings((redWarningsRes.data ?? []) as RedWarning[])
        setRedWarningsError(null)
        setRedWarningsLoadedAt(new Date().toISOString())
      } else {
        setRedWarningsError(redWarningsRes.error.message)
        console.warn('[admin_console] red-warnings load failed:', redWarningsRes.error.message)
      }
      setLoading(false)
    }
    gate()
    return () => { cancelled = true }
  }, [])

  // 2026-08-21 — Commit 2 lazy fetch on first Properties-tab open.
  // Deliberately NOT included in the mount-time Promise.all above so a
  // super-admin who never opens Properties never pays for the 5-table
  // aggregate. On subsequent switches, cached data (perPropertyLoaded)
  // is used — a manual refresh button in the tab body reruns the RPC
  // when Jose wants a fresh count.
  // ══════════════════════════════════════════════════════════════════
  // 🔴 THIS EFFECT USED TO CANCEL ITS OWN REQUEST, EVERY TIME.
  // ══════════════════════════════════════════════════════════════════
  // The dep array included perPropertyLoading, which the effect SETS on
  // its first line. So: run → setLoading(true) → a dep changed → React
  // runs the cleanup, which sets cancelled = true for the invocation
  // whose request is still in flight → the effect re-runs and bails on
  // the guard → the original .then fires, sees cancelled, and returns
  // without clearing anything.
  //
  // The result was deterministic, not a race: perPropertyLoading stuck
  // true and perPropertyLoaded stuck false, forever.
  //
  // 🔴 And there was no way out of it on the screen. The body renders
  // the spinner while `perPropertyLoading && !perPropertyLoaded`, and
  // the Refresh button is `disabled={perPropertyLoading}` — so the
  // stuck flag both showed "Loading per-property activity…" and greyed
  // out the only manual retry. refreshPerProperty itself is a plain
  // async function and was always correct; it just could not be
  // reached.
  //
  // The in-flight guard is a ref now, because that is what it always
  // was: a piece of bookkeeping that must NOT participate in
  // rendering. Putting it in state is what dragged it into the deps.
  //
  // Measured before changing it: the RPC answers in 562ms with 21 rows
  // and no error, as an active admin. The data layer was never the
  // problem.
  useEffect(() => {
    if (tab !== 'properties' || perPropertyLoaded || perPropertyInFlight.current) return
    perPropertyInFlight.current = true
    let cancelled = false
    setPerPropertyLoading(true)
    setPerPropertyError(null)
    supabase.rpc('get_console_per_property_activity').then(({ data, error }) => {
      perPropertyInFlight.current = false
      // 🔴 Cleared whether or not this invocation was cancelled. A
      // cancelled run that leaves the flag set is the bug above wearing
      // a different hat — the spinner stays and Refresh stays disabled.
      setPerPropertyLoading(false)
      if (cancelled) return
      if (error) {
        setPerPropertyError(error.message)
        return
      }
      setPerProperty((data ?? []) as PerPropertyActivity[])
      setPerPropertyLoaded(true)
    })
    return () => { cancelled = true }
  }, [tab, perPropertyLoaded])

  // 2026-08-21 Defect 2 fix — red-warnings retry handler. Called by the
  // Retry button that appears inside the error box (Mateo: "If a retry
  // affordance is cheap, add one. Jose's only recourse today is a page
  // reload.").
  async function retryRedWarnings() {
    setRedWarningsRetrying(true)
    setRedWarningsError(null)
    const { data, error } = await supabase.rpc('get_console_red_warnings', { p_company_env: null })
    setRedWarningsRetrying(false)
    if (error) {
      setRedWarningsError(error.message)
      return
    }
    setRedWarnings((data ?? []) as RedWarning[])
    setRedWarningsLoadedAt(new Date().toISOString())
  }

  // Manual refresh — button in the Properties tab body.
  async function refreshPerProperty() {
    setPerPropertyLoading(true)
    setPerPropertyError(null)
    const { data, error } = await supabase.rpc('get_console_per_property_activity')
    if (error) {
      setPerPropertyError(error.message)
      setPerPropertyLoading(false)
      return
    }
    setPerProperty((data ?? []) as PerPropertyActivity[])
    setPerPropertyLoaded(true)
    setPerPropertyLoading(false)
  }

  // B228 Phase 3 — super_admin_deactivate_company RPC call.
  // Server-side enforces super-admin role check; client UX gates with
  // type-to-confirm. After success: refresh aggregates so the CRM row
  // reflects the new is_active state; close drawer to nudge the
  // operator out of the just-deactivated context.
  async function deactivateCurrent() {
    if (!drawerCompany) return
    if (confirmTyped.trim() !== drawerCompany.name) return
    setDeactivating(true)
    const { data, error } = await supabase.rpc('super_admin_deactivate_company', {
      p_company_id: drawerCompany.id,
      p_reason:     deactivateReason.trim() || null,
    })
    setDeactivating(false)
    if (error) {
      alert('Deactivate failed: ' + error.message)
      return
    }
    const result = data as { ok?: boolean; users_affected?: number; reason?: string } | null
    if (!result?.ok) {
      alert('Deactivate did not complete: ' + (result?.reason ?? 'unknown'))
      return
    }
    // Refresh aggregates so the CRM row's state badge updates.
    const { data: refreshed } = await supabase.rpc('get_console_aggregates')
    if (refreshed) setAggregates(refreshed as CompanyAggregate[])
    setDeactivateOpen(false)
    setConfirmTyped('')
    setDeactivateReason('')
    setDrawerCompany(null)
    alert(`Deactivated. Users affected: ${result.users_affected ?? 0}.`)
  }

  // Reactivate — pure mirror, no type-to-confirm (reversal is benign;
  // the type-gate was for blast-radius on the destructive side).
  async function reactivateCurrent() {
    if (!drawerCompany) return
    if (!window.confirm(`Reactivate ${drawerCompany.name}? Restores access for all users at the company.`)) return
    setReactivating(true)
    const { data, error } = await supabase.rpc('super_admin_reactivate_company', {
      p_company_id: drawerCompany.id,
    })
    setReactivating(false)
    if (error) {
      alert('Reactivate failed: ' + error.message)
      return
    }
    const result = data as { ok?: boolean; users_affected?: number; reason?: string } | null
    if (!result?.ok) {
      alert('Reactivate did not complete: ' + (result?.reason ?? 'unknown'))
      return
    }
    const { data: refreshed } = await supabase.rpc('get_console_aggregates')
    if (refreshed) setAggregates(refreshed as CompanyAggregate[])
    setDrawerCompany({ ...drawerCompany, is_active: true })
    alert(`Reactivated. Users restored: ${result.users_affected ?? 0}.`)
  }

  // Phase A — bulk onboarding switch.
  //
  // 🔴 Through set_company_bulk_onboarding(), not an UPDATE.
  // companies_protected_columns_guard refuses a direct `authenticated`
  // write to this column, so an UPDATE here would fail; and the RPC is
  // what writes the audit row carrying the PRIOR value, because
  // "turned it on" and "re-saved it already on" are different events.
  //
  // The RPC takes the company NAME and is super-admin-only. It returns
  // company_not_found rather than a quiet no-op for a name that does
  // not resolve.
  async function setBulkOnboarding(enabled: boolean) {
    if (!drawerCompany) return
    const verb = enabled ? 'Switch ON' : 'Switch OFF'
    if (!window.confirm(
      `${verb} bulk resident onboarding for ${drawerCompany.name}?\n\n` +
      (enabled
        ? 'Their company administrators will be able to upload a resident file for review. Nothing loads without your approval.'
        : 'Their administrators will no longer be able to upload or submit. Batches already submitted are unaffected.')
    )) return

    setBulkToggling(true)
    // 🔴 p_company, not p_company_name — the parameter names are the
    // RPC's API under PostgREST, and a wrong one is PGRST202
    // ("could not find the function"), not a type error. Read from the
    // function definition, not from memory.
    const { data, error } = await supabase.rpc('set_company_bulk_onboarding', {
      p_company: drawerCompany.name,
      p_enabled: enabled,
    })
    setBulkToggling(false)
    if (error) {
      alert('Could not change the switch: ' + error.message)
      return
    }
    // The RPC reports refusals in `error` inside a 200 body — ok:false
    // with not_signed_in / not_super_admin / company_not_found. A
    // missing company is an explicit error there rather than a quiet
    // no-op, so it must not be read as success.
    const result = data as { ok?: boolean; error?: string; was?: boolean; changed?: boolean } | null
    if (!result?.ok) {
      alert('The switch did not change: ' + (result?.error ?? 'unknown'))
      return
    }
    // 🔴 Read it back rather than trusting the call. The whole point of
    // this switch is that it is the thing standing between a tenant and
    // a bulk write, so "we asked" is not the same as "it is set".
    const { data: back } = await supabase
      .from('companies').select('bulk_onboarding_enabled').eq('id', drawerCompany.id).maybeSingle()
    const now = (back as { bulk_onboarding_enabled?: boolean } | null)?.bulk_onboarding_enabled === true
    setDrawerCompany({ ...drawerCompany, bulk_onboarding_enabled: now })
    // And the row badge, so the list agrees with the drawer without a
    // reload. Read back from the RPC's own verification above, not from
    // what was requested.
    setBulkFlags(prev => { const next = new Map(prev); next.set(drawerCompany.id, now); return next })
    if (now !== enabled) {
      alert(`The switch reads back as ${now ? 'ON' : 'OFF'}, not ${enabled ? 'ON' : 'OFF'}. Check the company before relying on it.`)
    }
  }

  // B228 Phase 4 — validate permit_tiers before save (matches legacy
  // /admin logic; catalog script would reject a malformed bands JSONB).
  function validatePermitTiers(tiers: PermitTier[]): string | null {
    if (!Array.isArray(tiers) || tiers.length === 0) return null
    for (let i = 0; i < tiers.length; i++) {
      const t = tiers[i]
      if (typeof t.rate_cents !== 'number' || !Number.isFinite(t.rate_cents) || t.rate_cents < 0)
        return `Band ${i + 1}: rate must be a non-negative number`
      const isLast = i === tiers.length - 1
      if (isLast) {
        if (t.up_to !== null) return `Trailing band ${i + 1} must have up_to=null (∞)`
      } else {
        if (typeof t.up_to !== 'number' || !Number.isFinite(t.up_to) || t.up_to < 1)
          return `Band ${i + 1}: up_to must be a positive integer`
        const prev = i > 0 ? tiers[i - 1].up_to ?? 0 : 0
        if (t.up_to <= prev) return `Band ${i + 1}: up_to must be > previous band's up_to`
      }
    }
    return null
  }

  // B228 Phase 4 — Default Branding save (logo url + color theme).
  // SAME platform_settings.upsert as legacy /admin savePlatformSettings —
  // both surfaces write the same id=1 row, one source of truth.
  async function saveBrandingDefaults() {
    setSavingBranding(true)
    setSettingsMsg(null)
    const fields = {
      default_logo_url: platformSettings.default_logo_url ?? null,
      default_theme:    platformSettings.default_theme    ?? 'gold',
    }
    const { error } = await supabase.from('platform_settings').upsert({ id: 1, ...fields, updated_at: new Date().toISOString() })
    setSavingBranding(false)
    if (error) { setSettingsMsg('Branding save failed: ' + error.message); return }
    setSettingsMsg('Branding defaults saved.')
    setTimeout(() => setSettingsMsg(null), 3000)
  }

  // B228 Phase 4 — Default Support Info save. Same write path.
  async function saveSupportDefaults() {
    setSavingSupport(true)
    setSettingsMsg(null)
    const fields = {
      default_support_phone:   platformSettings.default_support_phone   ?? null,
      default_support_email:   platformSettings.default_support_email   ?? null,
      default_support_website: platformSettings.default_support_website ?? null,
    }
    const { error } = await supabase.from('platform_settings').upsert({ id: 1, ...fields, updated_at: new Date().toISOString() })
    setSavingSupport(false)
    if (error) { setSettingsMsg('Support save failed: ' + error.message); return }
    setSettingsMsg('Support defaults saved.')
    setTimeout(() => setSettingsMsg(null), 3000)
  }

  // B228 Phase 4 — Base Subscription Pricing save. Same write path as
  // legacy /admin savePricing; permit_tiers validated identically.
  // rate_cents stored INSIDE the JSONB (matches catalog script's
  // expectation; UI does ×100 on save + ÷100 on display).
  async function savePricingSettings() {
    const tiersErr = validatePermitTiers((platformSettings.permit_tiers ?? []) as PermitTier[])
    if (tiersErr) { setPricingMsg('Error: ' + tiersErr); return }
    setSavingPricing(true)
    setPricingMsg(null)
    const fields = {
      price_pm_only_base:                  platformSettings.price_pm_only_base,
      price_pm_only_per_property:          platformSettings.price_pm_only_per_property,
      price_enforcement_only_base:         platformSettings.price_enforcement_only_base,
      price_enforcement_only_per_property: platformSettings.price_enforcement_only_per_property,
      permit_tiers:                        platformSettings.permit_tiers,
    }
    const { error } = await supabase.from('platform_settings').upsert({ id: 1, ...fields, updated_at: new Date().toISOString() })
    setSavingPricing(false)
    if (error) { setPricingMsg('Pricing save failed: ' + error.message); return }
    setPricingMsg('Pricing saved.')
    setTimeout(() => setPricingMsg(null), 3000)
  }

  // B228 Phase 4 — Logo upload helper. Uploads to the shared `logos`
  // bucket (same as legacy /admin uploadLogo), returns the public URL
  // via callback so caller can setPlatformSettings.
  async function uploadLogo(file: File): Promise<string | null> {
    if (file.size > 2 * 1024 * 1024) {
      setSettingsMsg('Logo file exceeds 2 MB limit.')
      return null
    }
    const ext = file.name.split('.').pop() || 'png'
    const filePath = `platform/logo-${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('logos').upload(filePath, file, { upsert: true })
    if (error) { setSettingsMsg('Logo upload failed: ' + error.message); return null }
    const { data: urlData } = supabase.storage.from('logos').getPublicUrl(filePath)
    return urlData.publicUrl
  }

  // B228 Phase 2 — acknowledge (dismiss) a spike flag. 7-day default
  // dismiss window (handled server-side in the RPC). Local-patch the
  // flag out of state so it disappears immediately; full refresh on
  // next manual reload picks up any new flags.
  async function acknowledgeFlag(companyId: number, flagType: SpikeFlag['flag_type']) {
    const key = `${companyId}:${flagType}`
    setAcking(key)
    const { data, error } = await supabase.rpc('acknowledge_console_flag', {
      p_company_id:    companyId,
      p_flag_type:     flagType,
      p_dismiss_until: null,
      p_note:          null,
    })
    setAcking(null)
    if (error) {
      alert('Could not acknowledge flag: ' + error.message)
      return
    }
    const result = data as { ok?: boolean; error?: string } | null
    if (result?.error) {
      alert('Could not acknowledge flag: ' + result.error)
      return
    }
    setSpikeFlags(prev => prev.filter(f => !(f.company_id === companyId && f.flag_type === flagType)))
  }

  async function openDrawer(companyId: number) {
    setDrawerLoading(true)
    setDrawerCompany(null)
    setPmPropertyPermits(null)
    setFootprint(null)
    setFootprintError(null)
    setFootprintExpanded(false)
    setFpLogins(null)
    setFpLoginsFailed(false)
    setByPropExpanded(false)
    const { data, error } = await supabase
      .from('companies')
      .select('id, name, primary_contact_name, billing_email, phone, address, tier, tier_type, account_state, is_active, created_at, stripe_customer_id, tdlr_license_number, bulk_onboarding_enabled')
      .eq('id', companyId)
      .single()
    if (error) {
      alert('Could not load company detail: ' + error.message)
      setDrawerLoading(false)
      return
    }
    const detail = data as CompanyDetail
    setDrawerCompany(detail)
    setDrawerLoading(false)

    // B228 Phase 2 — for PM-track subscribers, fetch the per-property
    // approved-permit breakdown. RPC returns empty for non-PM, so the
    // tier_type guard is belt-and-suspenders (UI section hides on
    // empty array anyway).
    if (detail.tier_type === 'property_management') {
      const { data: permits, error: permitsErr } = await supabase.rpc('get_console_pm_property_permits', { p_company_id: companyId })
      if (!permitsErr) setPmPropertyPermits((permits ?? []) as PmPropertyPermit[])
      else console.warn('[admin_console] pm property permits load failed:', permitsErr.message)
    }

    // 2026-07-20 — subscriber footprint counts. Six parallel count-only
    // queries + one per-property groupBy, all via existing admin_all_*
    // RLS (no RPC). All is_active-agnostic — "on the books" count.
    //
    // .eq('company', name) NOT .ilike — per convention codified in
    // 743e519 (pm_plate_lookup hardening). Both sides are trim-clean
    // post the July 15 trim triggers + Jose's July 20 whitespace check
    // (0 rows). This surface is another one the future company_id
    // migration retires structurally.
    //
    // count-only via head:true + count:'exact' — no row payload over
    // the wire. Fast even with much larger tenants than today.
    //
    // Defensive: if the Promise.all errors, setFootprintError captures
    // the message and the section renders a subtle unavailable-plus-
    // retry chip. Drawer contact/billing/state content unaffected.
    try {
      const name = detail.name
      const [resRes, mgrRes, laRes, caRes, drvRes, byPropRes] = await Promise.all([
        supabase.from('residents')
          .select('id', { count: 'exact', head: true })
          .eq('company', name),
        supabase.from('user_roles')
          .select('id', { count: 'exact', head: true })
          .eq('company', name)
          .eq('role', 'manager'),
        supabase.from('user_roles')
          .select('id', { count: 'exact', head: true })
          .eq('company', name)
          .eq('role', 'leasing_agent'),
        supabase.from('user_roles')
          .select('id', { count: 'exact', head: true })
          .eq('company', name)
          .eq('role', 'company_admin'),
        supabase.from('drivers')
          .select('id', { count: 'exact', head: true })
          .eq('company', name),
        // Per-property residents, PAGED AND COUNT-ASSERTED.
        //
        // 🔴 THIS READ WAS `.select('property').eq('company', name)` AND
        // IT WAS TRUNCATING A1's PANEL EVERY TIME IT OPENED. PostgREST
        // answers at most 1,000 rows with no error; A1 has 1,311
        // residents, and the company filter removes 65 of them. The
        // reduce below then counted what arrived, so the breakdown was a
        // distribution of the first 1,000 rows in PHYSICAL order and
        // summed to exactly 1,000. Measured 2026-12-08: Orleans showed
        // 1 against 278 on file, Alden 274 against 290, Nantucket 284
        // against 297 — 311 residents missing, and four of seven
        // properties close enough to pass a spot-check.
        //
        // A filter is not a bound. `.eq('company', …)` looked like
        // narrowing to verify:readcap and to me; its selectivity is a
        // fact about A1's data, not about this code, and A1 is 95% of
        // the table.
        pageAllResidentProperties(name),
      ])
      // Collect any per-request errors — treat any non-null as failure
      // (fail-safe: partial counts would mislead more than "unavailable").
      const err = resRes.error ?? mgrRes.error
                 ?? laRes.error ?? caRes.error ?? drvRes.error ?? byPropRes.error
      if (err) {
        setFootprintError(err.message)
      } else if (byPropRes.incomplete) {
        // 🔴 A BREAKDOWN THAT CANNOT CONFIRM IT IS COMPLETE IS NOT SHOWN.
        // The whole defect was a smaller number presented as the truth,
        // so the failure mode here is the unavailable-plus-retry chip —
        // never a partial distribution.
        setFootprintError('Resident breakdown could not be read completely.')
      } else {
        // Client-side groupBy for by_property (no GROUP BY over PostgREST).
        const byPropMap = new Map<string, number>()
        for (const r of byPropRes.rows) {
          const key = r.property ?? '(no property)'
          byPropMap.set(key, (byPropMap.get(key) ?? 0) + 1)
        }
        const by_property = Array.from(byPropMap.entries())
          .map(([property, residents]) => ({ property, residents }))
          .sort((a, b) => b.residents - a.residents)
        setFootprint({
          residents:            resRes.count ?? 0,
          managers:             mgrRes.count ?? 0,
          leasing_agents:       laRes.count ?? 0,
          company_admins:       caRes.count ?? 0,
          drivers:              drvRes.count ?? 0,
          by_property,
        })
      }
    } catch (e) {
      setFootprintError(e instanceof Error ? e.message : String(e))
    }

    // ── the auth-side truth, its own request ──────────────────────────
    // Deliberately NOT in the Promise.all above: it crosses into the
    // Admin API through a server route, so it fails for different
    // reasons, and a role-count failure must not blank the footprint
    // tiles or the reverse. When it fails the tile says so instead of
    // falling back to the role-row count, which is the number that
    // caused this.
    try {
      const r = await fetch('/api/admin/footprint-logins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company: detail.name }),
      })
      const j = await r.json().catch(() => null)
      if (r.ok && j?.ok === true) {
        setFpLogins({
          role_rows:        Number(j.role_rows ?? 0),
          accounts_created: Number(j.accounts_created ?? 0),
          ever_signed_in:   Number(j.ever_signed_in ?? 0),
        })
      } else {
        setFpLoginsFailed(true)
      }
    } catch {
      setFpLoginsFailed(true)
    }
  }

  if (loading) {
    return <main style={{ minHeight: '100vh', background: '#0f1117', color: '#888', padding: 24 }}>Loading console…</main>
  }
  if (authErr) {
    return (
      <main style={{ minHeight: '100vh', background: '#0f1117', color: '#f44336', padding: 24, fontFamily: 'Arial' }}>
        <p style={{ fontSize: 13 }}>{authErr}</p>
      </main>
    )
  }

  // ── Row 0 health strip values
  const activeSubs        = aggregates.filter(a => a.is_active).length
  const pastDueSubs       = aggregates.filter(a => a.account_state === 'past_due').length
  const suspendedSubs     = aggregates.filter(a => a.account_state === 'suspended').length
  const totalPermits      = aggregates.reduce((s, a) => s + a.vehicles_active, 0)
  const totalPending      = aggregates.reduce((s, a) => s + a.vehicles_pending, 0)
  // B228 Phase 2 — real metering data
  const totalScans24h     = aggregates.reduce((s, a) => s + a.plate_reads_24h, 0)
  const totalScans30d    = aggregates.reduce((s, a) => s + a.plate_reads_30d, 0)
  const estCost30dUsd     = totalScans30d * (costRates.plate_read_usd ?? 0)
  const activeFlagsCount  = spikeFlags.length

  // 2026-07-20 — filter chain now compounds env filter + search. Env
  // filter first (usually the more selective one — only 1 production row
  // today), then search. Defensive: rows with company_env=undefined (env
  // map missed) render in ALL filter modes so A1 can never be hidden by
  // a transient map load failure.
  const filteredAggregates = aggregates
    .filter(a => envFilter === 'all' || a.company_env === undefined || a.company_env === envFilter)
    .filter(a => searchQ.trim().length === 0 || a.company_name.toLowerCase().includes(searchQ.toLowerCase().trim()))
  const envFilterHiddenCount = aggregates.length - aggregates.filter(a => envFilter === 'all' || a.company_env === undefined || a.company_env === envFilter).length

  // B228 Phase 2 — top consumer for the cost section (by 30d count)
  const topConsumer = aggregates.slice().sort((a, b) => b.plate_reads_30d - a.plate_reads_30d).find(a => a.plate_reads_30d > 0)

  return (
    <main style={{ minHeight: '100vh', background: '#0f1117', color: 'white', fontFamily: 'Arial' }}>
      <div style={{ maxWidth: 1200, margin: '0 auto', padding: '20px 16px 40px' }}>

        {/* Header */}
        <div style={{ marginBottom: 18 }}>
          <p style={{ color: GOLD, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.1em', margin: '0 0 4px' }}>ShieldMyLot</p>
          <h1 style={{ color: 'white', fontSize: 22, fontWeight: 'bold', margin: 0 }}>Super-Admin Console</h1>
          <p style={{ color: '#666', fontSize: 11, margin: '6px 0 0' }}>Internal — decision surface for ownership/leadership.</p>
        </div>

        {/* 4-tab nav (Properties added 2026-08-21 — Commit 2 per-property
            activity view. Placed second so it's adjacent to Console but
            keeps the Console-first ordering the previous 3-tab layout
            established.) */}
        <div style={{ display: 'flex', gap: 3, background: '#1e2535', borderRadius: 8, padding: 3, marginBottom: 16 }}>
          {(['console', 'properties', 'onboarding', 'imports', 'system'] as Tab[]).map(t => {
            const active = tab === t
            const label = t === 'console' ? 'Console'
                        : t === 'properties' ? 'Properties'
                        : t === 'onboarding' ? 'Onboarding'
                        : t === 'imports' ? 'Bulk imports'
                        : 'System'
            return (
              <button key={t} onClick={() => setTab(t)}
                style={{
                  flex: 1, padding: '8px 0',
                  background: active ? GOLD : 'transparent',
                  color:      active ? '#0f1117' : '#888',
                  fontWeight: active ? 'bold' : 'normal',
                  fontSize: 12, border: 'none', borderRadius: 6,
                  cursor: 'pointer', fontFamily: 'Arial',
                }}>
                {label}
                {/* 🔴 The count, not a dot. "Bulk imports ②" tells an
                    operator there is work and how much; a dot tells
                    them only that something changed, which is the
                    thing they will learn to ignore. Hidden at zero,
                    because a badge that is always there stops being a
                    signal. */}
                {t === 'imports' && awaitingReview > 0 && (
                  <span style={{
                    marginLeft: 6, background: active ? '#0f1117' : GOLD,
                    color: active ? GOLD : '#0f1117',
                    borderRadius: 9, padding: '1px 6px',
                    fontSize: 10, fontWeight: 'bold',
                  }}>{awaitingReview}</span>
                )}
              </button>
            )
          })}
        </div>

        {/* ── CONSOLE TAB ─────────────────────────────────────── */}
        {tab === 'console' && (
          <div>
            {/* Row 0 health strip — 6 tiles (cost + flags real per Phase 2) */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 14 }}>
              <HealthTile label="Active Subscribers" value={activeSubs} sub={pastDueSubs > 0 ? `${pastDueSubs} past-due ★` : 'all current'} subColor={pastDueSubs > 0 ? GOLD : '#4caf50'} />
              <HealthTile label="Past-Due" value={pastDueSubs} sub={pastDueSubs > 0 ? 'review dunning' : 'none'} subColor={pastDueSubs > 0 ? '#fbbf24' : '#555'} />
              <HealthTile label="Suspended" value={suspendedSubs} sub={suspendedSubs > 0 ? 'review' : 'none'} subColor={suspendedSubs > 0 ? '#f44336' : '#555'} />
              <HealthTile label="Approved Permits" value={totalPermits} sub={`${totalPending} pending`} subColor="#555" />
              <HealthTile label="Plate Scans 24h" value={totalScans24h} sub={`${totalScans30d} over 30d`} subColor="#555" />
              <HealthTile label="Risk Flags Open"
                value={activeFlagsCount}
                sub={activeFlagsCount > 0 ? 'review ↓' : 'all clear'}
                subColor={activeFlagsCount > 0 ? '#fbbf24' : '#4caf50'} />
            </div>

            {/* B228 Phase 2 — Cost section */}
            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 14, marginBottom: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 10, flexWrap: 'wrap' as const }}>
                <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0 }}>API Cost — 30 days (estimate)</p>
                <p style={{ color: '#666', fontSize: 10, margin: 0 }}>Rates editable in Platform Settings; this view = count × rate.</p>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginBottom: 12 }}>
                <HealthTile label="Plate reads 30d" value={totalScans30d} sub={`@ $${(costRates.plate_read_usd ?? 0).toFixed(4)}/call`} subColor="#555" />
                <HealthTile label="Est. cost 30d" value={`$${estCost30dUsd.toFixed(2)}`} sub="plate reads × rate" subColor="#555" />
                <HealthTile label="Top consumer"
                  value={topConsumer ? topConsumer.company_name : '—'}
                  sub={topConsumer ? `${topConsumer.plate_reads_30d} scans` : 'no scans yet'}
                  subColor="#555" />
                <div style={{ background: '#0f1117', border: '1px dashed #3a4055', borderRadius: 10, padding: 14 }}>
                  <p style={{ color: '#aaa', fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>VIN Lookup</p>
                  <p style={{ color: '#666', fontSize: 16, fontWeight: 'bold', margin: 0 }}>Pending</p>
                  <p style={{ color: '#555', fontSize: 10, margin: '4px 0 0' }}>Meter hook wired, awaits attorney clear</p>
                </div>
              </div>
            </div>

            {/* B228 Phase 2 — Spike Flags */}
            {spikeFlags.length > 0 && (
              <div style={{ background: '#1a1400', border: '1px solid #a16207', borderRadius: 10, padding: 14, marginBottom: 14 }}>
                <p style={{ color: '#fbbf24', fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>
                  Risk Flags ({spikeFlags.length})
                </p>
                <p style={{ color: '#666', fontSize: 10, margin: '0 0 10px' }}>
                  Last-24h volume vs 7-day baseline. Mark "expected" to dismiss for 7 days (e.g. onboarding spike).
                </p>
                {spikeFlags.map((f, i) => {
                  const ackKey = `${f.company_id}:${f.flag_type}`
                  const isAcking = acking === ackKey
                  const pct = f.baseline_7d_avg > 0
                    ? Math.round((f.last_24h / f.baseline_7d_avg - 1) * 100)
                    : null
                  return (
                    <div key={i} style={{ display: 'grid', gridTemplateColumns: '2fr 1.4fr 1.4fr 0.8fr 0.9fr', gap: 8, alignItems: 'center', padding: '8px 0', borderBottom: '1px solid #2a2a08' }}>
                      <span style={{ color: 'white', fontSize: 12 }}>{f.company_name}</span>
                      <span style={{ color: '#aaa', fontSize: 11, textTransform: 'capitalize' }}>{f.flag_type.replace(/_/g, ' ')}</span>
                      <span style={{ color: '#fbbf24', fontSize: 12, fontFamily: 'Arial' }}>
                        {f.last_24h} <span style={{ color: '#666', fontSize: 10 }}>vs {f.baseline_7d_avg.toFixed(1)}/d</span>
                      </span>
                      <span style={{ color: pct !== null && pct > 0 ? '#fbbf24' : '#666', fontSize: 11, textAlign: 'right' }}>
                        {pct !== null ? `+${pct}%` : '—'}
                      </span>
                      <button onClick={() => acknowledgeFlag(f.company_id, f.flag_type)} disabled={isAcking}
                        style={{ padding: '4px 8px', background: '#1e2535', color: isAcking ? '#555' : '#aaa', border: '1px solid #3a4055', borderRadius: 6, cursor: isAcking ? 'not-allowed' : 'pointer', fontSize: 10, fontFamily: 'Arial' }}>
                        {isAcking ? '...' : 'Mark expected'}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            {/* ── RED WARNINGS PANEL ──────────────────────────────
                2026-08-21 — Mateo Jose-asked-for standalone. Two red
                predicates from property-warnings.ts, cross-tenant.

                🔴 STATE MACHINE — mutually exclusive (Defect 2 fix,
                Mateo Aug 21 evening): the panel has EXACTLY ONE of
                three visible bodies at any moment.

                  FAILED  (redWarningsError !== null)
                    → error box + Retry button + count header shows (—)
                    → NO "no red warnings" line, NO rows, NO green text
                  LOADED-EMPTY (error===null && filtered.length===0)
                    → green "No red warnings" line + count shows (0)
                  LOADED-NON-EMPTY (error===null && filtered.length>0)
                    → grouped table + count shows (N)

                Pre-fix bug: error and empty-state rendered SIMULTANEOUSLY.
                The reassuring "no red warnings" text appeared UNDER the
                error box, and the count showed (0) — a monitoring
                surface reporting "clear" during its own failure, which
                is worse than not having the surface. Same class as
                designated-vehicle Finding B v3 + blank-CSV-column: a
                failure path falling through to an empty verdict.
                Provisional mirror. See migration header. */}
            {(() => {
              const redFiltered = redWarnings.filter(w => {
                if (envFilter === 'all') return true
                return w.company_env === envFilter
              })
              const hiddenByEnv = envFilter !== 'all'
                ? redWarnings.filter(w => w.company_env !== envFilter).length
                : 0
              // Group by company → property → rows
              type Grouped = Map<string, Map<string, RedWarning[]>>
              const grouped: Grouped = new Map()
              for (const w of redFiltered) {
                const companyKey = w.company_name ?? '(unresolved company)'
                let byProp = grouped.get(companyKey)
                if (!byProp) { byProp = new Map(); grouped.set(companyKey, byProp) }
                const bucket = byProp.get(w.property)
                if (bucket) bucket.push(w); else byProp.set(w.property, [w])
              }
              // Post-retirement of kind #1 (2026-08-22), only one kind
              // remains. Kept as functions rather than constants so a
              // future re-addition (a new red predicate, not a re-add
              // of the retired one) plugs in without restructuring.
              const kindLabel = (_k: RedWarning['kind']): string =>
                'Enforcement authorized · portal pending'
              const kindTooltip = (_k: RedWarning['kind']): string =>
                'Vehicle is scanning as authorized but portal shows pending (status=pending, is_active=true) — permissive tow risk.'
              const ageDays = (iso: string): number =>
                Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
              // Three-state discriminant — computed ONCE so the whole
              // panel renders one branch.
              const panelState: 'failed' | 'empty' | 'nonempty' =
                redWarningsError !== null ? 'failed'
                : redFiltered.length === 0 ? 'empty'
                : 'nonempty'
              // Count in header — (—) means "no verdict"; (0) means
              // "loaded, verified zero." Never conflate.
              const headerCount = panelState === 'failed' ? '—' : String(redFiltered.length)
              const borderColor = panelState === 'failed'   ? '#f44336'
                                : panelState === 'nonempty' ? '#7c1d1d'
                                :                             '#2a2f3d'
              const headerColor = panelState === 'nonempty' ? '#ff6b6b' : GOLD
              const loadedAtLabel = redWarningsLoadedAt
                ? new Date(redWarningsLoadedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
                : null
              return (
                <div style={{ background: '#161b26',
                              border: `1px solid ${borderColor}`,
                              borderRadius: 10, padding: 14, marginBottom: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                    <p style={{
                      color: headerColor,
                      fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase',
                      letterSpacing: '0.06em', margin: 0,
                    }}>
                      🔴 Red Warnings ({headerCount})
                    </p>
                    {/* Filter recap + last-loaded — visible at all
                        times per Mateo: "empty board and empty *filtered*
                        board must not look identical." */}
                    <span style={{ color: '#7a8394', fontSize: 11, fontStyle: 'italic' }}>
                      {panelState === 'failed' ? 'Load failed — verdict unknown'
                        : envFilter === 'all' ? `All environments (${redWarnings.length} total)`
                        : `${envFilter.charAt(0).toUpperCase() + envFilter.slice(1)} only${hiddenByEnv > 0 ? ` — ${hiddenByEnv} in other envs hidden` : ''}`}
                      {loadedAtLabel && panelState !== 'failed' && (
                        <> · loaded {loadedAtLabel}</>
                      )}
                    </span>
                    {/* 2026-08-21 evening — Refresh control (Mateo:
                        "the console going stale mid-day is real, the
                        panel exists precisely to catch things as they
                        arise"). Kept alongside the loaded-at line so
                        the two carry the freshness story together;
                        hidden on failed state (Retry button in the
                        error box is the affordance there instead). */}
                    {panelState !== 'failed' && (
                      <button onClick={retryRedWarnings} disabled={redWarningsRetrying}
                        title="Re-fetch red warnings from the database"
                        style={{ background: 'transparent', color: redWarningsRetrying ? '#555' : GOLD,
                                 border: '1px solid #2a2f3d', borderRadius: 4,
                                 padding: '2px 8px', fontSize: 10, fontWeight: 'bold',
                                 cursor: redWarningsRetrying ? 'default' : 'pointer',
                                 textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                        {redWarningsRetrying ? '…' : '↻ Refresh'}
                      </button>
                    )}
                  </div>

                  {panelState === 'failed' && (
                    <div style={{ background: '#3a1010', border: '1px solid #f44336', borderRadius: 6,
                                  padding: '10px 14px', color: '#ff6b6b', fontSize: 12 }}>
                      <p style={{ margin: '0 0 6px', fontWeight: 'bold' }}>Red-warnings load failed.</p>
                      <p style={{ margin: '0 0 8px', color: '#ffb0b0', fontFamily: 'Courier New', fontSize: 11 }}>{redWarningsError}</p>
                      <p style={{ margin: '0 0 10px', color: '#e0a458', fontSize: 11 }}>
                        The count above shows (—), NOT (0). Do not treat this as “no warnings” — the query never ran.
                      </p>
                      <button onClick={retryRedWarnings} disabled={redWarningsRetrying}
                        style={{ background: redWarningsRetrying ? '#2a2f3d' : '#7c1d1d',
                                 color: redWarningsRetrying ? '#666' : 'white',
                                 border: '1px solid #a12525', borderRadius: 4,
                                 padding: '5px 12px', fontSize: 11, fontWeight: 'bold',
                                 cursor: redWarningsRetrying ? 'default' : 'pointer' }}>
                        {redWarningsRetrying ? 'Retrying…' : 'Retry'}
                      </button>
                    </div>
                  )}

                  {panelState === 'empty' && (
                    <p style={{ color: '#5fd68a', fontSize: 12, margin: 0, padding: '4px 0' }}>
                      No red warnings {envFilter === 'all' ? 'across any environment' : `in ${envFilter}`}.
                      {hiddenByEnv > 0 && ` (${hiddenByEnv} exist in other environments — toggle All to see.)`}
                    </p>
                  )}

                  {panelState === 'nonempty' && (
                    <div style={{ display: 'grid', gap: 10 }}>
                      {Array.from(grouped.entries()).map(([companyName, byProp]) => (
                        <div key={companyName} style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: 6, padding: 10 }}>
                          <p style={{ color: 'white', fontWeight: 'bold', fontSize: 13, margin: '0 0 6px' }}>{companyName}</p>
                          {Array.from(byProp.entries()).map(([propName, rows]) => (
                            <div key={propName} style={{ marginBottom: 6 }}>
                              <p style={{ color: '#7a8394', fontSize: 11, margin: '0 0 4px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                {propName || '(no property)'} · {rows.length} row{rows.length === 1 ? '' : 's'}
                              </p>
                              <div style={{ overflow: 'auto' }}>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                                  <thead>
                                    <tr style={{ color: '#666', textAlign: 'left' }}>
                                      <th style={{ padding: '4px 8px' }}>Unit</th>
                                      <th style={{ padding: '4px 8px' }}>Plate</th>
                                      <th style={{ padding: '4px 8px' }}>Kind</th>
                                      <th style={{ padding: '4px 8px' }}>status</th>
                                      <th style={{ padding: '4px 8px' }}>is_active</th>
                                      <th style={{ padding: '4px 8px', textAlign: 'right' }}>Age</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {rows.map(r => (
                                      <tr key={r.vehicle_id} style={{ borderTop: '1px solid #2a2f3d' }}>
                                        <td style={{ padding: '6px 8px', color: 'white' }}>{r.unit || '—'}</td>
                                        <td style={{ padding: '6px 8px', color: 'white', fontFamily: 'Courier New', fontWeight: 'bold' }}>{r.plate || '(no plate)'}</td>
                                        <td style={{ padding: '6px 8px', color: '#ff6b6b', fontSize: 11 }} title={kindTooltip(r.kind)}>{kindLabel(r.kind)}</td>
                                        {/* Raw as-stored — Mateo: "show the raw values,
                                            so Jose can assess without a second query." */}
                                        <td style={{ padding: '6px 8px', color: '#aaa', fontFamily: 'Courier New' }}>{r.vehicle_status}</td>
                                        <td style={{ padding: '6px 8px', color: '#aaa', fontFamily: 'Courier New' }}>{String(r.vehicle_is_active)}</td>
                                        <td style={{ padding: '6px 8px', textAlign: 'right', color: '#7a8394', fontSize: 11 }}>{ageDays(r.vehicle_created_at)}d</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}

                  <p style={{ color: '#555', fontSize: 10, margin: '10px 0 0', fontStyle: 'italic' }}>
                    Mirror of app/lib/property-warnings.ts kinds #1 + #5 · read-only, no dismissal · resolve upstream (approve/decline in manager portal, or contact CA)
                  </p>
                </div>
              )
            })()}

            {/* Subscribers CRM */}
            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 14, marginBottom: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' as const }}>
                <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0 }}>
                  Subscribers ({aggregates.length})
                </p>
                <input value={searchQ} onChange={e => setSearchQ(e.target.value)}
                  placeholder="Search company name…"
                  style={{ background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '6px 10px', borderRadius: 6, fontSize: 12, minWidth: 200, fontFamily: 'Arial' }} />
              </div>

              {/* 2026-07-20 — company_env 4-way filter (All | Production | Test | Demo).
                  Default 'all'; URL param ?env= preserves. A1 is currently the only
                  production row — a forgotten "Test only" filter would hide the live
                  customer entirely. The loud banner below is the load-bearing signal;
                  don't collapse it into a subtle pill. */}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const, marginBottom: 10 }}>
                {(['all', 'production', 'test', 'demo'] as const).map(env => {
                  const active = envFilter === env
                  const label  = env === 'all' ? 'All' : env === 'production' ? 'Production' : env === 'test' ? 'Test' : 'Demo'
                  return (
                    <button key={env} onClick={() => setEnvFilter(env)}
                      style={{
                        padding: '5px 12px',
                        background: active ? GOLD : '#1e2535',
                        color: active ? '#0f1117' : '#aaa',
                        border: `1px solid ${active ? GOLD : '#3a4055'}`,
                        borderRadius: 14,
                        fontSize: 11,
                        fontWeight: 'bold',
                        cursor: 'pointer',
                        fontFamily: 'Arial',
                      }}>
                      {label}
                    </button>
                  )
                })}
              </div>

              {/* 🔴 2026-08-21 banner tone refactor (Mateo):
                  - LOUD banner ONLY fires when the filter HIDES the live
                    customer (test/demo). That's the "forgotten filter
                    hides A1" risk the original comment at :710-714
                    warned about — genuinely alarming, keep loud.
                  - MUTED indicator for production (the default) and all.
                    Production-default is not a special state; the muted
                    line satisfies "toggle state visible at all times"
                    without alarming on the normal view. */}
              {(envFilter === 'test' || envFilter === 'demo') && (
                <div style={{
                  background: 'rgba(201,162,39,0.10)',
                  border: `1px solid ${GOLD}`,
                  borderRadius: 8,
                  padding: '8px 12px',
                  marginBottom: 10,
                  color: GOLD,
                  fontSize: 12,
                  fontWeight: 'bold',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap' as const,
                }}>
                  <span>⚠ VIEWING: {envFilter.toUpperCase()} ONLY — production hidden</span>
                  <span style={{ color: '#aaa', fontWeight: 'normal', fontSize: 11 }}>
                    · {envFilterHiddenCount} {envFilterHiddenCount === 1 ? 'company' : 'companies'} hidden
                  </span>
                  <button onClick={() => setEnvFilter('production')}
                    style={{
                      marginLeft: 'auto',
                      padding: '3px 10px',
                      background: 'transparent',
                      color: GOLD,
                      border: `1px solid ${GOLD}`,
                      borderRadius: 12,
                      fontSize: 10,
                      fontWeight: 'bold',
                      cursor: 'pointer',
                      fontFamily: 'Arial',
                    }}>
                    Back to Production
                  </button>
                </div>
              )}
              {(envFilter === 'production' || envFilter === 'all') && (
                <p style={{ color: '#7a8394', fontSize: 11, margin: '0 0 10px', fontStyle: 'italic' }}>
                  {envFilter === 'production'
                    ? `Production only — ${envFilterHiddenCount} test/demo ${envFilterHiddenCount === 1 ? 'company' : 'companies'} hidden. Click All to include them.`
                    : `Showing all environments (production + test + demo). Click Production to filter to live subscribers.`}
                </p>
              )}

              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr style={{ color: '#666', textTransform: 'uppercase', fontSize: 10, letterSpacing: '0.05em' }}>
                      <Th>Company</Th>
                      <Th align="center">Env</Th>
                      <Th>Track</Th>
                      <Th>Tier</Th>
                      <Th align="center">State</Th>
                      <Th align="right">Properties</Th>
                      <Th align="right">Active Vehicles</Th>
                      <Th align="right">Pending</Th>
                      <Th align="right">Viols 30d</Th>
                      <Th align="right">Passes 30d</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAggregates.map(a => (
                      <tr key={a.company_id}
                        onClick={() => openDrawer(a.company_id)}
                        style={{ background: '#0f1117', borderTop: '1px solid #1e2535', cursor: 'pointer' }}>
                        <Td>
                          <span style={{ color: 'white', fontWeight: 'bold' }}>{a.company_name}</span>
                          {/* 🔴 The badge exists so the switch is findable.
                              It is deliberately NOT a control — clicking
                              the row opens the drawer, where the switch
                              lives with its confirm and its explanation. */}
                          {bulkFlags.get(a.company_id) && (
                            <span style={{
                              marginLeft: 8, background: '#0d1f0d', color: '#4caf50',
                              border: '1px solid #2e7d32', borderRadius: 9,
                              padding: '1px 7px', fontSize: 9.5, fontWeight: 'bold',
                              textTransform: 'uppercase', letterSpacing: '0.05em',
                              whiteSpace: 'nowrap',
                            }} title="Bulk resident onboarding is ON — open the row to change it">
                              bulk
                            </span>
                          )}
                        </Td>
                        {/* 2026-07-20 — Env pill. Green production / orange test /
                            purple demo / '—' when unknown (env-map miss, defensive). */}
                        <Td align="center">
                          {a.company_env ? (
                            <span style={{
                              background: a.company_env === 'production' ? '#1a3a1a' : a.company_env === 'test' ? '#3a2a1a' : '#1a1a3a',
                              color:      a.company_env === 'production' ? '#4caf50' : a.company_env === 'test' ? '#f0a020' : '#8090d0',
                              padding: '2px 6px',
                              borderRadius: 4,
                              fontSize: 10,
                              fontWeight: 'bold',
                              letterSpacing: '0.04em',
                            }}>
                              {a.company_env.toUpperCase()}
                            </span>
                          ) : <span style={{ color: '#555' }}>—</span>}
                        </Td>
                        <Td><span style={{ color: '#aaa' }}>{a.company_tier_type ?? '—'}</span></Td>
                        <Td><span style={{ color: '#aaa' }}>{a.company_tier ?? '—'}</span></Td>
                        <Td align="center"><StateBadge state={a.account_state} isActive={a.is_active} /></Td>
                        <Td align="right"><span style={{ color: '#aaa' }}>{a.properties_count}</span></Td>
                        <Td align="right"><span style={{ color: 'white' }}>{a.vehicles_active}</span></Td>
                        <Td align="right">
                          <span style={{ color: a.vehicles_pending > 0 ? GOLD : '#555' }}>{a.vehicles_pending}</span>
                        </Td>
                        <Td align="right"><span style={{ color: '#aaa' }}>{a.violations_30d}</span></Td>
                        <Td align="right"><span style={{ color: '#aaa' }}>{a.passes_30d}</span></Td>
                      </tr>
                    ))}
                    {filteredAggregates.length === 0 && (
                      // 🔴 2026-08-21 empty-state differentiates by
                      // filter (Mateo Aug 21 absence-as-failure-output
                      // rule applied to filters: "No subscribers" and
                      // "No production subscribers" must not render
                      // identically — one may be a data reality, the
                      // other is a filter reminder).
                      <tr><td colSpan={10} style={{ padding: 14, color: '#555', textAlign: 'center' }}>
                        {envFilter === 'production'
                          ? (searchQ.trim().length > 0
                              ? 'No production subscribers match this search. Toggle All to include test/demo.'
                              : 'No production subscribers. Toggle All to see test/demo companies.')
                          : envFilter === 'test'
                            ? 'No test subscribers match. Toggle Production or All to see other environments.'
                          : envFilter === 'demo'
                            ? 'No demo subscribers match. Toggle Production or All to see other environments.'
                          : (searchQ.trim().length > 0
                              ? 'No subscribers match this search.'
                              : 'No subscribers to show.')
                        }
                      </td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p style={{ color: '#555', fontSize: 10, margin: '10px 0 0' }}>Click a row to view contact + billing details.</p>
            </div>
          </div>
        )}

        {/* ── PROPERTIES TAB ─────────────────────────────────────
            2026-08-21 — Commit 2 per-property activity view.
            One row per active property; per-row inferred mode
            (full-service / visitor-only / enforcement-only /
            not-started) + activity counts + last-activity floor.
            Default filter mirrors Console (production only) with
            the same 4-way toggle. No anomaly flags on this view —
            mode inference needs a week of eyes-on before per-mode
            flags can be trusted (Mateo Aug 21: Sugarberry visitor-
            only would trip a "passes with no roster" flag every
            day and be wrong).
        ─────────────────────────────────────────────────────────── */}
        {tab === 'properties' && (() => {
          const filtered = perProperty.filter(r => {
            if (envFilter === 'all') return true
            return r.company_env === envFilter
          }).filter(r => {
            if (searchQ.trim().length === 0) return true
            const q = searchQ.trim().toLowerCase()
            return r.property_name.toLowerCase().includes(q)
                || r.company_name.toLowerCase().includes(q)
          })
          const sorted = [...filtered].sort((a, b) => {
            const av = a[ppSortCol] as string | number
            const bv = b[ppSortCol] as string | number
            let cmp = 0
            if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv
            else cmp = String(av).localeCompare(String(bv))
            return ppSortDir === 'asc' ? cmp : -cmp
          })
          const envFilterHiddenCount = envFilter !== 'all'
            ? perProperty.filter(r => r.company_env !== envFilter).length
            : 0
          function toggleSort(col: PPSortCol) {
            if (ppSortCol === col) setPpSortDir(d => d === 'asc' ? 'desc' : 'asc')
            else { setPpSortCol(col); setPpSortDir(col === 'property_name' || col === 'company_name' ? 'asc' : 'desc') }
          }
          function ModeChip({ mode }: { mode: InferredMode }) {
            const style = mode === 'full-service'    ? { bg: '#0d3d1a', fg: '#5fd68a', label: 'Full-service' }
                        : mode === 'visitor-only'    ? { bg: '#2a1e0f', fg: '#e0a458', label: 'Visitor-only' }
                        : mode === 'enforcement-only'? { bg: '#1e1e2a', fg: '#9a9de8', label: 'Enforcement' }
                        :                              { bg: '#1a1a1a', fg: '#666',    label: 'Not started' }
            return (
              <span style={{ background: style.bg, color: style.fg, fontSize: 10, fontWeight: 'bold',
                             padding: '2px 6px', borderRadius: 4, whiteSpace: 'nowrap' }}>{style.label}</span>
            )
          }
          function EnvChip({ env }: { env: PerPropertyActivity['company_env'] }) {
            const st = env === 'production' ? { bg: '#0d3d1a', fg: '#5fd68a', label: 'PROD' }
                     : env === 'test'       ? { bg: '#2a1e0f', fg: '#e0a458', label: 'TEST' }
                     : env === 'demo'       ? { bg: '#1e1e2a', fg: '#9a9de8', label: 'DEMO' }
                     :                        { bg: '#1a1a1a', fg: '#666',    label: '—' }
            return (
              <span style={{ background: st.bg, color: st.fg, fontSize: 9, fontWeight: 'bold',
                             padding: '1px 5px', borderRadius: 3, letterSpacing: '0.05em' }}>{st.label}</span>
            )
          }
          function daysSince(iso: string): number {
            return Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000))
          }
          function SortArrow({ col }: { col: PPSortCol }) {
            if (ppSortCol !== col) return <span style={{ color: '#3a3f4d', marginLeft: 4 }}>↕</span>
            return <span style={{ color: GOLD, marginLeft: 4 }}>{ppSortDir === 'asc' ? '↑' : '↓'}</span>
          }
          return (
            <div>
              {/* Filter recap — mirrors Console banner discipline. LOUD
                  only for test/demo (hides A1); muted for production/all. */}
              {(envFilter === 'test' || envFilter === 'demo') && (
                <div style={{ background: '#3a2a00', border: '1px solid #C9A227', borderRadius: 8,
                              padding: '10px 14px', marginBottom: 12, color: GOLD, fontSize: 12, fontWeight: 'bold' }}>
                  ⚠ VIEWING: {envFilter.toUpperCase()} ONLY — production properties hidden.
                  <button onClick={() => setEnvFilter('production')}
                    style={{ marginLeft: 12, background: 'transparent', color: GOLD, border: '1px solid #C9A227',
                             padding: '2px 8px', borderRadius: 4, cursor: 'pointer', fontSize: 11, fontWeight: 'bold' }}>
                    Return to production
                  </button>
                </div>
              )}
              {(envFilter === 'production' || envFilter === 'all') && (
                <p style={{ color: '#7a8394', fontSize: 11, margin: '0 0 10px', fontStyle: 'italic' }}>
                  {envFilter === 'production'
                    ? `Production only — ${envFilterHiddenCount} test/demo properties hidden. Toggle All to include them.`
                    : `Showing all environments (${perProperty.length} properties).`}
                </p>
              )}

              {/* Toolbar: env toggle + search + refresh */}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
                <div style={{ display: 'flex', gap: 3, background: '#1e2535', borderRadius: 6, padding: 2 }}>
                  {(['production', 'test', 'demo', 'all'] as EnvFilter[]).map(f => {
                    const active = envFilter === f
                    return (
                      <button key={f} onClick={() => setEnvFilter(f)}
                        style={{ padding: '5px 10px', background: active ? GOLD : 'transparent',
                                 color: active ? '#0f1117' : '#888', fontWeight: active ? 'bold' : 'normal',
                                 fontSize: 11, border: 'none', borderRadius: 4, cursor: 'pointer' }}>
                        {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
                      </button>
                    )
                  })}
                </div>
                <input value={searchQ} onChange={e => setSearchQ(e.target.value)}
                  placeholder="Search property or company…"
                  style={{ flex: 1, minWidth: 200, padding: '6px 10px', background: '#0f1117',
                           border: '1px solid #2a2f3d', borderRadius: 6, color: 'white', fontSize: 12 }} />
                <button onClick={refreshPerProperty} disabled={perPropertyLoading}
                  style={{ padding: '6px 12px', background: perPropertyLoading ? '#2a2f3d' : '#1e2535',
                           color: perPropertyLoading ? '#666' : GOLD, border: '1px solid #2a2f3d',
                           borderRadius: 6, cursor: perPropertyLoading ? 'default' : 'pointer',
                           fontSize: 11, fontWeight: 'bold' }}>
                  {perPropertyLoading ? 'Loading…' : 'Refresh'}
                </button>
              </div>

              {perPropertyError && (
                <div style={{ background: '#3a1010', border: '1px solid #f44336', borderRadius: 8,
                              padding: 12, marginBottom: 12, color: '#ff6b6b', fontSize: 12 }}>
                  Load failed: {perPropertyError}
                </div>
              )}

              {perPropertyLoading && !perPropertyLoaded ? (
                <p style={{ color: '#666', fontSize: 12, padding: 20, textAlign: 'center' }}>Loading per-property activity…</p>
              ) : (
                <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 0, overflow: 'hidden' }}>
                  <div style={{ overflow: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead style={{ background: '#1e2535' }}>
                        <tr style={{ color: '#888', textAlign: 'left' }}>
                          <th style={{ padding: '10px 12px', cursor: 'pointer' }} onClick={() => toggleSort('property_name')}>Property<SortArrow col="property_name" /></th>
                          <th style={{ padding: '10px 12px', cursor: 'pointer' }} onClick={() => toggleSort('company_name')}>Company<SortArrow col="company_name" /></th>
                          <th style={{ padding: '10px 12px' }}>Env</th>
                          <th style={{ padding: '10px 12px' }}>Mode</th>
                          <th style={{ padding: '10px 12px', textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('residents_active')}>Res<SortArrow col="residents_active" /></th>
                          <th style={{ padding: '10px 12px', textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('vehicles_active')}>Veh<SortArrow col="vehicles_active" /></th>
                          <th style={{ padding: '10px 12px', textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('spaces_active')}>Spc<SortArrow col="spaces_active" /></th>
                          <th style={{ padding: '10px 12px', textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('violations_30d')}>Vio 30d<SortArrow col="violations_30d" /></th>
                          <th style={{ padding: '10px 12px', textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('passes_30d')}>Pass 30d<SortArrow col="passes_30d" /></th>
                          <th style={{ padding: '10px 12px', textAlign: 'right', cursor: 'pointer' }} onClick={() => toggleSort('last_activity_at')}>Last act<SortArrow col="last_activity_at" /></th>
                        </tr>
                      </thead>
                      <tbody>
                        {sorted.length === 0 ? (
                          <tr><td colSpan={10} style={{ padding: 24, textAlign: 'center', color: '#666', fontSize: 12 }}>
                            {/* Absence-as-failure-output rule (feedback_
                                absence_must_not_be_failure_output.md).
                                Distinguish "filter excludes everything"
                                from "nothing to show at all". */}
                            {envFilter === 'production' ? (searchQ.trim().length > 0
                              ? 'No production properties match this search. Toggle All to include test/demo.'
                              : 'No production properties. Toggle All to see test/demo.')
                             : envFilter === 'test' ? 'No test properties match. Toggle Production or All to broaden.'
                             : envFilter === 'demo' ? 'No demo properties match. Toggle Production or All to broaden.'
                             : (searchQ.trim().length > 0 ? 'No properties match this search.' : 'No properties to show.')}
                          </td></tr>
                        ) : sorted.map(r => {
                          const mode = inferMode(r)
                          const lastActDays = daysSince(r.last_activity_at)
                          const isFloor = r.last_activity_at === r.property_created_at
                          return (
                            <tr key={r.property_id} style={{ borderTop: '1px solid #2a2f3d' }}>
                              <td style={{ padding: '10px 12px', color: 'white', fontWeight: 'bold' }}>{r.property_name}</td>
                              <td style={{ padding: '10px 12px', color: '#aaa' }}>{r.company_name}</td>
                              <td style={{ padding: '10px 12px' }}><EnvChip env={r.company_env} /></td>
                              <td style={{ padding: '10px 12px' }}><ModeChip mode={mode} /></td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', color: r.residents_active > 0 ? 'white' : '#555' }}>{r.residents_active}</td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', color: r.vehicles_active > 0 ? 'white' : '#555' }}>{r.vehicles_active}</td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', color: r.spaces_active > 0 ? 'white' : '#555' }}>{r.spaces_active}</td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', color: r.violations_30d > 0 ? 'white' : '#555' }}>{r.violations_30d}</td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', color: r.passes_30d > 0 ? 'white' : '#555' }}>{r.passes_30d}</td>
                              <td style={{ padding: '10px 12px', textAlign: 'right', color: '#7a8394', fontSize: 11 }}>
                                {isFloor
                                  /* Floor case: last_activity_at fell back to
                                     property.created_at (no activity in any
                                     source). Render as "since create" so a
                                     bare "N days ago" isn't misread as "had
                                     activity N days ago". */
                                  ? <span style={{ color: '#555' }}>none · {lastActDays}d since create</span>
                                  : `${lastActDays}d ago`}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  {sorted.length > 0 && (
                    <div style={{ padding: '10px 14px', background: '#0f1117', borderTop: '1px solid #2a2f3d',
                                  color: '#555', fontSize: 10, display: 'flex', justifyContent: 'space-between' }}>
                      <span>{sorted.length} of {perProperty.length} properties · mode inferred client-side (no anomaly flags in v1)</span>
                      <span>Last activity = max of residents · vehicles · violations · passes; floor = property.created_at</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })()}

        {/* ── ONBOARDING TAB ──────────────────────────────────── */}
        {tab === 'onboarding' && (
          <div>
            {/* Tool links */}
            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 18, marginBottom: 14 }}>
              <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 14px' }}>Onboarding Tools</p>
              <div style={{ display: 'grid', gap: 10 }}>
                <a href="/admin/proposal-codes/new"
                  style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: 8, padding: 14, textDecoration: 'none', color: 'white' }}>
                  <p style={{ color: 'white', fontSize: 13, fontWeight: 'bold', margin: '0 0 4px' }}>Generate Proposal Code →</p>
                  <p style={{ color: '#888', fontSize: 11, margin: 0 }}>Onboard a new subscriber. Stages Stripe price catalog + sets initial entitlements.</p>
                </a>
                <a href="/admin"
                  style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: 8, padding: 14, textDecoration: 'none', color: 'white' }}>
                  <p style={{ color: 'white', fontSize: 13, fontWeight: 'bold', margin: '0 0 4px' }}>Legacy /admin (CRUD + bulk + audit log) →</p>
                  <p style={{ color: '#888', fontSize: 11, margin: 0 }}>Company / Property / User / Driver / Facility CRUD + bulk upload + audit log. Operational surfaces stay here per Phase 4 scope.</p>
                </a>
              </div>
            </div>

            {/* B228 Phase 4 — Base Subscription Pricing editor migrated
                from legacy /admin Platform tab. SAME platform_settings
                write path as legacy savePricing; both surfaces update
                the same id=1 row. rate_cents stored INSIDE permit_tiers
                JSONB (matches catalog script); UI shows/edits dollars. */}
            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 18 }}>
              <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>Base Subscription Pricing</p>
              <p style={{ color: '#666', fontSize: 11, margin: '0 0 14px' }}>3-tier model: base fee + per-property; PM-Only adds graduated per-permit metering. Changes apply to new signups.</p>

              {/* PM-Only card */}
              <div style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: 8, padding: 12, marginBottom: 12 }}>
                <p style={{ color: '#4fc3f7', fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 10px' }}>PM-Only · self-serve</p>
                <PriceRow label="Base / mo" value={platformSettings.price_pm_only_base}
                  onChange={v => setPlatformSettings(s => ({ ...s, price_pm_only_base: v }))} />
                <PriceRow label="Per Property / mo" value={platformSettings.price_pm_only_per_property}
                  onChange={v => setPlatformSettings(s => ({ ...s, price_pm_only_per_property: v }))} />

                <p style={{ color: '#888', fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '12px 0 6px', fontWeight: 'bold' }}>Graduated Permit Tiers</p>
                <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 60px', gap: 4, marginBottom: 4 }}>
                  <p style={{ color: '#666', fontSize: 9, margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Up to</p>
                  <p style={{ color: '#666', fontSize: 9, margin: 0, textTransform: 'uppercase', letterSpacing: '0.05em' }}>$ / Permit</p>
                  <div />
                </div>
                {((platformSettings.permit_tiers ?? []) as PermitTier[]).map((band, idx, arr) => {
                  const isLast = idx === arr.length - 1
                  return (
                    <div key={idx} style={{ display: 'grid', gridTemplateColumns: '100px 1fr 60px', gap: 4, alignItems: 'center', marginBottom: 4 }}>
                      {isLast ? (
                        <span style={{ color: '#888', fontSize: 13, fontStyle: 'italic', paddingLeft: 4 }}>∞</span>
                      ) : (
                        <input type="number" min={1} step={1} value={band.up_to ?? ''}
                          onChange={e => {
                            const v = e.target.value === '' ? null : parseInt(e.target.value, 10)
                            setPlatformSettings(s => {
                              const next = [...((s.permit_tiers ?? []) as PermitTier[])]
                              next[idx] = { ...next[idx], up_to: v }
                              return { ...s, permit_tiers: next }
                            })
                          }}
                          style={priceInputStyle} />
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <span style={{ color: '#555', fontSize: 10 }}>$</span>
                        <input type="number" min={0} step={0.01} value={(band.rate_cents / 100).toFixed(2)}
                          onChange={e => {
                            const dollars = parseFloat(e.target.value)
                            const cents = Number.isFinite(dollars) ? Math.round(dollars * 100) : 0
                            setPlatformSettings(s => {
                              const next = [...((s.permit_tiers ?? []) as PermitTier[])]
                              next[idx] = { ...next[idx], rate_cents: cents }
                              return { ...s, permit_tiers: next }
                            })
                          }}
                          style={priceInputStyle} />
                      </div>
                      {!isLast && arr.length > 1 ? (
                        <button type="button"
                          onClick={() => setPlatformSettings(s => ({ ...s, permit_tiers: ((s.permit_tiers ?? []) as PermitTier[]).filter((_, i) => i !== idx) }))}
                          style={{ background: '#3a1a1a', color: '#f44336', border: '1px solid #b71c1c', borderRadius: 4, padding: '4px 6px', cursor: 'pointer', fontSize: 10 }}>
                          Remove
                        </button>
                      ) : <div />}
                    </div>
                  )
                })}
                <button type="button"
                  onClick={() => setPlatformSettings(s => {
                    const cur = (s.permit_tiers ?? []) as PermitTier[]
                    if (cur.length === 0) return { ...s, permit_tiers: [{ up_to: 50, rate_cents: 200 }, { up_to: null, rate_cents: 100 }] }
                    const last = cur[cur.length - 1]
                    if (last.up_to === null) {
                      const prevBounded = cur.slice(0, -1)
                      const lastBoundedUpTo = prevBounded.length > 0 ? (prevBounded[prevBounded.length - 1].up_to ?? 0) : 0
                      return { ...s, permit_tiers: [...prevBounded, { up_to: lastBoundedUpTo + 50, rate_cents: last.rate_cents }, last] }
                    }
                    return { ...s, permit_tiers: [...cur, { up_to: null, rate_cents: 100 }] }
                  })}
                  style={{ background: '#1e2535', color: '#4fc3f7', border: '1px solid #4fc3f7', borderRadius: 6, padding: '6px 12px', cursor: 'pointer', fontSize: 11, marginTop: 8 }}>
                  + Add Band
                </button>
                <p style={{ color: '#555', fontSize: 9, margin: '8px 0 0', fontStyle: 'italic' }}>Bands fill bottom-up (first band counts permits 1–N; ∞ catches all above the last bounded up_to).</p>
              </div>

              {/* Enforcement-Only card */}
              <div style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: 8, padding: 12, marginBottom: 12 }}>
                <p style={{ color: '#b39ddb', fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 10px' }}>Enforcement-Only · self-serve</p>
                <PriceRow label="Base / mo" value={platformSettings.price_enforcement_only_base}
                  onChange={v => setPlatformSettings(s => ({ ...s, price_enforcement_only_base: v }))} />
                <PriceRow label="Per Property / mo" value={platformSettings.price_enforcement_only_per_property}
                  onChange={v => setPlatformSettings(s => ({ ...s, price_enforcement_only_per_property: v }))} />
                <p style={{ color: '#555', fontSize: 9, margin: '8px 0 0', fontStyle: 'italic' }}>No per-permit metering — Enforcement-Only does not issue PM permits.</p>
              </div>

              {/* Legacy card (negotiated; no inputs) */}
              <div style={{ background: '#0f1117', border: '1px dashed #3a4055', borderRadius: 8, padding: 12, marginBottom: 12 }}>
                <p style={{ color: '#888', fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>Legacy · negotiated</p>
                <p style={{ color: '#666', fontSize: 11, margin: 0 }}>Custom-negotiated pricing set per-proposal-code at issue time. No defaults here.</p>
              </div>

              <button onClick={savePricingSettings} disabled={savingPricing}
                style={{ width: '100%', padding: 10, background: savingPricing ? '#1e2535' : GOLD, color: savingPricing ? '#555' : '#0f1117', fontWeight: 'bold', fontSize: 12, border: 'none', borderRadius: 8, cursor: savingPricing ? 'not-allowed' : 'pointer', fontFamily: 'Arial', marginTop: 4 }}>
                {savingPricing ? 'Saving…' : 'Save Pricing'}
              </button>

              {pricingMsg && (
                <div style={{ padding: 10, marginTop: 10, background: pricingMsg.includes('failed') || pricingMsg.startsWith('Error') ? '#3a1a1a' : '#1a3a1a', border: `1px solid ${pricingMsg.includes('failed') || pricingMsg.startsWith('Error') ? '#b71c1c' : '#2e7d32'}`, borderRadius: 8, color: pricingMsg.includes('failed') || pricingMsg.startsWith('Error') ? '#f44336' : '#4caf50', fontSize: 12 }}>
                  {pricingMsg}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── SYSTEM TAB ──────────────────────────────────────── */}
        {/* ── IMPORTS TAB — the bulk-onboarding approval queue ──
            Its own component file rather than another 400 lines in
            here. The whole surface is server-authorized: every one of
            its four routes runs authorizeImportOperator(), which
            requires an ACTIVE admin. 🔴 Not requireAdmin() — that
            helper never reads is_active. */}
        {tab === 'imports' && <ImportQueue />}

        {tab === 'system' && (
          <div>
            {/* System Health tiles */}
            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 18, marginBottom: 14 }}>
              <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 6px' }}>System Health</p>
              <p style={{ color: '#666', fontSize: 11, margin: '0 0 12px' }}>Only what's cheaply queryable ships as real numbers. External integrations (RLS advisor, response time, last-deploy) render "—" with tooltip — no fake numbers.</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                {/* B228 Phase 4 — REAL error-rate tile from audit_logs. */}
                <HealthTile
                  label="Error rate 24h"
                  value={errorRate24h === null ? '—' : errorRate24h}
                  sub={errorRate24h === null ? 'load failed' : (errorRate24h === 0 ? 'clean' : 'review audit_logs')}
                  subColor={errorRate24h === null ? '#555' : errorRate24h === 0 ? '#4caf50' : '#fbbf24'} />
                <HealthTile label="RLS advisor" value="—" sub="Supabase dashboard only (no API)" subColor="#555" />
                <HealthTile label="Avg response" value="—" sub="DB-perf investigation pending" subColor="#555" />
                <HealthTile label="Last deploy" value="—" sub="Vercel API integration TBD" subColor="#555" />
              </div>
            </div>

            {/* B228 Phase 4 — Settings section: Default Branding +
                Default Support Info migrated from legacy /admin Platform
                tab. SAME platform_settings.upsert; legacy Platform tab
                still works during coexistence. */}
            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 18, marginBottom: 14 }}>
              <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 12px' }}>Settings — Default Branding</p>
              <p style={{ color: '#666', fontSize: 11, margin: '0 0 12px' }}>Applies to all new companies unless overridden per company.</p>

              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>Default logo URL</label>
              <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
                <input value={platformSettings.default_logo_url ?? ''}
                  onChange={e => setPlatformSettings(s => ({ ...s, default_logo_url: e.target.value }))}
                  placeholder="https://…/logo.png"
                  style={{ flex: 1, background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, fontFamily: 'Arial' }} />
                <label style={{ padding: '8px 12px', background: '#1e2535', color: '#aaa', border: '1px solid #3a4055', borderRadius: 6, cursor: 'pointer', fontSize: 11, fontFamily: 'Arial' }}>
                  Upload
                  <input type="file" accept="image/*" style={{ display: 'none' }}
                    onChange={async e => {
                      const f = e.target.files?.[0]; if (!f) return
                      const url = await uploadLogo(f)
                      if (url) setPlatformSettings(s => ({ ...s, default_logo_url: url }))
                      e.target.value = ''
                    }} />
                </label>
              </div>

              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>Default color theme</label>
              <select value={platformSettings.default_theme ?? 'gold'}
                onChange={e => setPlatformSettings(s => ({ ...s, default_theme: e.target.value }))}
                style={{ width: '100%', background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, marginBottom: 14, fontFamily: 'Arial' }}>
                <option value="gold">Gold (Default)</option>
                <option value="blue">Ocean Blue</option>
                <option value="green">Forest Green</option>
                <option value="grey">Steel Grey</option>
                <option value="red">Crimson</option>
              </select>

              <button onClick={saveBrandingDefaults} disabled={savingBranding}
                style={{ width: '100%', padding: 10, background: savingBranding ? '#1e2535' : GOLD, color: savingBranding ? '#555' : '#0f1117', fontWeight: 'bold', fontSize: 12, border: 'none', borderRadius: 8, cursor: savingBranding ? 'not-allowed' : 'pointer', fontFamily: 'Arial' }}>
                {savingBranding ? 'Saving…' : 'Save Branding Defaults'}
              </button>
            </div>

            <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 18, marginBottom: 14 }}>
              <p style={{ color: GOLD, fontWeight: 'bold', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 12px' }}>Settings — Default Support Info</p>
              <p style={{ color: '#666', fontSize: 11, margin: '0 0 12px' }}>Shown to residents and visitors when contacting support.</p>

              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>Default support phone</label>
              <input value={platformSettings.default_support_phone ?? ''}
                onChange={e => setPlatformSettings(s => ({ ...s, default_support_phone: e.target.value }))}
                placeholder="346-428-7864"
                style={{ width: '100%', background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, marginBottom: 10, fontFamily: 'Arial', boxSizing: 'border-box' }} />

              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>Default support email</label>
              <input value={platformSettings.default_support_email ?? ''}
                onChange={e => setPlatformSettings(s => ({ ...s, default_support_email: e.target.value }))}
                placeholder="support@example.com"
                style={{ width: '100%', background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, marginBottom: 10, fontFamily: 'Arial', boxSizing: 'border-box' }} />

              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>Default support website</label>
              <input value={platformSettings.default_support_website ?? ''}
                onChange={e => setPlatformSettings(s => ({ ...s, default_support_website: e.target.value }))}
                placeholder="example.com"
                style={{ width: '100%', background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, marginBottom: 14, fontFamily: 'Arial', boxSizing: 'border-box' }} />

              <button onClick={saveSupportDefaults} disabled={savingSupport}
                style={{ width: '100%', padding: 10, background: savingSupport ? '#1e2535' : GOLD, color: savingSupport ? '#555' : '#0f1117', fontWeight: 'bold', fontSize: 12, border: 'none', borderRadius: 8, cursor: savingSupport ? 'not-allowed' : 'pointer', fontFamily: 'Arial' }}>
                {savingSupport ? 'Saving…' : 'Save Support Defaults'}
              </button>
            </div>

            {settingsMsg && (
              <div style={{ padding: 10, background: settingsMsg.includes('failed') ? '#3a1a1a' : '#1a3a1a', border: `1px solid ${settingsMsg.includes('failed') ? '#b71c1c' : '#2e7d32'}`, borderRadius: 8, color: settingsMsg.includes('failed') ? '#f44336' : '#4caf50', fontSize: 12 }}>
                {settingsMsg}
              </div>
            )}
          </div>
        )}

        {/* ── DRAWER ──────────────────────────────────────────── */}
        {drawerCompany && (
          <div onClick={() => setDrawerCompany(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 100, display: 'flex', justifyContent: 'flex-end' }}>
            <div onClick={e => e.stopPropagation()}
              style={{ background: '#161b26', borderLeft: '1px solid #2a2f3d', width: 380, maxWidth: '90vw', padding: 18, overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <p style={{ color: GOLD, fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0 }}>Subscriber Detail</p>
                <button onClick={() => setDrawerCompany(null)}
                  style={{ background: 'transparent', border: 'none', color: '#888', cursor: 'pointer', fontSize: 18, padding: 4 }}>✕</button>
              </div>

              <p style={{ color: 'white', fontSize: 18, fontWeight: 'bold', margin: '0 0 12px' }}>{drawerCompany.name}</p>

              <DetailRow label="Contact"        value={drawerCompany.primary_contact_name} />
              <DetailRow label="Billing email"  value={drawerCompany.billing_email}        notSetCopy="— (not set — populate or sync from Stripe)" />
              <DetailRow label="Phone"          value={drawerCompany.phone} />
              <DetailRow label="Address"        value={drawerCompany.address} />
              <hr style={{ border: 'none', borderTop: '1px solid #2a2f3d', margin: '14px 0' }} />
              <DetailRow label="Track"          value={drawerCompany.tier_type} />
              <DetailRow label="Tier"           value={drawerCompany.tier} />
              <DetailRow label="Account state"  value={drawerCompany.account_state} />
              <DetailRow label="Is active"      value={drawerCompany.is_active ? 'yes' : 'no'} />
              <DetailRow label="Created"        value={drawerCompany.created_at?.slice(0, 10) ?? null} />
              <DetailRow label="Stripe customer" value={drawerCompany.stripe_customer_id} mono />
              <DetailRow label="TDLR license"   value={drawerCompany.tdlr_license_number} />

              {/* ── Phase A — bulk resident onboarding switch ───────
                  In the drawer, not the row: the row is clickable, and
                  a switch inside a clickable row is a misclick that
                  opens a tenant's bulk-write path.
                  State is shown before the action, and the label says
                  what the switch does rather than what it is called. */}
              <hr style={{ border: 'none', borderTop: '1px solid #2a2f3d', margin: '14px 0' }} />
              <div>
                <p style={{ color: GOLD, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 8px' }}>
                  Bulk resident onboarding
                </p>
                <p style={{ color: drawerCompany.bulk_onboarding_enabled ? '#4caf50' : '#888', fontSize: 12, margin: '0 0 8px' }}>
                  {drawerCompany.bulk_onboarding_enabled
                    ? 'ON — their administrators can upload a resident file for your review.'
                    : 'OFF — their administrators cannot upload or submit.'}
                </p>
                <button
                  onClick={() => setBulkOnboarding(!drawerCompany.bulk_onboarding_enabled)}
                  disabled={bulkToggling}
                  style={{
                    background: 'transparent',
                    border: `1px solid ${drawerCompany.bulk_onboarding_enabled ? '#f44336' : GOLD}`,
                    color: drawerCompany.bulk_onboarding_enabled ? '#f44336' : GOLD,
                    borderRadius: 6, padding: '7px 14px', fontSize: 12, fontWeight: 'bold',
                    cursor: bulkToggling ? 'wait' : 'pointer', opacity: bulkToggling ? 0.5 : 1,
                  }}>
                  {bulkToggling ? 'Saving…' : drawerCompany.bulk_onboarding_enabled ? 'Switch off' : 'Switch on'}
                </button>
                <p style={{ color: '#666', fontSize: 11, margin: '8px 0 0', lineHeight: 1.5 }}>
                  Switching this on lets them submit. It does not load anything —
                  every batch still needs your approval.
                </p>
              </div>

              {/* 2026-07-20 — Subscriber footprint. Collapsed by default;
                  expand for top-line role counts + optional login gap;
                  nested expand for per-property residents breakdown.
                  Defensive: if the counts fetch failed (footprintError set),
                  section shows subtle unavailable notice; drawer's contact
                  + billing + state content unaffected. */}
              <hr style={{ border: 'none', borderTop: '1px solid #2a2f3d', margin: '14px 0' }} />
              <div>
                <button onClick={() => setFootprintExpanded(v => !v)}
                  style={{
                    width: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    color: GOLD,
                    fontSize: 10,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                    fontWeight: 'bold',
                    fontFamily: 'Arial',
                  }}>
                  <span>{footprintExpanded ? '▾' : '▸'} Footprint</span>
                  {footprint !== null && !footprintExpanded && (
                    <span style={{ color: '#666', fontSize: 10, fontWeight: 'normal', textTransform: 'none' }}>
                      {footprint.residents} residents · {footprint.managers + footprint.leasing_agents} PM/LA · {footprint.drivers} drivers
                    </span>
                  )}
                  {footprint === null && footprintError === null && !footprintExpanded && (
                    <span style={{ color: '#555', fontSize: 10, fontStyle: 'italic', textTransform: 'none' }}>Loading…</span>
                  )}
                </button>

                {footprintExpanded && (
                  <div style={{ marginTop: 10 }}>
                    {footprintError !== null && (
                      <div style={{
                        background: '#1e2535',
                        border: '1px solid #3a4055',
                        borderRadius: 6,
                        padding: '8px 10px',
                        color: '#888',
                        fontSize: 11,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}>
                        <span>Footprint counts unavailable.</span>
                        <button onClick={() => { setFootprintError(null); void openDrawer(drawerCompany.id) }}
                          style={{ background: 'transparent', color: GOLD, border: `1px solid ${GOLD}`, padding: '2px 8px', borderRadius: 10, fontSize: 10, cursor: 'pointer', fontFamily: 'Arial' }}>
                          Retry
                        </button>
                      </div>
                    )}
                    {footprintError === null && footprint === null && (
                      <div style={{ color: '#555', fontSize: 11, fontStyle: 'italic', padding: '4px 0' }}>Loading counts…</div>
                    )}
                    {footprint !== null && (
                      <>
                        {/* Top-line role counts */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8, marginBottom: 8 }}>
                          <FootprintCell label="Residents"       value={footprint.residents} />
                          <FootprintCell label="Managers"        value={footprint.managers} />
                          <FootprintCell label="Leasing agents"  value={footprint.leasing_agents} />
                          <FootprintCell label="Company admins"  value={footprint.company_admins} />
                          <FootprintCell label="Drivers"         value={footprint.drivers} />
                        </div>

                        {/* Resident adoption.

                            🔴 THIS USED TO READ "Resident logins: 1281 / 1311 ·
                            30 without a login" and every number in it was the
                            wrong number. `resident_role_logins` counts
                            user_roles rows with role='resident', which bulk
                            import creates at UPLOAD time — before the person
                            has an account. Measured for A1 on 2026-12-08: of
                            1,281 such rows, 714 had no auth user at all, 567
                            had one, and 503 had ever signed in. So the tile
                            overstated accounts by 2.3× and reported the
                            adoption gap as 30 where it was 744.

                            Three numbers now, because they answer three
                            different questions and conflating any two is how
                            the old tile went wrong. "Records on file" is
                            is_active-agnostic per the deactivation model, and
                            says so. */}
                        {footprint.residents > 0 && (
                          <div style={{
                            background: 'rgba(201,162,39,0.06)',
                            border: '1px solid #3a4055',
                            borderRadius: 6,
                            padding: '6px 10px',
                            fontSize: 11,
                            color: '#aaa',
                            marginBottom: 8,
                          }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 14px' }}>
                              <span>
                                <span style={{ color: '#888' }}>Resident records on file: </span>
                                <span style={{ color: 'white', fontWeight: 'bold' }}>{footprint.residents}</span>
                              </span>
                              {fpLogins !== null ? (
                                <>
                                  <span>
                                    <span style={{ color: '#888' }}>Accounts created: </span>
                                    <span style={{ color: 'white', fontWeight: 'bold' }}>{fpLogins.accounts_created}</span>
                                  </span>
                                  <span>
                                    <span style={{ color: '#888' }}>Ever signed in: </span>
                                    <span style={{ color: 'white', fontWeight: 'bold' }}>{fpLogins.ever_signed_in}</span>
                                  </span>
                                </>
                              ) : fpLoginsFailed ? (
                                /* Never fall back to the role-row count: that
                                   number reading as a login count is the whole
                                   defect. */
                                <span style={{ color: '#888', fontStyle: 'italic' }}>Account and sign-in counts unavailable.</span>
                              ) : (
                                <span style={{ color: '#555', fontStyle: 'italic' }}>Reading accounts…</span>
                              )}
                            </div>
                            {fpLogins !== null && (
                              <div style={{ color: '#666', fontSize: 10, marginTop: 3 }}>
                                {footprint.residents - fpLogins.accounts_created > 0
                                  ? `${footprint.residents - fpLogins.accounts_created} with no account yet`
                                  : 'Every resident record has an account'}
                                {' · '}records on file include deactivated residents
                                {' · '}sign-ins are lifetime, not recent
                              </div>
                            )}
                          </div>
                        )}

                        {/* Per-property residents nested expand */}
                        {footprint.by_property.length > 0 && (
                          <div>
                            <button onClick={() => setByPropExpanded(v => !v)}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                padding: 0,
                                cursor: 'pointer',
                                color: '#aaa',
                                fontSize: 10,
                                textTransform: 'uppercase',
                                letterSpacing: '0.05em',
                                fontWeight: 'bold',
                                fontFamily: 'Arial',
                                marginBottom: 6,
                              }}>
                              {byPropExpanded ? '▾' : '▸'} Residents by property ({footprint.by_property.length})
                            </button>
                            {byPropExpanded && (
                              <div style={{ paddingLeft: 12, borderLeft: '1px solid #2a2f3d' }}>
                                {footprint.by_property.map(bp => (
                                  <div key={bp.property} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', fontSize: 11 }}>
                                    <span style={{ color: '#aaa', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{bp.property}</span>
                                    <span style={{ color: 'white', fontWeight: 'bold' }}>{bp.residents}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* B228 Phase 2 — per-property approved-permit breakdown.
                  PM-track subscribers only. Section omitted for enforcement
                  (RPC returns empty). Sales/health signal: which property
                  is heavy, who's drifting toward a tier ceiling. */}
              {drawerCompany.tier_type === 'property_management' && pmPropertyPermits !== null && pmPropertyPermits.length > 0 && (
                <>
                  <hr style={{ border: 'none', borderTop: '1px solid #2a2f3d', margin: '14px 0' }} />
                  <p style={{ color: GOLD, fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 8px' }}>
                    Approved Permits by Property
                  </p>
                  {pmPropertyPermits.map((p, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid #1e2535' }}>
                      <span style={{ color: '#aaa', fontSize: 12, maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.property_name}</span>
                      <span style={{ color: 'white', fontSize: 13, fontWeight: 'bold' }}>{p.approved_permits}</span>
                    </div>
                  ))}
                  <p style={{ color: '#555', fontSize: 10, margin: '8px 0 0' }}>Actuals from live data. Future-subscriber sizing lives in the proposal calculator.</p>
                </>
              )}

              <hr style={{ border: 'none', borderTop: '1px solid #2a2f3d', margin: '14px 0' }} />
              {/* B228 Phase 3 — Deactivate / Reactivate (access-only).
                  account_state is intentionally untouched (dunning + Stripe
                  own it). Type-to-confirm gates the destructive direction;
                  reactivate just does a window.confirm. */}
              {drawerCompany.is_active ? (
                <button onClick={() => setDeactivateOpen(true)}
                  style={{ width: '100%', padding: 10, background: '#3a1a1a', color: '#f44336', border: '1px solid #b71c1c', borderRadius: 8, cursor: 'pointer', fontSize: 12, fontWeight: 'bold', fontFamily: 'Arial' }}>
                  Deactivate subscriber
                </button>
              ) : (
                <button onClick={reactivateCurrent} disabled={reactivating}
                  style={{ width: '100%', padding: 10, background: reactivating ? '#1e2535' : '#1a3a1a', color: reactivating ? '#555' : '#4caf50', border: `1px solid ${reactivating ? '#3a4055' : '#2e7d32'}`, borderRadius: 8, cursor: reactivating ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 'bold', fontFamily: 'Arial' }}>
                  {reactivating ? 'Reactivating…' : 'Reactivate subscriber'}
                </button>
              )}
              <p style={{ color: '#555', fontSize: 10, margin: '8px 0 0' }}>
                Access-only lever. Does not change account_state (Stripe + dunning own that). Routine billing flows are untouched.
              </p>
            </div>
          </div>
        )}

        {/* B228 Phase 3 — type-to-confirm dialog */}
        {deactivateOpen && drawerCompany && (
          <div onClick={() => { if (!deactivating) { setDeactivateOpen(false); setConfirmTyped(''); setDeactivateReason('') } }}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div onClick={e => e.stopPropagation()}
              style={{ background: '#161b26', border: '1px solid #b71c1c', borderRadius: 10, width: 440, maxWidth: '92vw', padding: 20 }}>
              <p style={{ color: '#f44336', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 8px', fontWeight: 'bold' }}>Confirm Deactivate</p>
              <p style={{ color: 'white', fontSize: 14, fontWeight: 'bold', margin: '0 0 6px' }}>{drawerCompany.name}</p>
              <p style={{ color: '#aaa', fontSize: 12, margin: '0 0 14px', lineHeight: 1.5 }}>
                This revokes access for every user at this company. Active sessions are booted on next focus. Reversible via Reactivate. <strong style={{ color: 'white' }}>account_state is NOT changed</strong> — dunning + Stripe own billing state.
              </p>
              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>Reason (optional, audited)</label>
              <input value={deactivateReason} onChange={e => setDeactivateReason(e.target.value)}
                placeholder="e.g. contract breach — abusive scan volume"
                style={{ width: '100%', background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, marginBottom: 12, fontFamily: 'Arial', boxSizing: 'border-box' }} />
              <label style={{ color: '#aaa', fontSize: 11, display: 'block', margin: '0 0 4px' }}>
                Type <strong style={{ color: '#f44336', fontFamily: 'monospace' }}>{drawerCompany.name}</strong> to enable Confirm
              </label>
              <input value={confirmTyped} onChange={e => setConfirmTyped(e.target.value)}
                placeholder={drawerCompany.name}
                style={{ width: '100%', background: '#0f1117', border: '1px solid #2a2f3d', color: 'white', padding: '8px 10px', borderRadius: 6, fontSize: 12, marginBottom: 16, fontFamily: 'monospace', boxSizing: 'border-box' }} />
              <div style={{ display: 'flex', gap: 8 }}>
                <button onClick={deactivateCurrent}
                  disabled={deactivating || confirmTyped.trim() !== drawerCompany.name}
                  style={{ flex: 1, padding: 10, background: (deactivating || confirmTyped.trim() !== drawerCompany.name) ? '#1e2535' : '#3a1a1a', color: (deactivating || confirmTyped.trim() !== drawerCompany.name) ? '#555' : '#f44336', border: `1px solid ${(deactivating || confirmTyped.trim() !== drawerCompany.name) ? '#3a4055' : '#b71c1c'}`, borderRadius: 8, cursor: (deactivating || confirmTyped.trim() !== drawerCompany.name) ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 'bold', fontFamily: 'Arial' }}>
                  {deactivating ? 'Deactivating…' : 'Confirm Deactivate'}
                </button>
                <button onClick={() => { setDeactivateOpen(false); setConfirmTyped(''); setDeactivateReason('') }} disabled={deactivating}
                  style={{ padding: '10px 16px', background: '#1e2535', color: '#aaa', border: '1px solid #3a4055', borderRadius: 8, cursor: deactivating ? 'not-allowed' : 'pointer', fontSize: 12, fontFamily: 'Arial' }}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {drawerLoading && (
          <div style={{ position: 'fixed', bottom: 16, right: 16, background: '#1e2535', padding: '8px 12px', borderRadius: 6, color: '#aaa', fontSize: 11 }}>
            Loading detail…
          </div>
        )}
      </div>
    </main>
  )
}

// ── Inline subcomponents ───────────────────────────────────────────

// B228 Phase 4 — shared price-input row for the pricing editor.
const priceInputStyle: React.CSSProperties = {
  flex: 1, background: '#0a0d14', border: '1px solid #2a2f3d', color: 'white',
  padding: '5px 8px', borderRadius: 4, fontSize: 12, fontFamily: 'Arial', width: '100%', boxSizing: 'border-box',
}

function PriceRow({ label, value, onChange }: { label: string; value: number | null | undefined; onChange: (v: number | null) => void }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 8, alignItems: 'center', marginBottom: 6 }}>
      <span style={{ color: '#aaa', fontSize: 11 }}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <span style={{ color: '#555', fontSize: 10 }}>$</span>
        <input type="number" step={0.01} min={0} value={value ?? ''}
          onChange={e => onChange(e.target.value === '' ? null : parseFloat(e.target.value))}
          style={priceInputStyle} />
      </div>
    </div>
  )
}

function HealthTile({ label, value, sub, subColor }: { label: string; value: number | string; sub: string; subColor: string }) {
  return (
    <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10, padding: 14 }}>
      <p style={{ color: '#aaa', fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>{label}</p>
      <p style={{ color: 'white', fontSize: 22, fontWeight: 'bold', margin: 0 }}>{value}</p>
      <p style={{ color: subColor, fontSize: 10, margin: '4px 0 0' }}>{sub}</p>
    </div>
  )
}

function Th({ children, align = 'left' }: { children: React.ReactNode; align?: 'left' | 'right' | 'center' }) {
  return <th style={{ textAlign: align as React.CSSProperties['textAlign'], padding: '6px 10px', fontWeight: 'normal' }}>{children}</th>
}
function Td({ children, align = 'left' }: { children: React.ReactNode; align?: 'left' | 'right' | 'center' }) {
  return <td style={{ textAlign: align as React.CSSProperties['textAlign'], padding: '8px 10px' }}>{children}</td>
}

function StateBadge({ state, isActive }: { state: string | null; isActive: boolean }) {
  let bg = '#1e2535', color = '#aaa', label = state ?? (isActive ? 'active' : 'inactive')
  if (!isActive)                  { bg = '#3a1a1a'; color = '#f44336'; label = 'inactive' }
  else if (state === 'active')    { bg = '#1a3a1a'; color = '#4caf50' }
  else if (state === 'past_due')  { bg = '#3a2a08'; color = '#fbbf24' }
  else if (state === 'suspended') { bg = '#3a1a1a'; color = '#f44336' }
  else if (state === 'cancelled') { bg = '#3a1a1a'; color = '#f44336' }
  return <span style={{ background: bg, color, padding: '2px 6px', borderRadius: 8, fontSize: 9, fontWeight: 'bold' }}>{label}</span>
}

function DetailRow({ label, value, mono, notSetCopy }: { label: string; value: string | null | undefined; mono?: boolean; notSetCopy?: string }) {
  const set = value !== null && value !== undefined && value.length > 0
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', padding: '6px 0', borderBottom: '1px solid #1e2535' }}>
      <span style={{ color: '#666', fontSize: 11 }}>{label}</span>
      <span style={{ color: set ? 'white' : '#555', fontSize: 12, textAlign: 'right', maxWidth: 220, wordBreak: 'break-word', fontFamily: mono ? 'monospace' : 'Arial' }}>
        {set ? value : (notSetCopy ?? '—')}
      </span>
    </div>
  )
}

// 2026-07-20 — footprint role-count tile. One cell per role in the
// Footprint section grid. Zero renders as "0", not blank — per Mateo:
// a subscriber with zero of a role should read "Drivers: 0".
function FootprintCell({ label, value }: { label: string; value: number }) {
  return (
    <div style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: 6, padding: '6px 10px' }}>
      <p style={{ color: '#666', fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.05em', margin: '0 0 2px' }}>{label}</p>
      <p style={{ color: 'white', fontSize: 15, fontWeight: 'bold', margin: 0 }}>{value}</p>
    </div>
  )
}
