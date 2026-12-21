'use client'
import { useState, useEffect, useRef } from 'react'
import { residentDisplayName, residentOptionLabel } from '../lib/display-name'
import { supabase } from '../supabase'
import { pageAll } from '../lib/paged-read'
import ParkingTagField from '../components/ParkingTagField'
import PlateStateSelect from '../components/PlateStateSelect'
import { logAudit } from '../lib/audit'
// B213 — Turnstile widget on the change-password re-auth call.
// signInWithPassword is captcha-gated when the Supabase toggle is ON;
// updateUser is NOT gated (authenticated call), so only the re-auth
// step needs the widget. The re-auth itself is deliberate security
// (current-password-required-to-change) — kept, not eliminated.
import { TurnstileWidget, type TurnstileHandle } from '../components/TurnstileWidget'
import SupportContact from '../components/SupportContact'
import { normalizePlate } from '../lib/plate'
import { isPlateProhibitedError, plateProhibitedCopy } from '../lib/plate-prohibition-copy'
import { TOWED_CAR_LOOKUP_URL } from '../lib/towed-car-lookup'
import { displayTowReason } from '../lib/tow-reasons'
import { getPlateLimitStatus, parseLimitTriggerError, PlateLimitStatus } from '../lib/visitor-pass-limit'
import { eligibleAgainAt } from '../lib/visitor-pass-cap'
import { guestAuthDisplayStatus } from '../lib/guest-auth'
import { formatTimestamp, formatDate, formatDateTimeShort, hasDistinctObservedTime } from '../lib/format-time'
import { VIOLATION_PHOTO_SELECT, VIOLATION_VIDEO_SELECT, type PhotoRow, isPhotoVisible, addedLaterLabel } from '../lib/violation-photos'
import HouseRulesRenderer from '../components/HouseRulesRenderer'
// B66.5 commit 4.3: account-state gate (past_due banner + suspended/cancelled redirects).
import { evaluatePortalGate } from '../lib/portal-account-gate'
import PastDueBanner, { type PastDueBannerProps } from '../components/PastDueBanner'

// B210 (2026-06-24): RESIDENT_DISPUTES_ENABLED const + all resident
// dispute affordances removed. The resident→PM dispute flow is retired;
// the only remaining dispute concept is the CA manual status='disputed'
// flag on violations (B219). dispute_requests table intentionally left
// intact (historical data preservation; future cleanup).

// 2026-07-25 attach-hardening — ResidencySwitcher.
// A resident can have multiple residents rows (post-attach: concurrent
// residencies at different properties, or deactivate + re-register at
// the same property). This switcher toggles which residency is in view.
// Filters deactivated + declined from the option list — those are dead
// states, not places a resident should navigate INTO. If the eligible
// list is <= 1 the switcher renders nothing.
function ResidencySwitcher({
  residencies,
  currentId,
  onSwitch,
}: {
  residencies: any[]
  currentId: number
  onSwitch: (r: any) => void
}) {
  const eligible = residencies.filter(r =>
    (r.status === 'active' && r.is_active === true) ||
    r.status === 'pending'
  )
  if (eligible.length <= 1) return null
  return (
    <div style={{ background:'#1a2135', border:'1px solid #3a4055', borderRadius:'8px', padding:'12px 16px', marginBottom:'12px', maxWidth:'420px', width:'100%' }}>
      <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', display:'block', marginBottom:'6px' }}>
        Viewing property
      </label>
      <select
        value={currentId}
        onChange={e => {
          const picked = eligible.find(r => r.id === parseInt(e.target.value, 10))
          if (picked) onSwitch(picked)
        }}
        style={{ width:'100%', padding:'8px 12px', fontSize:'13px', background:'#0f1117', border:'1px solid #3a4055', borderRadius:'6px', color:'white', outline:'none', fontFamily:'Arial' }}
      >
        {eligible.map(r => {
          const tag = r.status === 'active' && r.is_active === true
            ? ''
            : ' (pending approval)'
          return (
            <option key={r.id} value={r.id}>
              {r.property} — Unit {r.unit}{tag}
            </option>
          )
        })}
      </select>
    </div>
  )
}

export default function ResidentPortal() {
  const [resident, setResident] = useState<any>(null)
  // 2026-07-25 attach-hardening: all residents rows for this email
  // (post-attach a resident may have multiple; switcher toggles which
  // is in `resident`).
  const [residencies, setResidencies] = useState<any[]>([])
  const [vehicles, setVehicles] = useState<any[]>([])
  // 2026-07-02 (per-screen polish #7) — real space assignment from
  // the spaces table (assigned_to_resident_email match), replacing
  // the legacy residents.space free-text field on My Info render.
  // Null when the resident has no active space assigned — the render
  // falls back to "—" honestly.
  // Slice 3.5 — multi-space per resident. Read from spaces + space_residents
  // (v1.1 SoT), fall back to spaces.assigned_to_resident_email for legacy
  // single-resident rows. NEVER read residents.space free-text field —
  // that's the drift class we're closing. Column is `label` (canonical
  // v1+ name), not `space_number` (backfilled legacy).
  const [assignedSpaces, setAssignedSpaces] = useState<Array<{ id: number; label: string; type: string | null }>>([])
  const [passes, setPasses] = useState<any[]>([])
  /** The visitor-pass list could not be confirmed complete. */
  const [passesIncomplete, setPassesIncomplete] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // B66.5 commit 4.3: past_due banner state.
  const [pastDueBanner, setPastDueBanner] = useState<PastDueBannerProps | null>(null)
  const [activeTab, setActiveTab] = useState('info')
  const [editing, setEditing] = useState(false)
  const [editForm, setEditForm] = useState<any>({})
  const [showVisitorForm, setShowVisitorForm] = useState(false)
  const [visitorForm, setVisitorForm] = useState({ plate: '', name: '', vehicle_desc: '', duration: '4' })
  const [limitStatus, setLimitStatus] = useState<PlateLimitStatus | null>(null)
  // 2026-08-08 — Eligible-again date for the at-limit message.
  // Computed client-side via the shared helper in
  // app/lib/visitor-pass-cap.ts. DELIBERATE TRADE: this date is
  // rendered here but WITHHELD from /visitor and
  // /api/visitor/create-pass. Reason: eligible_at − 30 days = the
  // exact created_at of a specific past pass; publishing to anon
  // would create a visit-enumeration oracle at any property's QR
  // (same class as get_plate_pass_status's count-stripping at
  // :180-184 of migrations/20260729_visitor_pass_rolling_30_semantics.sql).
  // Authenticated resident on their own property is a known party;
  // the marginal disclosure is worth the usefulness.
  const [eligibleAgainStr, setEligibleAgainStr] = useState<string | null>(null)
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null)
  // 2026-10-06 resident self-removal — in-flight guard. Mirrors B217:
  // a second RPC call is harmless (the RPC is idempotent and returns
  // already_deactivated) but a double-tap would fire two confirms and
  // two refreshes, which reads as a glitch.
  const [removingVehicleId, setRemovingVehicleId] = useState<string | null>(null)
  // 2026-10-09 — visitor-pass submit guard. The button was disabled
  // only at the pass limit, so nothing stopped a second tap.
  const [passSubmitting, setPassSubmitting] = useState(false)
  const [editingVehicle, setEditingVehicle] = useState<any>({})
  // Slice 4 — resident's own pending plate changes, indexed by vehicle_id.
  // Fetched alongside vehicles; used to render the "Plate change under
  // review" pill on the vehicle card + suppress the "Request Plate Change"
  // affordance (one-in-flight rule).
  const [pendingPlateChangesByVehicle, setPendingPlateChangesByVehicle] = useState<Record<number, { id: number; old_plate: string; new_plate: string; submitted_at: string }>>({})
  // RT-3 (2026-07-09) — unread plate-change DECISIONS (approved or
  // declined) that the resident hasn't yet acknowledged. Rendered as
  // dismissible cards at the top of My Vehicles; dismissal calls the
  // mark_my_plate_change_decision_read RPC + local-patches the list.
  const [unreadPlateChangeDecisions, setUnreadPlateChangeDecisions] = useState<Array<{ id: number; vehicle_id: number; old_plate: string; new_plate: string; submitted_at: string; decided_at: string | null; status: 'approved' | 'declined'; decline_reason: string | null; resident_read: boolean | null }>>([])
  const [showRequestForm, setShowRequestForm] = useState(false)
  const [newVehicle, setNewVehicle] = useState({ plate:'', state:'TX', make:'', model:'', year:'', color:'', space:'' })
  const [requestMsg, setRequestMsg] = useState('')
  // Space Requests v1 — resident's most-recent request (any status) +
  // submit modal state. Surfaces mirror the vehicle-decline card pattern.
  const [spaceRequest, setSpaceRequest] = useState<any>(null)
  const [showSpaceRequestModal, setShowSpaceRequestModal] = useState(false)
  const [spaceRequestNote, setSpaceRequestNote] = useState<string>('')
  const [spaceRequestSubmitting, setSpaceRequestSubmitting] = useState(false)
  const [spaceRequestError, setSpaceRequestError] = useState<string>('')
  const [passError, setPassError] = useState('')
  const [supportPhone, setSupportPhone] = useState('')
  const [supportEmail, setSupportEmail] = useState('')
  const [supportWebsite, setSupportWebsite] = useState('')
  const [propertyManager, setPropertyManager] = useState<{ name: string | null; email: string | null }>({ name: null, email: null })
  const [parkingTagsEnabled, setParkingTagsEnabled] = useState(false)
  // 2026-08-20 house-rules arc Commit 3 — resident-portal render.
  // Populated from the SAME fetch as propertyManager below (rides
  // the existing property row per Mateo Aug 20 constraint: a separate
  // fetch that fails would render nothing and "no rules posted" would
  // become indistinguishable from "couldn't load"). Version NOT held
  // here — residents don't see it (Mateo Aug 20: internal concept).
  const [houseRules, setHouseRules] = useState<{
    text: string | null
    effective_date: string | null
    updated_at: string | null
  }>({ text: null, effective_date: null, updated_at: null })
  // Aug 20 Commit 2b — expand state moved into HouseRulesRenderer so
  // the manager preview and resident view share the same collapse
  // behavior. State is per-component-mount; resets on residency
  // switch via component unmount/remount.
  const [companyName, setCompanyName] = useState<string>('')
  // B217 — double-click guard for the public resident-request-vehicle
  // path. A second RPC call lands a duplicate pending vehicle in the
  // manager queue.
  const [requestVehicleSubmitting, setRequestVehicleSubmitting] = useState(false)
  // B213 — captcha state for the change-password re-auth step.
  const [changePwCaptchaToken, setChangePwCaptchaToken] = useState<string | null>(null)
  const changePwTurnstileRef = useRef<TurnstileHandle>(null)
  const [changePwForm, setChangePwForm] = useState({ current: '', newPw: '', confirmPw: '' })
  const [changePwMsg, setChangePwMsg] = useState('')
  const [changePwLoading, setChangePwLoading] = useState(false)
  const [myViolations, setMyViolations] = useState<any[]>([])
  // B210 (2026-06-24): myDisputes / disputingId / disputeForm /
  // disputeEvidence / submittingDispute / disputeMsg state removed

  // RT-4 — resident's own guest_authorizations rows (any status).
  // resident_read_own_guest_auths RLS policy admits by lower(email) match.
  const [myGuestAuths, setMyGuestAuths] = useState<any[]>([])
  const [showGuestForm, setShowGuestForm] = useState(false)
  const [newGuestForm, setNewGuestForm] = useState({
    plate: '', state: 'TX', make: '', model: '', color: '',
    guest_name: '', start_date: '', end_date: '',
  })
  const [guestSubmitting, setGuestSubmitting] = useState(false)
  const [guestError, setGuestError] = useState('')
  const [guestMsg, setGuestMsg] = useState('')

  useEffect(() => { loadResident() }, [])
  useEffect(() => {
    if (activeTab === 'myviol' && resident) fetchMyViolations()
  }, [activeTab, resident])
  useEffect(() => {
    setSupportPhone(localStorage.getItem('company_support_phone') || '')
    setSupportEmail(localStorage.getItem('company_support_email') || '')
    setSupportWebsite(localStorage.getItem('company_support_website') || '')
  }, [])

  // B19: per-plate concurrent-active limit lookup on plate change (400ms
  // debounce). Drives the badge under the plate input + the submit button
  // disabled state.
  useEffect(() => {
    if (!visitorForm.plate || !resident?.property) {
      setLimitStatus(null)
      setEligibleAgainStr(null)
      return
    }
    let cancelled = false
    const timer = setTimeout(async () => {
      const result = await getPlateLimitStatus(resident.property, visitorForm.plate)
      if (cancelled) return
      setLimitStatus(result)
      // 2026-08-08 — On at_limit, fetch the plate's passes in window
      // and compute the eligible-again date via the shared helper.
      // Same formula the manager's at-cap view uses; over-cap
      // (limit lowered mid-window) handled identically. Predicate
      // mirrors the trigger: exact property match, 30-day window,
      // is_active NOT read (revoked passes count under rolling-30).
      // Resident's RLS on visitor_passes admits their own unit's
      // passes.
      if (result?.state !== 'at_limit') {
        setEligibleAgainStr(null)
        return
      }
      const normalized = normalizePlate(visitorForm.plate)
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
      // 🔴 THIS COMPUTES THE "ELIGIBLE AGAIN ON" DATE, and it is ordered
      // oldest-first, so truncation drops the NEWEST passes — exactly
      // the rows that move the date. The resident is already known to
      // be at_limit (the RPC decided that above and the trigger
      // enforces it), so a short read cannot let anyone issue a pass;
      // it would quote a date EARLIER than the truth, which is worse
      // than quoting none. Measured 2026-12-08: 492 passes in a
      // 30-day window at the busiest property, 49% of the cap.
      const passRead = await pageAll<{ created_at: string; plate: string }>((from, to) =>
        supabase.from('visitor_passes')
          .select('created_at, plate', { count: 'exact' })
          .eq('property', resident.property)
          .gte('created_at', cutoff)
          .order('created_at', { ascending: true })
          .range(from, to))
      if (cancelled) return
      if (passRead.error || passRead.incomplete) {
        console.error('[Resident eligible-again] visitor_passes not complete —', {
          rows: passRead.rows.length, expected: passRead.expected, error: passRead.error,
        })
        // No date rather than a date that may be too early. The form
        // still shows the at-limit state from the RPC.
        setEligibleAgainStr(null)
        return
      }
      const passesInWindow = passRead.rows
      // Client-side plate normalization filter — mirrors the trigger's
      // UPPER(regexp_replace(plate, '[^A-Z0-9]', '', 'gi')) predicate.
      const forThisPlate = ((passesInWindow ?? []) as Array<{ created_at: string; plate: string }>)
        .filter(p => normalizePlate(p.plate) === normalized)
      // limit is optional in the TS union because the RPC strips counts
      // for anon (20260729 §10). On the authenticated resident portal
      // it is always populated when state='at_limit'; defensive coerce
      // to skip the render if it isn't.
      if (typeof result.limit !== 'number') { setEligibleAgainStr(null); return }
      const at = eligibleAgainAt(forThisPlate, result.limit)
      setEligibleAgainStr(at ? formatDate(at) : null)
    }, 400)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [visitorForm.plate, resident?.property])

  async function loadResident() {
    setLoading(true)
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { window.location.href = '/login'; return }

    // 2026-07-25 attach-hardening: load ALL residencies for this email
    // as an array (not .single()) — a resident can have multiple rows
    // post-attach (deactivate + re-register at same property, or
    // concurrent residencies at different properties). Order by id DESC
    // so the newest row is first among ties.
    const { data, error } = await supabase
      .from('residents')
      .select('*')
      .ilike('email', user.email!)
      .order('id', { ascending: false })

    if (error || !data || data.length === 0) {
      setLoading(false)
      setError('Your resident account was not found. Please contact your property manager.')
      return
    }

    setResidencies(data)
    // 2026-07-25 attach-hardening — default selection cascade:
    //   1. Prefer any ACTIVE residency (status='active' AND is_active=true).
    //      Among actives, newest-by-id (this query's sort).
    //   2. Fall back to any PENDING. Case 4 headline (deactivate +
    //      re-register at same property): resident has a deactivated
    //      row + a new pending row; must land on PENDING so the pending
    //      banner reads correctly, not on the deactivated row that
    //      would look like "re-registration failed."
    //   3. Fall back to first-by-id-DESC of any status (deactivated-only
    //      edge case). Portal falls through to the deactivated banner.
    const active  = data.find((r: any) => r.status === 'active' && r.is_active === true)
    const pending = data.find((r: any) => r.status === 'pending')
    const picked  = active ?? pending ?? data[0]

    await hydrateResidency(picked)
    setLoading(false)
  }

  // 2026-07-25 attach-hardening: populate all downstream state for
  // a given residency. Extracted from the original loadResident so
  // switchResidency() can re-run the same population when the user
  // changes which residency is in view. Body preserved from the
  // pre-refactor loadResident post-load block.
  async function hydrateResidency(data: any) {
    // P1 WORKAROUND (2026-07-26): the account-state gate calls
    // get_my_effective_active, which reads residents.is_active only.
    // Self-serve /register writes new rows as
    // (is_active=false, status='pending') — indistinguishable from
    // deactivated (is_active=false, status='active') at the RPC —
    // so pending residents were routed to /deactivated instead of
    // the "Registration Pending" render below. Skip the gate for
    // status==='pending' as a client-side stand-in.
    //
    // Paired with the early-return guard below (`if data.status
    // === 'pending' return`) so pending residents run ONLY
    // setResident + setEditForm before the pending-render fires —
    // the fetch tail (vehicles/passes/spaces/guest-auths/PM) does
    // NOT run for them. Rationale is documented at the guard.
    //
    // Allowlist form (narrow to 'pending' only) so a future status
    // value fails safe to gate-runs, not gate-skipped.
    //
    // Durable fix (helper-determinism epic): make
    // get_my_effective_active status-aware so it routes pending
    // residents correctly at the RPC layer, then delete this
    // allowlist AND the paired guard below.
    const GATE_EXEMPT_STATUSES = new Set(['pending'])
    if (data.company && !GATE_EXEMPT_STATUSES.has(data.status)) {
      // B66.5 commit 4.3: account-state gate. Resident gets same gating
      // as other portals per Q6 lock (past_due banner + suspended/
      // cancelled redirect). data.company sourced from residents row.
      // B66.5.1: pass role for role-gated CTA rendering in PastDueBanner.
      const gateResult = await evaluatePortalGate(data.company, 'resident')
      if (gateResult.redirected) return
      if (gateResult.pastDueBanner) setPastDueBanner(gateResult.pastDueBanner)
      else setPastDueBanner(null)   // clear stale banner when switching residencies
    } else {
      setPastDueBanner(null)
    }

    setResident(data)
    setEditForm(data)

    // 2026-07-26 P1 workaround pair: pending residents render the
    // "Registration Pending" banner below, which needs only the
    // residency row (name/email/unit/property + residencies for the
    // switcher). Return before the fetch tail — those queries scope
    // by unit/property rather than email, and a pending resident is
    // an unverified claim on a unit typed into a public /register
    // form. Fetching the claimed unit's vehicles/passes/spaces/
    // guest-auths/PM into the pending resident's browser is wrong
    // even if RLS returns nothing (network-tab visibility), and
    // wasted work either way.
    if (data.status === 'pending') return

    fetchVehicles(data.unit, data.property, data.email)
    fetchPasses(data.unit)
    fetchSpaceRequest(data.email)
    fetchGuestAuths(data.email)
    // Slice 3.5 — multi-space fetch from the SoT (spaces + space_residents).
    // space_residents ties are AUTHORITATIVE (v1.1 multi-resident source);
    // spaces.assigned_to_resident_email is the pre-v1.1 fallback for
    // rows the v1.1 backfill hasn't covered. Union both sets of ids,
    // fetch full rows once. Same SoT the CRM builds from.
    //
    // BUG-1 fix (2026-07-04): dropped the redundant
    // `.ilike('property', data.property)` filter. RLS
    // (resident_read_own_spaces) already scopes reads to spaces at the
    // resident's own property, so the client filter was defense-in-
    // depth that turned into a data-drift trap — any trailing-whitespace
    // / punctuation delta between residents.property and spaces.property
    // silently dropped the space. Same class as the roommate-tie miss.
    if (data.email) {
      const emailLower = data.email.toLowerCase()
      const [tiesRes, legacyRes] = await Promise.all([
        supabase.from('space_residents').select('space_id').ilike('resident_email', emailLower),
        supabase.from('spaces').select('id').ilike('assigned_to_resident_email', emailLower),
      ])
      if (tiesRes.error) console.error('[BUG-1-resident-ties-fetch-failed]', { email: emailLower, error: tiesRes.error.message })
      if (legacyRes.error) console.error('[BUG-1-resident-legacy-fetch-failed]', { email: emailLower, error: legacyRes.error.message })
      const spaceIds = Array.from(new Set([
        ...(tiesRes.data ?? []).map(t => t.space_id as number),
        ...(legacyRes.data ?? []).map(r => r.id as number),
      ]))
      if (spaceIds.length > 0) {
        const { data: fullRows, error: rowsErr } = await supabase
          .from('spaces')
          .select('id, label, type')
          .in('id', spaceIds)
          .eq('is_active', true)
          .eq('status', 'assigned')
        if (rowsErr) console.error('[BUG-1-resident-spaces-fetch-failed]', { email: emailLower, error: rowsErr.message })
        setAssignedSpaces((fullRows ?? []).map(r => ({
          id: r.id as number,
          label: (r.label as string) ?? '',
          type: (r.type as string | null) ?? null,
        })))
      } else {
        setAssignedSpaces([])   // clear when switching to a residency with no spaces
      }
    }
    if (data.property) {
      // 🔴 SHARED FETCH — pm contact + house rules ride the SAME query
      // (Mateo Aug 20 constraint). A failure takes the page down
      // visibly rather than silently hiding either surface.
      const { data: prop } = await supabase
        .from('properties')
        .select('pm_name, pm_email, house_rules_text, house_rules_effective_date, house_rules_updated_at, parking_tags_enabled')
        .ilike('name', data.property)
        .single()
      if (prop) {
        setPropertyManager({ name: prop.pm_name || null, email: prop.pm_email || null })
        // Piece 1 — rides the same shared fetch rather than adding a
        // second properties query. Residents see their tag number
        // read-only; the field renders nothing at all when the property
        // does not use tags, because there is no fact to state.
        setParkingTagsEnabled(!!(prop as Record<string, unknown>).parking_tags_enabled)
        setHouseRules({
          text:           prop.house_rules_text ?? null,
          effective_date: prop.house_rules_effective_date ?? null,
          updated_at:     prop.house_rules_updated_at ?? null,
        })
      } else {
        setPropertyManager({ name: null, email: null })
        setHouseRules({ text: null, effective_date: null, updated_at: null })
      }
      // Collapse-state reset on residency switch is now handled by the
      // key={resident.email} wrapper on HouseRulesRenderer below —
      // remount fires on residency change, which resets the component's
      // internal expand state.
    }
    setCompanyName(data.company || localStorage.getItem('company_name') || '')
  }

  // 2026-07-25 attach-hardening: switch the portal's current view to a
  // different residency of the same user. Re-runs hydrateResidency
  // with the picked residency's unit/property/email; resets activeTab
  // to 'info' so the resident doesn't sit on a tab whose data just
  // changed under them.
  async function switchResidency(picked: any) {
    await hydrateResidency(picked)
    setActiveTab('info')
  }

  async function fetchVehicles(unit: string, property: string, email: string) {
    // B150 + B202: the original B150 filter `.eq('is_active', true)`
    // silently swept up declined vehicles too (declineVehicle in the
    // manager portal sets is_active=false alongside status='declined'),
    // so the resident never saw the manager-note card OR the Mark-as-Read
    // affordance for their own declined requests. B202 restores them
    // without re-opening B150's move-out leak.
    //
    // Server fetch: loose .or() with CONSTANT strings only — no email
    // interpolation. PostgREST .or() is a comma/paren/dot-tokenized
    // grammar; interpolating a value with dots (every email has them),
    // commas (rare but real), or parens (rare) can alter parse or break
    // the filter. ILIKE wildcards `_` and `%` also appear in real emails
    // (e.g. user_test@example.com) — interpolating would re-open the
    // A2-class wildcard surface inside the filter string. Avoid both.
    //
    // Client filter: lowercased exact equality on resident_email scopes
    // the declined-row branch to the CURRENT resident's ownership. A
    // prior tenant's declined vehicle at the same (property, unit) won't
    // match because its resident_email belongs to the prior tenant.
    // Preserves B150's intent end-to-end.
    const { data } = await supabase
      .from('vehicles')
      .select('*')
      .ilike('unit', unit)
      .ilike('property', property)
      .or('is_active.eq.true,status.eq.declined')
    const emailLower = email.toLowerCase()
    const vehs = (data || []).filter((v: any) =>
      v.is_active === true ||
      (v.status === 'declined' &&
       (v.resident_email ?? '').toLowerCase() === emailLower)
    )
    const spaceNumbers = vehs.map((v: any) => v.space).filter(Boolean)
    if (spaceNumbers.length > 0) {
      // Bounded by the resident's own space numbers, so small by
      // construction — paged for the same reason as the rest: the
      // discarded error meant a failed read rendered as "no location
      // notes" rather than as a read that did not happen.
      const spaceRead = await pageAll<{ space_number: string; location_notes: string | null }>((from, to) =>
        supabase.from('spaces').select('space_number, location_notes', { count: 'exact' })
          .ilike('property', property).in('space_number', spaceNumbers)
          .range(from, to))
      if (spaceRead.error || spaceRead.incomplete) {
        console.error('[Resident space notes] not complete —', {
          rows: spaceRead.rows.length, expected: spaceRead.expected, error: spaceRead.error,
        })
      }
      const spaceData = spaceRead.error || spaceRead.incomplete ? null : spaceRead.rows
      const notesMap: Record<string, string> = {}
      ;(spaceData || []).forEach((s: any) => { if (s.location_notes) notesMap[s.space_number] = s.location_notes })
      setVehicles(vehs.map((v: any) => ({ ...v, _space_notes: notesMap[v.space] || null })))
    } else {
      setVehicles(vehs)
    }
    // Slice 4 — resident's OWN pending plate changes. Scoped by
    // resident_read_own_plate_changes RLS (submitted_by ILIKE jwt.email).
    // Vehicle IDs from the just-set vehicles are used to filter; if the
    // resident has no vehicles the query is skipped.
    const vehIds = vehs.map((v: any) => v.id).filter(Boolean)
    if (vehIds.length > 0) {
      const { data: pcs } = await supabase
        .from('vehicle_plate_changes')
        .select('id, vehicle_id, old_plate, new_plate, submitted_at')
        .in('vehicle_id', vehIds)
        .eq('status', 'pending')
      const map: Record<number, { id: number; old_plate: string; new_plate: string; submitted_at: string }> = {}
      for (const pc of pcs ?? []) map[pc.vehicle_id] = { id: pc.id, old_plate: pc.old_plate, new_plate: pc.new_plate, submitted_at: pc.submitted_at }
      setPendingPlateChangesByVehicle(map)

      // RT-3 (2026-07-09) — unread plate-change DECISIONS. Same
      // resident_read_own_plate_changes RLS applies; scoped by
      // vehicle_id to the resident's own fleet. Fetched separately
      // from pending so the pending-map keying stays clean.
      // Ordered newest-first so simultaneous decisions render in
      // decision order. `?? false` on resident_read handles the
      // deploy-vs-apply gap window.
      const { data: decisionRows } = await supabase
        .from('vehicle_plate_changes')
        .select('id, vehicle_id, old_plate, new_plate, submitted_at, decided_at, status, decline_reason, resident_read')
        .in('vehicle_id', vehIds)
        .in('status', ['approved', 'declined'])
        .order('decided_at', { ascending: false })
      const unread = (decisionRows ?? []).filter((d: any) => !(d.resident_read ?? false))
      setUnreadPlateChangeDecisions(unread as any)
    } else {
      setPendingPlateChangesByVehicle({})
      setUnreadPlateChangeDecisions([])
    }
  }

  // RT-3 (2026-07-09) — mark a plate-change decision as read. Same
  // shape as markGuestAuthDeclinedRead — RPC + local-patch, no full
  // refetch. Removes the row from the acknowledgement banners at the
  // top of My Vehicles.
  async function markPlateChangeDecisionRead(id: number) {
    const { data, error } = await supabase.rpc('mark_my_plate_change_decision_read', { p_id: id })
    if (error) {
      alert('Could not mark as read: ' + error.message)
      return
    }
    const result = data as { ok?: boolean; error?: string; hint?: string } | null
    if (result?.error) {
      alert(result.hint || result.error)
      return
    }
    setUnreadPlateChangeDecisions(prev => prev.filter(d => d.id !== id))
  }

  async function requestPlateChange(vehicle: any) {
    // Slice 4 — resident-side plate change submission (RT-3).
    // Gate: vehicle status MUST be 'active' (approved). Not 'pending'
    // (still under initial review — edit freely instead). Not 'under_review'
    // (already one in flight; one-pending rule).
    if (vehicle.status !== 'active') {
      alert('Plate changes are available only on approved vehicles.')
      return
    }
    // Disclaimer per Jose 2026-07-03: at submit, resident must see the
    // "old plate stays valid" contract explicitly.
    const disclaimer = 'Your plate change is not active until approved by your property manager. Your current plate stays valid until then — do not remove it.\n\nContinue?'
    if (!window.confirm(disclaimer)) return
    const raw = window.prompt('New plate:', '')
    if (raw === null) return
    const normalized = normalizePlate(raw)
    if (!normalized) { alert('Please enter a valid plate.'); return }
    if (normalized === normalizePlate(vehicle.plate)) { alert('New plate is the same as the current plate.'); return }
    const { data, error } = await supabase.rpc('submit_plate_change', {
      p_vehicle_id: vehicle.id,
      p_new_plate: normalized,
    })
    if (error) {
      alert(`Submit failed: ${error.message}`)
      console.error('[submit_plate_change] RPC error:', error)
      return
    }
    const result = data as { ok?: boolean; error?: string; hint?: string } | null
    if (!result?.ok) {
      // Handle the one-pending case with a clean message per RT-3 spec.
      if (result?.error === 'already_pending') {
        alert('You already have a plate change under review. Wait for your manager\'s decision or contact them.')
        return
      }
      // Slice-4 close-out (Jose 2026-07-03) — enforcement-integrity guard.
      // The requested plate is already active on another vehicle at the
      // same property. Never two authorized vehicles under one plate.
      if (result?.error === 'plate_already_authorized') {
        alert('That plate is already authorized on another vehicle at this property. Contact your manager.')
        return
      }
      alert(`Submit failed: ${result?.error ?? 'unknown'}`)
      console.error('[submit_plate_change] RPC returned error:', result)
      return
    }
    // Refresh to render the new under_review state.
    fetchVehicles(resident.unit, resident.property, resident.email)
  }

  async function fetchPasses(unit: string) {
    const now = new Date().toISOString()
    // One unit's live passes — 2 at the busiest. Paged because the
    // discarded `error` plus `data || []` meant an RLS denial rendered
    // as "you have no visitor passes", which a resident would act on.
    const read = await pageAll<Record<string, any>>((from, to) =>
      supabase.from('visitor_passes')
        .select('*', { count: 'exact' })
        .ilike('visiting_unit', unit)
        .gte('expires_at', now)
        .order('created_at', { ascending: false })
        .range(from, to))
    if (read.error || read.incomplete) {
      console.error('[Resident fetchPasses] not complete —', {
        rows: read.rows.length, expected: read.expected, error: read.error,
      })
      setPassesIncomplete(true)
      return
    }
    setPassesIncomplete(false)
    setPasses(read.rows || [])
  }

  async function fetchMyViolations() {
    const plates = vehicles.map((v: any) => normalizePlate(v.plate)).filter(Boolean)
    if (plates.length === 0) { setMyViolations([]); return }
    // B175 — residents do NOT see voided violations. Nothing for them
    // to act on (no fee, no dispute, no portal interaction). Manager
    // / admin / driver lists keep voided rows visible+marked for
    // forensic clarity; resident view hides them entirely.
    const { data } = await supabase.from('violations')
      .select(`*, ${VIOLATION_PHOTO_SELECT}, ${VIOLATION_VIDEO_SELECT}`)
      .eq('is_confirmed', true)
      .is('voided_at', null)
      .in('plate', plates)
      .order('created_at', { ascending: false })
    // B13/B18 Commit A: flatten photo_rows → v.photos string[] filtered
    // by removed_at IS NULL, matching the legacy column's shape readers expect.
    // C1: same flatten for video_rows → v.video_url filtered active.
    const flattened = (data || []).map(v => {
      const activeVideos = ((v.video_rows as { id: number; video_url: string; removed_at: string | null }[] | null) || [])
        .filter(vid => !vid.removed_at)
      // ONE filtered pass: `photos` (the string[] shape every render
      // already expects) and `photo_meta` (the rows, for the
      // "Added later by" marker) must never disagree about which
      // photos are visible.
      const visiblePhotos = ((v.photo_rows as PhotoRow[] | null) || []).filter(isPhotoVisible)
      return {
        ...v,
        photos: visiblePhotos.map(p => p.photo_url),
        photo_meta: visiblePhotos,
        video_url: activeVideos[0]?.video_url ?? null,
      }
    })
    setMyViolations(flattened)
  }

  // B210 (2026-06-24): fetchMyDisputes + submitDispute removed (resident
  // dispute flow retired; only the CA-side status='disputed' flag remains
  // — disputes are handled legally off-system).

  async function changePassword() {
    setChangePwMsg('')
    if (changePwForm.newPw.length < 8) { setChangePwMsg('New password must be at least 8 characters.'); return }
    if (changePwForm.newPw !== changePwForm.confirmPw) { setChangePwMsg('Passwords do not match.'); return }
    // B213 — explicit captcha guard before re-auth (signInWithPassword
    // is captcha-gated when toggle ON). updateUser below is NOT gated
    // (authenticated call), so only the re-auth step needs the token.
    if (!changePwCaptchaToken) {
      setChangePwMsg('Please complete the CAPTCHA challenge below before saving.')
      return
    }
    setChangePwLoading(true)
    const { data: { user } } = await supabase.auth.getUser()
    // B213 — threading captchaToken into the re-auth call. Toggle OFF →
    // ignored; toggle ON → required.
    const { error: reAuthErr } = await supabase.auth.signInWithPassword({
      email: user?.email || '',
      password: changePwForm.current,
      options: { captchaToken: changePwCaptchaToken },
    })
    if (reAuthErr) {
      // B213 — single-use token; reset on any failure (wrong current pw
      // OR captcha rejection both surface as reAuthErr) so the user can
      // re-challenge without reloading.
      changePwTurnstileRef.current?.reset()
      setChangePwCaptchaToken(null)
      setChangePwMsg('Current password is incorrect.')
      setChangePwLoading(false)
      return
    }
    // updateUser stays bare — already-authenticated, NOT captcha-gated.
    const { error: updateErr } = await supabase.auth.updateUser({ password: changePwForm.newPw })
    setChangePwLoading(false)
    if (updateErr) { setChangePwMsg(updateErr.message); return }
    setChangePwMsg('Password changed successfully.')
    setChangePwForm({ current: '', newPw: '', confirmPw: '' })
    // B213 — clear the now-consumed captcha state on success. The widget
    // will re-render fresh if the user opens the change-password form
    // again.
    changePwTurnstileRef.current?.reset()
    setChangePwCaptchaToken(null)
  }

  async function saveResident() {
    // 2026-07-10 fix — swap direct .update() for DEFINER RPC
    // update_my_resident_profile (migration 20260710_..._rpc). Prior
    // shape checked only { error } and had no residents_self_update
    // policy → every save silently 0-rowed while the UI alerted
    // "Profile updated!" Same class as the logo bug.
    //
    // Email intentionally excluded: residents.email + user_roles.email
    // + auth.users.email are three separate identity stores. Flipping
    // only residents.email breaks the JWT-email scope on every RPC and
    // locks the resident out on next login. Email change is a
    // separate identity story; UI now shows email as a read-only
    // field with a "contact your PM" hint.
    const trimmedName  = (editForm.name  ?? '').toString().trim()
    const trimmedPhone = (editForm.phone ?? '').toString().trim()
    const { error } = await supabase.rpc('update_my_resident_profile', {
      p_name:  trimmedName  || null,
      p_phone: trimmedPhone || null,
    })
    if (error) {
      if (error.message.includes('account_deactivated')) {
        alert('Your access has been deactivated. Contact your property manager.')
      } else if (error.message.includes('resident_row_not_found')) {
        alert('We could not find your resident record. Contact your property manager.')
      } else {
        alert('Error saving: ' + error.message)
      }
      return
    }
    setResident({ ...resident, name: trimmedName, phone: trimmedPhone })
    setEditing(false)
    alert('Profile updated!')
  }

  async function saveVehicle() {
    // B90 v2 — DEFINER RPC replaces the direct .update() path. The
    // resident_update_vehicles RLS policy was DROPped; this RPC is the
    // only resident-write path on vehicles. Signature pins the 5
    // allowlist columns (state/make/model/year/color); any other
    // column is structurally unreachable from the resident lane.
    // Crafted REST PATCH attempts return permission denied (no UPDATE
    // policy for resident role).
    const yearAsInt = editingVehicle.year
      ? parseInt(String(editingVehicle.year), 10)
      : null
    const { error } = await supabase.rpc('update_my_vehicle_cosmetic', {
      p_id:    editingVehicle.id,
      p_state: editingVehicle.state,
      p_make:  editingVehicle.make,
      p_model: editingVehicle.model,
      p_year:  yearAsInt,
      p_color: editingVehicle.color,
    })
    if (error) { alert('Error: ' + error.message) }
    else {
      await logAudit({
        action: 'RESIDENT_EDIT_VEHICLE',
        table_name: 'vehicles',
        record_id: editingVehicle.id,
        new_values: {
          state: editingVehicle.state,
          color: editingVehicle.color,
          make: editingVehicle.make,
          model: editingVehicle.model,
          year: editingVehicle.year,
        },
      })
      setEditingVehicleId(null); fetchVehicles(resident.unit, resident.property, resident.email)
    }
  }

  // ── 2026-10-06 — resident removes their OWN vehicle ───────────────
  //
  // Soft-deactivate through deactivate_my_vehicle. The resident is the
  // actor: the RPC stamps deactivated_by with their address and
  // reason='resident_removed', which is what makes the event legible in
  // the PM's CRM restore panel.
  //
  // 🔴 NOT REVERSIBLE BY THE RESIDENT, and the dialog has to say so. A
  // PM restore is the approval; the resident's own route back is to
  // re-add the plate, which lands as pending like any new vehicle. If
  // the copy implied they could undo it, the first person to remove the
  // wrong car would expect a button that does not exist.
  //
  // No client-side logAudit here, unlike saveVehicle: the RPC writes its
  // own RESIDENT_DEACTIVATE_VEHICLE row inside the same transaction, so
  // the audit cannot be skipped by a client that navigates away — and a
  // second client-side row would double-count the event.
  // Typed to the three fields it reads rather than `any` like its
  // neighbours — the file carries 28 of those and this adds none.
  async function removeVehicle(v: { id: string; plate: string; property: string }) {
    if (removingVehicleId) return
    const confirmed = window.confirm(
      `Remove ${v.plate} from your authorized vehicles?\n\n` +
      `It will no longer be permitted to park at ${v.property}, and enforcement may ticket or tow it.\n\n` +
      `You can't undo this yourself. To bring it back you'd add the plate again and your property manager would review it like a new vehicle.`
    )
    if (!confirmed) return

    setRemovingVehicleId(v.id)
    try {
      const { error } = await supabase.rpc('deactivate_my_vehicle', { p_vehicle_id: v.id })
      if (error) {
        // Same matcher the other three resident RPCs rely on — the RPC
        // raises 'account_deactivated' with the identical string so a
        // deactivated resident is told that, not "not yours".
        if (error.message.includes('account_deactivated')) {
          alert('Your registration is deactivated — contact your property manager.')
        } else if (error.message.includes('not_active')) {
          // Unreachable from this screen — the Remove button renders only
          // for status === 'active'. Handled anyway so a stale list or a
          // crafted call gets the truth instead of a silent no-op that
          // used to arrive as {ok:true}.
          alert('Only an approved, active vehicle can be removed. A request still waiting for approval can\u2019t be withdrawn here yet \u2014 contact your property manager.')
        } else if (error.message.includes('not found or not yours')) {
          // The no-oracle error. In the UI this can only mean the list
          // is stale (someone else already removed it, or residency
          // changed), so say that rather than echoing the server string.
          alert('That vehicle is no longer on your list. Refreshing.')
        } else {
          alert('Could not remove this vehicle: ' + error.message)
        }
        return
      }
      await fetchVehicles(resident.unit, resident.property, resident.email)
    } finally {
      setRemovingVehicleId(null)
    }
  }

  async function requestVehicle() {
    if (!newVehicle.plate) { alert('Plate is required'); return }
    // B217 — double-click guard. A second RPC call lands a duplicate
    // pending vehicle in the manager queue (RPC has no app-layer dedup).
    setRequestVehicleSubmitting(true)
    try {
    const normalizedPlate = normalizePlate(newVehicle.plate)
    // Deactivation arc — DEFINER RPC replaces the direct .insert() path.
    // The resident_insert_vehicles RLS policy was DROPped; this RPC is
    // the only resident write path for vehicle requests. Body guards:
    //   • caller is effectively active (helper checks the full chain:
    //     user_roles.is_active + companies.account_state +
    //     residents.is_active + properties.is_active)
    //   • caller is a resident
    //   • property + unit derived from residents row (not caller-supplied)
    // Mirrors B90 v2's update_my_vehicle_cosmetic + B197 manager Add
    // Resident pattern. Crafted REST PATCH attempts now return
    // permission-denied (no INSERT policy for resident role).
    const yearAsInt = newVehicle.year ? parseInt(String(newVehicle.year), 10) : null
    const { error } = await supabase.rpc('request_my_vehicle', {
      p_plate: normalizedPlate,
      p_state: newVehicle.state,
      p_make:  newVehicle.make.trim() || null,
      p_model: newVehicle.model.trim() || null,
      p_year:  yearAsInt,
      p_color: newVehicle.color.trim() || null,
    })
    if (error) {
      // Surface deactivation-class errors with the helper's HINT —
      // gives the resident the right escalation path ("contact PM").
      // Other errors (validation, network) get the raw message.
      const msg = error.message || 'Error'
      // 🔴 2026-10-07 — the duplicate refusals, in plain language.
      //
      // request_my_vehicle used to insert a second pending row for a
      // plate the resident already had. Residents who saw no
      // confirmation re-submitted, and at Green Acres 18 of 29 pending
      // rows were duplicates that could never be approved — approving
      // one hung the manager's button. The RPC now refuses, and these
      // two messages are the whole point of refusing: each one tells
      // the resident that the thing they were about to re-do is already
      // done, and what the actual state is.
      if (isPlateProhibitedError(error)) {
        // 🔴 Neutral. Never "prohibited", never the reason.
        alert(plateProhibitedCopy('resident', normalizedPlate))
      } else if (msg.includes('vehicle_already_registered')) {
        alert('This vehicle is already registered and approved at your property. You don\u2019t need to add it again.')
      } else if (msg.includes('vehicle_already_pending')) {
        alert('This vehicle is already waiting for approval by the property office. Submitting it again won\u2019t speed it up \u2014 you\u2019ll see it here as soon as they review it.')
      } else if (msg.includes('account_deactivated')) {
        alert('Your account is deactivated. Contact your property manager to be reactivated before submitting a vehicle.')
      } else {
        alert('Error: ' + msg)
      }
    } else {
      await logAudit({ action: 'REQUEST_VEHICLE', table_name: 'vehicles', new_values: { plate: normalizedPlate, make: newVehicle.make, model: newVehicle.model, unit: resident.unit, property: resident.property } })
      setRequestMsg('Vehicle submitted for Property Manager approval. You will see the status update here.')
      setShowRequestForm(false)
      setNewVehicle({ plate:'', state:'TX', make:'', model:'', year:'', color:'', space:'' })
      fetchVehicles(resident.unit, resident.property, resident.email)
    }
    } finally {
      setRequestVehicleSubmitting(false)
    }
  }

  async function markDeclinedRead(id: string) {
    // B90 v2 — DEFINER RPC replaces the direct .update() path here too.
    // The resident_update_vehicles RLS policy was DROPped; this RPC is
    // the only path by which a resident can flip resident_read=TRUE on
    // a vehicle they own. Ownership guard mirrors update_my_vehicle_cosmetic.
    await supabase.rpc('mark_my_vehicle_declined_read', { p_id: id })
    fetchVehicles(resident.unit, resident.property, resident.email)
  }

  // Space Requests v1 — fetch resident's most-recent request (any
  // status). RLS scopes to lower(resident_email)=lower(JWT.email) so
  // we get only this resident's rows. ORDER BY requested_at DESC LIMIT 1
  // because the partial UNIQUE allows at most one pending; plus
  // historical approved/declined rows. We only need the latest to
  // drive the surface (pill / dismissible card / submit-button-hidden).
  async function fetchSpaceRequest(email: string) {
    const { data, error } = await supabase
      .from('space_requests')
      .select('*')
      .ilike('resident_email', email)
      .order('requested_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!error) setSpaceRequest(data || null)
  }

  async function submitSpaceRequest() {
    if (!resident?.property || spaceRequestSubmitting) return
    setSpaceRequestSubmitting(true)
    setSpaceRequestError('')
    const trimmed = spaceRequestNote.trim()
    const noteToSend = trimmed.length > 0 ? trimmed : null
    const { data, error } = await supabase.rpc('submit_space_request', {
      p_property: resident.property,
      p_note:     noteToSend,
    })
    setSpaceRequestSubmitting(false)
    if (error) {
      // Partial UNIQUE collision surfaces as a 23505 from postgres OR
      // as a friendly 'pending_request_exists' from the RPC's pre-check
      // (RPC catches it first; this branch is the belt-and-suspenders).
      const isPendingDup = /pending_request_exists|duplicate key|unique/i.test(error.message)
      setSpaceRequestError(isPendingDup
        ? 'You already have a pending space request. Wait for a decision before submitting another.'
        : `Submit failed: ${error.message}`)
      return
    }
    const result = data as { ok?: boolean; error?: string; hint?: string }
    if (!result?.ok) {
      const isPendingDup = result?.error === 'pending_request_exists'
      setSpaceRequestError(isPendingDup
        ? (result?.hint || 'You already have a pending space request.')
        : `Submit failed: ${result?.error || 'unknown error'}`)
      return
    }
    // Success: close modal, clear form, reload
    setShowSpaceRequestModal(false)
    setSpaceRequestNote('')
    fetchSpaceRequest(resident.email)
  }

  async function markSpaceRequestRead(id: number) {
    await supabase.rpc('mark_my_space_request_decision_read', { p_request_id: id })
    if (resident?.email) fetchSpaceRequest(resident.email)
  }

  // ── RT-4: Resident guest authorization requests ────────────────────
  async function fetchGuestAuths(email: string) {
    // resident_read_own_guest_auths RLS policy admits by lower(email).
    // Returns any status (pending/active/declined/revoked); UI groups
    // by status. Ordered by created_at desc so the latest submissions
    // read first.
    const { data } = await supabase
      .from('guest_authorizations')
      .select('*')
      .ilike('resident_email', email)
      .order('created_at', { ascending: false })
    setMyGuestAuths(data ?? [])
  }

  // RT-4 (2026-07-09) — mark a declined guest auth as read. Calls the
  // mark_my_guest_auth_declined_read RPC (resident-only, own-email-
  // scoped SECURITY DEFINER). Local-patch on success matches the
  // markDeclinedRead vehicle pattern — no full refetch needed.
  async function markGuestAuthDeclinedRead(id: number) {
    const { data, error } = await supabase.rpc('mark_my_guest_auth_declined_read', { p_id: id })
    if (error) {
      alert('Could not mark as read: ' + error.message)
      return
    }
    const result = data as { ok?: boolean; error?: string; hint?: string } | null
    if (result?.error) {
      alert(result.hint || result.error)
      return
    }
    setMyGuestAuths(prev => prev.map(g => g.id === id ? { ...g, resident_read: true } : g))
  }

  const GUEST_ERROR_COPY: Record<string, string> = {
    pending_cap_reached: 'You have 3 pending guest requests already. Please wait for your property manager to approve or decline one before submitting another.',
    plate_required: 'Plate is required.',
    plate_too_long: 'Plate is too long (max 12 characters).',
    guest_name_required: 'Guest name is required.',
    dates_required: 'Start and end dates are required.',
    resident_not_found: 'Your resident record was not found. Please contact your property manager.',
    role_not_authorized: 'Only residents can submit guest requests.',
    unauthenticated: 'Session expired. Please sign in again.',
  }

  async function submitGuestAuthRequest() {
    if (!resident) return
    setGuestError('')
    setGuestMsg('')
    setGuestSubmitting(true)
    try {
      const { data, error } = await supabase.rpc('submit_guest_authorization_request', {
        p_plate: newGuestForm.plate,
        p_state: newGuestForm.state || 'TX',
        p_vehicle_make: newGuestForm.make || null,
        p_vehicle_model: newGuestForm.model || null,
        p_vehicle_color: newGuestForm.color || null,
        p_guest_name: newGuestForm.guest_name,
        p_start_date: newGuestForm.start_date,
        p_end_date: newGuestForm.end_date,
      })
      if (error) {
        // 60-day CHECK + date-order CHECK bubble as postgres CHECK errors —
        // catch here with friendly copy.
        if (/60day|days.*60/i.test(error.message)) {
          setGuestError('The date range exceeds the 60-day maximum.')
        } else if (/dates_ordered/i.test(error.message)) {
          setGuestError('End date must be on or after start date.')
        } else {
          setGuestError(error.message)
        }
        return
      }
      const err = (data as any)?.error
      if (err) {
        setGuestError(GUEST_ERROR_COPY[err] ?? `Request failed: ${err}`)
        return
      }
      setGuestMsg('Guest request submitted. Your property manager will review it.')
      setNewGuestForm({ plate: '', state: 'TX', make: '', model: '', color: '', guest_name: '', start_date: '', end_date: '' })
      setShowGuestForm(false)
      await fetchGuestAuths(resident.email)
    } finally {
      setGuestSubmitting(false)
    }
  }

  async function issueVisitorPass() {
    if (!visitorForm.plate || !resident) return
    setPassError('')
    const plate = normalizePlate(visitorForm.plate)
    // B19: per-plate-concurrent-active enforcement runs in the DB trigger
    // (enforce_visitor_pass_limit). The previous yearly client-side check
    // was using the same column with different semantics; removed so both
    // surfaces and the trigger agree on one policy. Submit-time errors
    // are caught below via parseLimitTriggerError.

    // 🔴 2026-10-09 — issue_visitor_pass RPC replaces the direct
    // .insert().
    //
    // THREE things the insert got wrong, and all three produced the
    // Oct 8 incident where one resident issued the same 24h pass four
    // times in 9 seconds:
    //
    //   1. No duplicate check. Each tap inserted another live pass.
    //   2. created_at came from THE BROWSER CLOCK (new Date()), which
    //      is why those four rows are out of chronological order
    //      relative to their ids. The RPC uses now() and takes no
    //      timestamp parameter.
    //   3. It was a second write path. /visitor went through
    //      create_visitor_pass; this went straight to the table. A
    //      guard in either place could never have covered both, which
    //      is why there is now exactly one.
    //
    // The RPC re-implements the (property, unit) scoping that
    // resident_own_passes RLS applied to this insert — a SECURITY
    // DEFINER function bypasses the policy, so losing that check was
    // the one real risk in this move, and it is asserted by
    // verify:visitorpass.
    if (passSubmitting) return
    setPassSubmitting(true)
    let data: unknown = null
    let error: { message: string } | null = null
    try {
      const res = await supabase.rpc('issue_visitor_pass', {
        p_plate:          plate,
        p_visitor_name:   visitorForm.name,
        p_visiting_unit:  resident.unit,
        p_property:       resident.property,
        p_vehicle_desc:   visitorForm.vehicle_desc,
        p_duration_hours: parseInt(visitorForm.duration),
      })
      data = res.data
      error = res.error
    } finally {
      // finally, for the reason the manager guards now do: the failure
      // paths below all return, and a button left disabled on a refused
      // submit is the hang we spent this week removing.
      setPassSubmitting(false)
    }
    if (error) {
      if (isPlateProhibitedError(error)) {
        setPassError(plateProhibitedCopy('visitor', plate))
        return
      }
      const friendly = parseLimitTriggerError(error as never)
      if (friendly) {
        setPassError(friendly)
      } else if (error.message.includes('not_your_unit')) {
        setPassError('You can only issue a visitor pass for the unit you live in.')
      } else if (error.message.includes('unauthenticated') || error.message.includes('caller is not a resident')) {
        setPassError('Please sign in again before issuing a pass.')
      } else {
        alert('Error: ' + error.message)
      }
      return
    }
    const result = data as {
      ok?: boolean; action?: string; expires_at?: string; plate?: string
      has_active_pass?: boolean
    } | null
    await logAudit({ action: 'ISSUE_VISITOR_PASS', table_name: 'visitor_passes', new_values: { plate, visiting_unit: resident.unit, duration_hours: parseInt(visitorForm.duration), action: result?.action ?? 'issued' } })
    // 🔴 'existing' is a SUCCESS. The visitor has a valid pass; saying
    // "issued!" a second time is what taught people to tap again.
    const expiryText = result?.expires_at
      ? new Date(result.expires_at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })
      : null
    // 🔴 2026-10-17 — three outcomes now, and each says something
    // different. 'existing' is gone: a renewal creates a row, and only
    // a double tap returns the previous one. Every expiry printed here
    // is the row's own, as it already was on this surface — the
    // /visitor page was the one computing its own times.
    if (result?.action === 'limit_reached') {
      alert(
        `${plate} has reached the visitor pass limit for this property. Contact the property office.`
        + (expiryText
          ? `\n\nThe current pass is valid until ${expiryText}.`
          : `\n\nThere is no active pass for this plate right now.`)
        + `\n\nNo new pass was created.`,
      )
    } else if (result?.action === 'double_tap') {
      alert(`${plate} was just issued a pass${expiryText ? `, valid until ${expiryText}` : ''}. Nothing else to do — we didn't create a second one.`)
    } else {
      alert(`Renewed${expiryText ? ` — valid until ${expiryText}` : ''}.`)
    }
    setShowVisitorForm(false)
    setVisitorForm({ plate: '', name: '', vehicle_desc: '', duration: '4' })
    fetchPasses(resident.unit)
  }

  const tabStyle = (tab: string) => ({
    flex: 1, padding: '9px', border: 'none', borderRadius: '6px',
    cursor: 'pointer', fontWeight: 'bold' as const, fontSize: '12px',
    background: activeTab === tab ? '#C9A227' : '#1e2535',
    color: activeTab === tab ? '#0f1117' : '#888',
    fontFamily: 'Arial, sans-serif'
  })

  if (loading) return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'Arial, sans-serif' }}>
      <p style={{ color:'#888' }}>Loading...</p>
    </main>
  )

  if (error || !resident) return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      <div style={{ textAlign:'center' }}>
        <p style={{ color:'#f44336', fontSize:'14px', marginBottom:'16px' }}>{error || 'Account not found.'}</p>
        <a href="/login" style={{ color:'#C9A227', fontSize:'13px', textDecoration:'none' }}>← Back to Login</a>
      </div>
    </main>
  )

  if (resident.status === 'pending') return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      <ResidencySwitcher residencies={residencies} currentId={resident.id} onSwitch={switchResidency} />
      <div style={{ maxWidth:'420px', width:'100%' }}>
        <div style={{ background:'#1a1400', border:'1px solid #a16207', borderRadius:'16px', padding:'32px', textAlign:'center' }}>
          <div style={{ fontSize:'40px', marginBottom:'16px' }}>⏳</div>
          <p style={{ color:'#fbbf24', fontWeight:'bold', fontSize:'18px', margin:'0 0 12px' }}>Registration Pending</p>
          <p style={{ color:'#aaa', fontSize:'14px', lineHeight:'1.7', margin:'0 0 20px' }}>
            Your registration is pending approval from your property manager.
            You will be notified once your account is approved.
          </p>
          <div style={{ background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', textAlign:'left' }}>
            <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 8px' }}>Submitted Info</p>
            {[['Name', resident.name], ['Email', resident.email], ['Unit', resident.unit], ['Property', resident.property]].filter(([,v]) => v).map(([k,v]) => (
              <div key={k} style={{ display:'flex', justifyContent:'space-between', padding:'4px 0', borderBottom:'1px solid #1e2535' }}>
                <span style={{ color:'#555', fontSize:'12px' }}>{k}</span>
                <span style={{ color:'#aaa', fontSize:'12px' }}>{v}</span>
              </div>
            ))}
          </div>
        </div>
        <button onClick={async () => { await supabase.auth.signOut(); window.location.href = '/login' }}
          style={{ width:'100%', marginTop:'16px', padding:'12px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontSize:'13px', fontFamily:'Arial' }}>
          Sign Out
        </button>
      </div>
    </main>
  )

  if (resident.status === 'declined') return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      <ResidencySwitcher residencies={residencies} currentId={resident.id} onSwitch={switchResidency} />
      <div style={{ maxWidth:'420px', width:'100%' }}>
        <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'16px', padding:'32px', textAlign:'center' }}>
          <div style={{ fontSize:'40px', marginBottom:'16px' }}>✕</div>
          <p style={{ color:'#f44336', fontWeight:'bold', fontSize:'18px', margin:'0 0 12px' }}>Registration Not Approved</p>
          <p style={{ color:'#aaa', fontSize:'14px', lineHeight:'1.7', margin:'0 0 12px' }}>
            Your registration was not approved. Please contact your property manager for more information.
          </p>
          {resident.manager_note && (
            <div style={{ background:'#0f1117', border:'1px solid #3a4055', borderRadius:'8px', padding:'12px', marginBottom:'12px', textAlign:'left' }}>
              <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', margin:'0 0 6px' }}>Manager Note</p>
              <p style={{ color:'#f44336', fontSize:'13px', margin:'0' }}>{resident.manager_note}</p>
            </div>
          )}
          {resident.property && <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>Property: {resident.property}</p>}
        </div>
        <button onClick={async () => { await supabase.auth.signOut(); window.location.href = '/login' }}
          style={{ width:'100%', marginTop:'16px', padding:'12px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontSize:'13px', fontFamily:'Arial' }}>
          Sign Out
        </button>
      </div>
    </main>
  )

  // 2026-07-25 attach-hardening — deactivated-only fallback.
  // A resident whose picked residency is deactivated (is_active=false,
  // status NOT in pending/declined) falls through here. The switcher
  // above has zero eligible options in this shape (deactivated is
  // filtered), so no way to navigate elsewhere — the resident must
  // contact their PM or re-register via the property's link.
  if (resident.is_active === false
      && resident.status !== 'pending'
      && resident.status !== 'declined') return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      <ResidencySwitcher residencies={residencies} currentId={resident.id} onSwitch={switchResidency} />
      <div style={{ maxWidth:'420px', width:'100%' }}>
        <div style={{ background:'#1a1a1a', border:'1px solid #444', borderRadius:'16px', padding:'32px', textAlign:'center' }}>
          <div style={{ fontSize:'40px', marginBottom:'16px' }}>—</div>
          <p style={{ color:'#aaa', fontWeight:'bold', fontSize:'18px', margin:'0 0 12px' }}>Registration Deactivated</p>
          <p style={{ color:'#888', fontSize:'14px', lineHeight:'1.7', margin:'0 0 20px' }}>
            Your registration at {resident.property} has been deactivated.
            Contact your property manager to reactivate, or use your property&apos;s registration link to re-register.
          </p>
        </div>
        <button onClick={async () => { await supabase.auth.signOut(); window.location.href = '/login' }}
          style={{ width:'100%', marginTop:'16px', padding:'12px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontSize:'13px', fontFamily:'Arial' }}>
          Sign Out
        </button>
      </div>
    </main>
  )

  return (
    <main style={{ minHeight:'100vh', background:'#0f1117', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      {/* Desktop responsive Wave 2 (2026-06-26): swap inline
          maxWidth:500px+margin:auto for .reading-container (640px cap).
          Deliberate divergence from CA/manager which use .portal-container
          (1280px desktop): residents on desktop don't benefit from
          1280px of tiles — their UI is forms + cards + status surfaces
          that read better at a comfortable measure. The .reading-
          container caps at 640px even on a 4K monitor; the per-resident
          experience stays focused. */}
      <div className="reading-container">

        {/* 2026-07-25 attach-hardening — top-of-portal switcher renders
            when the resident has 2+ eligible residencies. Hidden for
            single-residency users (component returns null on ≤1 eligible). */}
        <ResidencySwitcher residencies={residencies} currentId={resident.id} onSwitch={switchResidency} />

        {/* B66.5 commit 4.3: past_due banner */}
        {pastDueBanner && <PastDueBanner {...pastDueBanner} />}

        <div style={{ marginBottom:'20px', textAlign:'center' }}>
          <h1 style={{ color:'#C9A227', fontSize:'22px', fontWeight:'bold', margin:'0' }}>{companyName || 'ShieldMyLot'}</h1>
          <p style={{ color:'#888', fontSize:'13px', margin:'4px 0 0' }}>Resident Portal</p>
        </div>

        {/* Space Request status surface — mirrors the vehicle-decline
            dismissible-card pattern. Three states:
              - pending: amber pill
              - approved + !resident_read: green dismissible card with assigned space
              - declined + !resident_read: red dismissible card with optional reason
            All other states (approved/declined + resident_read=true): no surface
            (the persistent state is the space-assignment itself or the
            absence of one; the card is a one-time decision acknowledgement). */}
        {spaceRequest && spaceRequest.status === 'pending' && (
          <div style={{ background:'#3a2e0a', border:'1px solid #a16207', borderRadius:'10px', padding:'10px 14px', marginBottom:'12px', display:'flex', alignItems:'center', gap:'10px' }}>
            <span style={{ color:'#fbbf24', fontSize:'14px' }}>⏳</span>
            <p style={{ color:'#fde68a', fontSize:'12px', margin:'0' }}>Space request pending review</p>
          </div>
        )}
        {spaceRequest && spaceRequest.status === 'approved' && !spaceRequest.resident_read && (
          <div style={{ background:'#0a2e0a', border:'1px solid #2e7d32', borderRadius:'10px', padding:'14px 16px', marginBottom:'12px' }}>
            <p style={{ color:'#a5d6a7', fontWeight:'bold', fontSize:'13px', margin:'0 0 6px' }}>✓ Space Request Approved</p>
            <p style={{ color:'#e8f5e9', fontSize:'12px', margin:'0 0 10px', lineHeight:'1.5' }}>
              Your assigned space: <span style={{ color:'#C9A227', fontWeight:'bold', fontFamily:'Courier New' }}>(updated — see Assigned Space below)</span>
            </p>
            <button onClick={() => markSpaceRequestRead(spaceRequest.id)}
              style={{ width:'100%', padding:'7px', background:'#0a1a0a', color:'#a5d6a7', border:'1px solid #2e7d32', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial' }}>
              Mark as Read
            </button>
          </div>
        )}
        {spaceRequest && spaceRequest.status === 'declined' && !spaceRequest.resident_read && (
          <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'10px', padding:'14px 16px', marginBottom:'12px' }}>
            <p style={{ color:'#f44336', fontWeight:'bold', fontSize:'13px', margin:'0 0 6px' }}>Space Request Declined</p>
            {spaceRequest.decline_reason && (
              <div style={{ background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}>
                <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 3px' }}>Manager Note</p>
                <p style={{ color:'#aaa', fontSize:'12px', margin:'0' }}>{spaceRequest.decline_reason}</p>
              </div>
            )}
            <button onClick={() => markSpaceRequestRead(spaceRequest.id)}
              style={{ width:'100%', padding:'7px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial' }}>
              Mark as Read
            </button>
          </div>
        )}

        {/* Welcome bar */}
        <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px 16px', marginBottom:'16px', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
          <div>
            <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0' }}>{residentDisplayName(resident.name)}</p>
            <p style={{ color:'#aaa', fontSize:'12px', margin:'4px 0 0' }}>{resident.unit} · {resident.property}</p>
          </div>
          <div style={{ textAlign:'right' }}>
            <p style={{ color:'#555', fontSize:'11px', margin:'0' }}>Assigned Space{assignedSpaces.length > 1 && 's'}</p>
            {/* Slice 3.5 — SoT: assignedSpaces[] fetched from spaces +
                space_residents. resident.space (legacy free-text) NOT
                read here — that was the drift bug (PM assigns → resident
                still sees "—"). Comma-joined labels for multi-space. */}
            <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'18px', margin:'2px 0 0', fontFamily:'Courier New' }}>{assignedSpaces.length > 0 ? assignedSpaces.map(s => s.label).join(', ') : '—'}</p>
            {/* Request a Space affordance — surfaces when no pending
                request exists. Hidden when pending pill is visible
                above (one action at a time; pending = wait for decision). */}
            {(!spaceRequest || spaceRequest.status !== 'pending') && (
              <button onClick={() => { setSpaceRequestNote(''); setSpaceRequestError(''); setShowSpaceRequestModal(true) }}
                style={{ marginTop:'8px', padding:'5px 10px', background:'transparent', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', fontFamily:'Arial' }}>
                + Request a Space
              </button>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'16px' }}>
          <button style={tabStyle('info')} onClick={() => setActiveTab('info')}>My Info</button>
          <button style={tabStyle('vehicles')} onClick={() => setActiveTab('vehicles')}>
            Vehicles{(() => {
              const hasUnreadDeclined = vehicles.some(v => v.status === 'declined' && !v.resident_read)
              const hasPending = vehicles.some(v => v.status === 'pending')
              // RT-3 (2026-07-09) — unread plate-change decisions
              // (approved + declined) also badge the My Vehicles tab so
              // the resident sees them on next visit even before
              // opening the tab.
              const hasUnreadPlateChangeDecisions = unreadPlateChangeDecisions.length > 0
              if (!hasUnreadDeclined && !hasPending && !hasUnreadPlateChangeDecisions) return null
              const count = hasUnreadDeclined
                ? vehicles.filter(v => v.status === 'declined' && !v.resident_read).length + unreadPlateChangeDecisions.length
                : hasPending
                  ? vehicles.filter(v => v.status === 'pending').length + unreadPlateChangeDecisions.length
                  : unreadPlateChangeDecisions.length
              return <span style={{ background: hasUnreadDeclined ? '#B71C1C' : '#a16207', color:'white', borderRadius:'10px', fontSize:'9px', padding:'1px 6px', marginLeft:'4px', fontWeight:'bold' }}>{count}</span>
            })()}
          </button>
          <button style={tabStyle('myviol')} onClick={() => setActiveTab('myviol')}>
            Violations{/* B210 (2026-06-24): pending-dispute count badge removed */}
          </button>
          <button style={tabStyle('visitors')} onClick={() => setActiveTab('visitors')}>Visitors</button>
          <button style={tabStyle('guests')} onClick={() => setActiveTab('guests')}>
            Guests{(() => {
              const pendingCount = myGuestAuths.filter(g => g.status === 'pending').length
              // RT-4 (2026-07-09) — badge now respects the mark-as-read
              // rail. Pre-fix, every declined counted forever → badge
              // stayed red. Post-fix: only declined + !resident_read.
              // The `?? false` handles the tiny window during deploy
              // when the column may not yet exist (fresh DB / new row);
              // undefined is treated as "unread" which matches prior
              // behavior — no regression during the deploy-vs-apply
              // gap.
              const unreadDeclined = myGuestAuths.filter(g => g.status === 'declined' && !(g.resident_read ?? false)).length
              const badgeCount = pendingCount || unreadDeclined
              if (badgeCount === 0) return null
              return <span style={{ background: unreadDeclined > 0 ? '#B71C1C' : '#a16207', color:'white', borderRadius:'10px', fontSize:'9px', padding:'1px 6px', marginLeft:'4px', fontWeight:'bold' }}>{badgeCount}</span>
            })()}
          </button>
        </div>

        {/* MY INFO TAB */}
        {activeTab === 'info' && (
          <>
          <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px' }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'14px' }}>
              <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0' }}>Personal Information</p>
              <button
                onClick={() => setEditing(!editing)}
                style={{ padding:'5px 12px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontFamily:'Arial' }}
              >
                {editing ? 'Cancel' : 'Edit'}
              </button>
            </div>

            {editing ? (
              <>
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Full Name</label>
                <input value={editForm.name || ''} onChange={e => setEditForm({...editForm, name: e.target.value})}
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }} />
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Phone</label>
                <input value={editForm.phone || ''} onChange={e => setEditForm({...editForm, phone: e.target.value})}
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }} />
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Email</label>
                <div style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'4px', padding:'10px', background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'6px', color:'#aaa', fontSize:'13px', boxSizing:'border-box' }}>
                  {resident.email}
                </div>
                <p style={{ color:'#888', fontSize:'11px', margin:'0 0 14px', lineHeight:1.5 }}>
                  Contact your property manager to change your account email.
                </p>
                <button onClick={saveResident}
                  style={{ width:'100%', padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer' }}>
                  Save Changes
                </button>
              </>
            ) : (
              <>
                {(() => {
                  // Slice 3.5 — Multi-space support. Reads from the SoT
                  // via assignedSpaces[] (spaces + space_residents), NOT
                  // the legacy residents.space free-text column. Falls
                  // back to "—" honestly when the resident has no active
                  // space assigned.
                  //
                  // Approved plates on the space = the resident's own
                  // vehicles at their unit that are currently active
                  // (status='active' + is_active=true). Shown only if
                  // at least one space is assigned.
                  const spaceLabel = assignedSpaces.length > 0
                    ? assignedSpaces.map(s => `${s.label}${s.type ? ` (${s.type})` : ''}`).join(', ')
                    : '—'
                  const approvedPlates = assignedSpaces.length > 0
                    ? vehicles
                        .filter((v: any) => v.status === 'active' && v.is_active === true)
                        .map((v: any) => v.plate)
                        .filter(Boolean)
                    : []
                  return [
                    { label: 'Full Name',      value: resident.name },
                    { label: 'Email',          value: resident.email },
                    { label: 'Phone',          value: resident.phone || '—' },
                    { label: 'Unit',           value: resident.unit },
                    { label: 'Property',       value: resident.property },
                    { label: assignedSpaces.length > 1 ? 'Assigned Spaces' : 'Assigned Space', value: spaceLabel },
                    ...(approvedPlates.length > 0 ? [{ label: 'Approved plates', value: approvedPlates.join(', ') }] : []),
                    { label: 'Lease End',      value: formatDate(resident.lease_end) },
                  ].map((item, i) => (
                    <div key={i} style={{ display:'flex', justifyContent:'space-between', padding:'8px 0', borderBottom:'1px solid #1e2535' }}>
                      <span style={{ color:'#555', fontSize:'12px' }}>{item.label}</span>
                      <span style={{ color:'#aaa', fontSize:'12px', fontWeight:'500' }}>{item.value}</span>
                    </div>
                  ))
                })()}
              </>
            )}
          </div>

          <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginTop:'12px' }}>
            <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 14px' }}>Change My Password</p>
            <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Current Password</label>
            <input type="password" value={changePwForm.current} onChange={e => setChangePwForm(f => ({...f, current: e.target.value}))}
              placeholder="••••••••"
              style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'10px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }} />
            <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>New Password (min 8 characters)</label>
            <input type="password" value={changePwForm.newPw} onChange={e => setChangePwForm(f => ({...f, newPw: e.target.value}))}
              placeholder="••••••••"
              style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'10px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }} />
            <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Confirm New Password</label>
            <input type="password" value={changePwForm.confirmPw} onChange={e => setChangePwForm(f => ({...f, confirmPw: e.target.value}))}
              placeholder="••••••••"
              style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }} />
            {changePwMsg && (
              <p style={{ color: changePwMsg.includes('success') ? '#4caf50' : '#f44336', fontSize:'12px', margin:'0 0 10px' }}>{changePwMsg}</p>
            )}
            {/* B213 — Turnstile widget for the re-auth captcha gate.
                Mounts inline above Update Password; user must complete
                the challenge before the button enables. Managed mode
                usually resolves invisibly. */}
            <div style={{ marginBottom: 10 }}>
              <TurnstileWidget ref={changePwTurnstileRef}
                               onVerify={setChangePwCaptchaToken}
                               onExpire={() => setChangePwCaptchaToken(null)}
                               onError={() => setChangePwCaptchaToken(null)} />
            </div>
            <button onClick={changePassword} disabled={changePwLoading || !changePwForm.current || !changePwForm.newPw || !changePwForm.confirmPw || !changePwCaptchaToken}
              style={{ width:'100%', padding:'11px', background:(!changePwForm.current || !changePwForm.newPw || !changePwForm.confirmPw || !changePwCaptchaToken) ? '#555' : '#C9A227', color:(!changePwForm.current || !changePwForm.newPw || !changePwForm.confirmPw || !changePwCaptchaToken) ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:(!changePwForm.current || !changePwForm.newPw || !changePwForm.confirmPw || !changePwCaptchaToken) ? 'not-allowed' : 'pointer' }}>
              {changePwLoading ? 'Saving...' : 'Update Password'}
            </button>
          </div>

          {/* 2026-08-20 house-rules arc Commit 3 — resident render.
              Rides the SAME properties fetch as propertyManager
              (hydrateResidency :378) per Mateo Aug 20 constraint —
              a separate fetch failing would render nothing and
              "no rules posted" would be indistinguishable from
              "couldn't load." Invisible when unpublished
              (HouseRulesRenderer returns null when text is empty).

              Aug 20 Commit 2b — extracted the render into a shared
              HouseRulesRenderer component so the manager-side
              live preview and this resident view can't drift.
              See app/components/HouseRulesRenderer.tsx. */}
          {houseRules.text && houseRules.text.trim().length > 0 && (
            // key on resident.email so residency-switch remounts the
            // renderer, resetting its collapse state (previously
            // parent-scoped + explicitly reset in hydrateResidency).
            // Text updates WITHIN a residency preserve the reader's
            // current collapse choice.
            <div key={resident.email} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginTop:'14px' }}>
              <HouseRulesRenderer
                text={houseRules.text}
                effectiveDate={houseRules.effective_date}
                updatedAt={houseRules.updated_at}
                showReferenceCaveat
                collapsible
                heading="House Rules"
              />
            </div>
          )}
          </>
        )}

        {/* VEHICLES TAB */}
        {activeTab === 'vehicles' && (
          <div>
            {(() => {
              const inp: React.CSSProperties = { display:'block', width:'100%', marginTop:'6px', marginBottom:'10px', padding:'9px 10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'12px', boxSizing:'border-box', outline:'none' }
              const lbl: React.CSSProperties = { color:'#aaa', fontSize:'10px', textTransform:'uppercase' as const, letterSpacing:'0.08em' }

              function statusBadge(v: any) {
                if (v.status === 'pending') return { bg:'#2a1e00', color:'#C9A227', border:'#C9A227', text:'Pending Approval' }
                if (v.status === 'declined') return { bg:'#3a1a1a', color:'#f44336', border:'#b71c1c', text:'Declined' }
                if (v.is_active === true) return { bg:'#1a3a1a', color:'#4caf50', border:'#2e7d32', text:'Active' }
                return { bg:'#1e2535', color:'#555', border:'#3a4055', text:'Inactive' }
              }

              return (
                <>
                  {/* B36 (2026-05-19): replaced the restrictive "at initial registration"
                      message with an enabling prompt. By the time the portal renders the
                      My Vehicles tab, registration is already complete (pending/declined
                      branches early-return upstream), so the old text was vestigial copy
                      from the /register flow that doesn't apply here. Residents post-
                      registration CAN add more vehicles via the "+ Request New Vehicle"
                      button below; the message now points them at it instead of misleading
                      them into thinking they can't add more. */}
                  {vehicles.filter(v => v.status === 'active' || v.status === 'pending').length >= 2 && (
                    <p style={{ color:'#888', fontSize:'12px', margin:'0 0 12px', lineHeight:'1.6' }}>
                      To add more vehicles, use the &quot;+ Request New Vehicle&quot; button below. Your property manager will review and approve.
                    </p>
                  )}
                  <button onClick={() => { setShowRequestForm(s => !s); setRequestMsg('') }}
                    style={{ width:'100%', padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer', marginBottom:'12px' }}>
                    + Request New Vehicle
                  </button>

                  {showRequestForm && (
                    <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                      <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Vehicle Request</p>
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                        <div style={{ gridColumn:'span 2' }}>
                          <label style={lbl}>Plate *</label>
                          <input value={newVehicle.plate} onChange={e => setNewVehicle({...newVehicle, plate: normalizePlate(e.target.value)})} placeholder="ABC1234" style={{ ...inp, fontFamily:'Courier New', fontSize:'16px', fontWeight:'bold', textAlign:'center' }} />
                        </div>
                        <div>
                          <label style={lbl}>State</label>
                          <PlateStateSelect value={newVehicle.state} onChange={v => setNewVehicle({...newVehicle, state: v})} style={inp} />
                        </div>
                        <div><label style={lbl}>Color</label><input value={newVehicle.color} onChange={e => setNewVehicle({...newVehicle, color: e.target.value})} placeholder="Black" style={inp} /></div>
                        <div><label style={lbl}>Make</label><input value={newVehicle.make} onChange={e => setNewVehicle({...newVehicle, make: e.target.value})} placeholder="Toyota" style={inp} /></div>
                        <div><label style={lbl}>Model</label><input value={newVehicle.model} onChange={e => setNewVehicle({...newVehicle, model: e.target.value})} placeholder="Camry" style={inp} /></div>
                        <div><label style={lbl}>Year</label><input value={newVehicle.year} onChange={e => setNewVehicle({...newVehicle, year: e.target.value})} placeholder="2022" style={inp} /></div>
                      </div>
                      <div style={{ display:'flex', gap:'8px' }}>
                        <button onClick={requestVehicle} disabled={requestVehicleSubmitting} style={{ flex:1, padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: requestVehicleSubmitting ? 'not-allowed' : 'pointer', opacity: requestVehicleSubmitting ? 0.6 : 1 }}>{requestVehicleSubmitting ? 'Submitting…' : 'Submit Request'}</button>
                        <button onClick={() => setShowRequestForm(false)} style={{ padding:'10px 14px', background:'#1e2535', color:'#aaa', fontSize:'13px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                      </div>
                    </div>
                  )}

                  {requestMsg && (
                    <div style={{ background:'#1a2a1a', border:'1px solid #2e7d32', borderRadius:'8px', padding:'10px 12px', marginBottom:'12px' }}>
                      <p style={{ color:'#4caf50', fontSize:'12px', margin:'0', lineHeight:'1.5' }}>{requestMsg}</p>
                    </div>
                  )}

                  {/* RT-3 (2026-07-09) — plate-change decision
                      acknowledgement cards. Approved + declined
                      outcomes surface here until the resident marks
                      them as read. Approved is a one-time green card
                      confirming the new plate is active; declined is
                      a red card with the optional decline reason. */}
                  {unreadPlateChangeDecisions.map(d => (
                    <div key={d.id}
                      style={{
                        background: d.status === 'approved' ? '#0a2e0a' : '#3a1a1a',
                        border: `1px solid ${d.status === 'approved' ? '#2e7d32' : '#b71c1c'}`,
                        borderRadius:'10px', padding:'14px 16px', marginBottom:'12px',
                      }}>
                      <p style={{
                        color: d.status === 'approved' ? '#a5d6a7' : '#f44336',
                        fontWeight:'bold', fontSize:'13px', margin:'0 0 8px',
                      }}>
                        {d.status === 'approved' ? '✓ Plate Change Approved' : 'Plate Change Declined'}
                      </p>
                      <div style={{ display:'flex', alignItems:'center', gap:'10px', flexWrap:'wrap', marginBottom:'8px' }}>
                        <span style={{ fontFamily:'Courier New', color:'#aaa', textDecoration:'line-through', fontSize:'13px' }}>{d.old_plate}</span>
                        <span style={{ color: d.status === 'approved' ? '#a5d6a7' : '#aaa' }}>→</span>
                        <span style={{ fontFamily:'Courier New', color: d.status === 'approved' ? '#C9A227' : '#aaa', fontWeight:'bold', fontSize:'13px' }}>{d.new_plate}</span>
                      </div>
                      {d.status === 'approved' && (
                        <p style={{ color:'#e8f5e9', fontSize:'12px', margin:'0 0 10px', lineHeight:'1.5' }}>
                          Your vehicle is now authorized under the new plate.
                        </p>
                      )}
                      {d.status === 'declined' && d.decline_reason && (
                        <div style={{ background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}>
                          <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 3px' }}>Manager Note</p>
                          <p style={{ color:'#aaa', fontSize:'12px', margin:'0' }}>{d.decline_reason}</p>
                        </div>
                      )}
                      {d.status === 'declined' && (
                        <p style={{ color:'#f8bbb7', fontSize:'12px', margin:'0 0 10px', lineHeight:'1.5' }}>
                          Your current plate ({d.old_plate}) is still authorized. Contact your property manager to discuss.
                        </p>
                      )}
                      <button onClick={() => markPlateChangeDecisionRead(d.id)}
                        style={{
                          width:'100%', padding:'7px',
                          background: d.status === 'approved' ? '#0a1a0a' : '#3a1a1a',
                          color: d.status === 'approved' ? '#a5d6a7' : '#f44336',
                          border: `1px solid ${d.status === 'approved' ? '#2e7d32' : '#b71c1c'}`,
                          borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial',
                        }}>
                        Mark as Read
                      </button>
                    </div>
                  ))}

                  {vehicles.length === 0 && !requestMsg && (
                    <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                      <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No vehicles registered yet.</p>
                    </div>
                  )}

                  {vehicles.map((v) => {
                    const badge = statusBadge(v)
                    const isEditing = editingVehicleId === v.id
                    return (
                      <div key={v.id} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', marginBottom:'10px', overflow:'hidden' }}>
                        <div style={{ padding:'16px' }}>
                          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'10px' }}>
                            <p style={{ color:'white', fontFamily:'Courier New', fontSize:'20px', fontWeight:'bold', margin:'0' }}>{v.plate}</p>
                            <span style={{ background:badge.bg, color:badge.color, border:`1px solid ${badge.border}`, padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>{badge.text}</span>
                          </div>
                          <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px', fontSize:'12px', marginBottom:'10px' }}>
                            <div><span style={{ color:'#555' }}>Vehicle</span><br/><span style={{ color:'#aaa' }}>{[v.color, v.make, v.model, v.year].filter(Boolean).join(' ') || '—'}</span></div>
                            <div><span style={{ color:'#555' }}>Space</span><br/><span style={{ color:'#aaa' }}>{v.space || '—'}</span>{v._space_notes && <span style={{ color:'#555', fontSize:'10px' }}> · {v._space_notes}</span>}</div>
                            <div><span style={{ color:'#555' }}>State</span><br/><span style={{ color:'#aaa' }}>{v.state || '—'}</span></div>
                            <div><span style={{ color:'#555' }}>Permit Expiry</span><br/><span style={{ color:'#aaa' }}>{formatDate(v.permit_expiry)}</span></div>
                          </div>
                          {/* READ-ONLY. canManage={false} is the whole
                              difference from the manager/CA mount — the
                              component renders a number and nothing else,
                              and a resident has SELECT on their own
                              vehicle's tag only (vpt_resident_select_own).
                              Writes are refused by RLS regardless, since
                              the table grants authenticated no write. */}
                          <ParkingTagField
                            vehicleId={v.id}
                            plate={v.plate}
                            propertyName={resident?.property || ''}
                            tagsEnabled={parkingTagsEnabled}
                            canManage={false}
                          />
                          {(v.status === 'pending' || v.status === 'declined') && v.manager_note && (
                            <div style={{ background: v.status === 'declined' ? '#3a1a1a' : '#1e2535', border:`1px solid ${v.status === 'declined' ? '#b71c1c' : '#3a4055'}`, borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}>
                              <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 3px' }}>Manager Note</p>
                              <p style={{ color: v.status === 'declined' ? '#f44336' : '#aaa', fontSize:'12px', margin:'0' }}>{v.manager_note}</p>
                            </div>
                          )}
                          {/* Finding 3 (2026-08-04) — explain how visitor
                              passes relate to pending/declined vehicle
                              state. Green Acres unit 186 issued daily
                              passes for their own pending vehicle for
                              three days; the driver's /visitor precheck
                              (parallel arc) warns the anonymous side,
                              this closes it on the authenticated side.
                              Pending copy names the "won't be recognised
                              until approved" fact; declined copy names
                              the "pass doesn't change that status" fact. */}
                          {/* Non-permissive framing (2026-08-04 Mateo review):
                              "lets you park" was a promise the system can't
                              make — property rules decide, platform describes.
                              Both clarifiers state what a pass IS/ISN'T and
                              close with the "property's rules still apply"
                              anchor. See
                              feedback_platform_states_facts_not_permissions.md. */}
                          {/* 🔴 2026-10-07 — say WHO they are waiting on.
                              The copy below explained what pending means for
                              enforcement but never named the next step, so a
                              resident with no confirmation concluded the
                              submission had failed and sent it again. That is
                              what produced 18 duplicate pending rows at Green
                              Acres and the manager-side hang. The refusal in
                              request_my_vehicle stops a second submission; this
                              removes the reason to attempt one. */}
                          {v.status === 'pending' && (
                            <p style={{ color:'#fbbf24', fontSize:'11.5px', margin:'0 0 6px', lineHeight:'1.5', fontWeight:'bold' }}>
                              Waiting on the property office. We&apos;ve got your request &mdash; there&apos;s nothing more for you to do, and adding it again won&apos;t speed it up.
                            </p>
                          )}
                          {v.status === 'pending' && (
                            <p style={{ color:'#888', fontSize:'11px', margin:'0 0 10px', lineHeight:'1.5', fontStyle:'italic' }}>
                              Issuing a visitor pass won&apos;t change your registration. Your vehicle won&apos;t be recognised as a resident vehicle until it&apos;s approved, and your property&apos;s parking rules still apply.
                            </p>
                          )}
                          {v.status === 'declined' && (
                            <p style={{ color:'#888', fontSize:'11px', margin:'0 0 10px', lineHeight:'1.5', fontStyle:'italic' }}>
                              A visitor pass doesn&apos;t change that status, and your property&apos;s parking rules still apply.
                            </p>
                          )}
                          {v.status === 'declined' && !v.resident_read && (
                            <button onClick={() => markDeclinedRead(v.id)}
                              style={{ width:'100%', padding:'7px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial', marginBottom:'8px' }}>
                              Mark as Read
                            </button>
                          )}
                          {/* B90 — Edit is intentionally hidden on declined vehicles.
                              Editing cosmetic fields (color/make/model/year/state) on a
                              declined vehicle doesn't address the decline reason; the
                              resident's recourse is to request a new vehicle through
                              the "+ Request New Vehicle" flow with the corrected info,
                              which routes through manager approval cleanly. The server-
                              side write guard at the BEFORE UPDATE trigger
                              (enforce_resident_vehicle_cosmetic_only_trigger) prevents
                              a crafted REST PATCH from flipping status:'declined' →
                              'pending', which is the workflow-bypass half of B90. */}
                          {v.status !== 'declined' && (
                            <button onClick={() => { setEditingVehicleId(isEditing ? null : v.id); setEditingVehicle({...v}) }}
                              style={{ width:'100%', padding:'7px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial' }}>
                              {isEditing ? 'Cancel Edit' : 'Edit'}
                            </button>
                          )}
                          {/* Slice 4 — Request Plate Change. Gated on
                              status === 'active' per Jose 2026-07-03 rule:
                              existing AND approved only. Pending vehicles
                              stay freely editable (nothing authorized yet);
                              under_review is locked (one-in-flight rule).
                              A pending change on this vehicle is announced
                              by the under-review pill below. */}
                          {/* 2026-10-06 — Remove. Gated identically to Request
                              Plate Change, and for the same reasons: only an
                              ACTIVE vehicle is in the authorized set worth
                              removing (pending is already is_active=false, so
                              the button would be a no-op), and a vehicle with a
                              plate change in flight stays locked under the
                              one-in-flight rule — removing it would orphan the
                              pending change row. Styled destructively and placed
                              last so it is never the first thing a thumb finds. */}
                          {v.status === 'active' && !pendingPlateChangesByVehicle[v.id] && (
                            <button onClick={() => requestPlateChange(v)}
                              style={{ width:'100%', padding:'7px', background:'transparent', color:'#f0a340', border:'1px solid #a16207', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial', marginTop:'6px' }}>
                              Request Plate Change
                            </button>
                          )}
                          {v.status === 'active' && !pendingPlateChangesByVehicle[v.id] && (
                            <button onClick={() => removeVehicle(v)}
                              disabled={removingVehicleId === v.id}
                              style={{ width:'100%', padding:'7px', background:'transparent', color: removingVehicleId === v.id ? '#6b7280' : '#f87171', border:`1px solid ${removingVehicleId === v.id ? '#374151' : '#7f1d1d'}`, borderRadius:'6px', cursor: removingVehicleId === v.id ? 'default' : 'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial', marginTop:'6px' }}>
                              {removingVehicleId === v.id ? 'Removing…' : 'Remove This Vehicle'}
                            </button>
                          )}
                          {pendingPlateChangesByVehicle[v.id] && (() => {
                            const pc = pendingPlateChangesByVehicle[v.id]
                            return (
                              <div style={{ background:'#3a2e0a', border:'1px solid #a16207', borderRadius:'8px', padding:'10px 12px', marginTop:'8px' }}>
                                <p style={{ color:'#fbbf24', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 6px' }}>Plate change under review</p>
                                <div style={{ display:'flex', alignItems:'center', gap:'10px', flexWrap:'wrap' }}>
                                  <span style={{ fontFamily:'Courier New', color:'#aaa', textDecoration:'line-through', fontSize:'13px' }}>{pc.old_plate}</span>
                                  <span style={{ color:'#fbbf24' }}>→</span>
                                  <span style={{ fontFamily:'Courier New', color:'#C9A227', fontWeight:'bold', fontSize:'13px' }}>{pc.new_plate}</span>
                                </div>
                                <p style={{ color:'#aaa', fontSize:'11px', margin:'6px 0 0', lineHeight:'1.5' }}>
                                  Waiting on manager approval. Your current plate stays valid until they decide — do not remove it.
                                </p>
                              </div>
                            )
                          })()}
                        </div>

                        <div style={{ paddingBottom:'4px' }}>
                          <a href={TOWED_CAR_LOOKUP_URL} target="_blank" rel="noopener noreferrer"
                            style={{ color:'#C9A227', fontSize:'11px', textDecoration:'underline', padding:'4px 0', display:'inline-block' }}>
                            🔍 Search FindMyTowedCar.org
                          </a>
                        </div>

                        {isEditing && (() => {
                          // Plate / unit / space are display-only per B9 spec.
                          // To change plate: add a new vehicle (goes through
                          // manager approval). To change unit/space: contact
                          // your property manager.
                          const lockedInp: React.CSSProperties = { ...inp, background:'#0a0d14', color:'#666', cursor:'not-allowed' }
                          const helperTxt: React.CSSProperties = { color:'#555', fontSize:'10px', margin:'2px 0 8px', lineHeight:'1.4' }
                          return (
                            <div style={{ background:'#0f1117', borderTop:'1px solid #2a2f3d', padding:'16px' }}>
                              <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px', margin:'0 0 12px' }}>Edit Vehicle</p>
                              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                                <div style={{ gridColumn:'span 2' }}>
                                  <label style={lbl}>Plate</label>
                                  <input value={editingVehicle.plate || ''} disabled readOnly style={{ ...lockedInp, fontFamily:'Courier New', fontSize:'16px', fontWeight:'bold', textAlign:'center' }} />
                                  <p style={helperTxt}>To change your plate, add a new vehicle (manager will review).</p>
                                </div>
                                <div>
                                  <label style={lbl}>State</label>
                                  {/* 🔴 The ADD form three hundred lines up already used
                                      PlateStateSelect; this one kept a 50-code array of its own,
                                      missing DC. A stored value absent from that array renders as
                                      an empty State box on a vehicle that has one. */}
                                  <PlateStateSelect
                                    value={editingVehicle.state}
                                    onChange={v => setEditingVehicle({ ...editingVehicle, state: v })}
                                    style={inp} />
                                </div>
                                <div><label style={lbl}>Color</label><input value={editingVehicle.color || ''} onChange={e => setEditingVehicle({...editingVehicle, color: e.target.value})} style={inp} /></div>
                                <div><label style={lbl}>Make</label><input value={editingVehicle.make || ''} onChange={e => setEditingVehicle({...editingVehicle, make: e.target.value})} style={inp} /></div>
                                <div><label style={lbl}>Model</label><input value={editingVehicle.model || ''} onChange={e => setEditingVehicle({...editingVehicle, model: e.target.value})} style={inp} /></div>
                                <div><label style={lbl}>Year</label><input value={editingVehicle.year || ''} onChange={e => setEditingVehicle({...editingVehicle, year: e.target.value})} style={inp} /></div>
                                {/* COPY-2 (2026-07-04): removed Unit + Space —
                                    both are read-only and already surface at
                                    the top of the portal (Unit in the header,
                                    Assigned Spaces in the header + My Info).
                                    An edit form shouldn't render fields the
                                    resident can't edit. */}
                              </div>
                              <button onClick={saveVehicle} style={{ width:'100%', padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer' }}>Save Changes</button>
                            </div>
                          )
                        })()}
                      </div>
                    )
                  })}
                </>
              )
            })()}
          </div>
        )}

        {/* MY VIOLATIONS TAB */}
        {activeTab === 'myviol' && (
          <div>
            {/* B210 (2026-06-24): disputeMsg banner removed (resident
                dispute flow retired). */}
            {myViolations.length === 0 ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No violations found for your registered vehicles</p>
              </div>
            ) : myViolations.map((v, i) => {
              return (
                <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'10px' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'10px' }}>
                    <div>
                      <p style={{ color:'#f44336', fontFamily:'Courier New', fontSize:'20px', fontWeight:'bold', margin:'0' }}>{v.plate}</p>
                      <p style={{ color:'#aaa', fontSize:'11px', margin:'3px 0 0' }}>{displayTowReason(v.violation_type)}</p>
                    </div>
                    <div style={{ textAlign:'right' }}>
                      {hasDistinctObservedTime(v.observed_at, v.created_at) && (
                        <p style={{ color:'#fbbf24', fontSize:'10px', margin:'0 0 2px' }}>Observed {formatDateTimeShort(v.observed_at)}{v.observed_at_corrected_at ? <span style={{ color:'#888' }}> · corrected</span> : null}</p>
                      )}
                      <p style={{ color:'#555', fontSize:'11px', margin:'0' }}>{formatDate(v.created_at)}</p>
                      {v.tow_ticket_generated && (
                        <span style={{ display:'inline-block', marginTop:'4px', background:'#1a1500', border:'1px solid #C9A227', color:'#C9A227', fontSize:'9px', fontWeight:'bold', padding:'2px 6px', borderRadius:'4px', letterSpacing:'0.05em' }}>🎫 TOW TICKET ISSUED</span>
                      )}
                    </div>
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px', fontSize:'12px', marginBottom:'10px' }}>
                    <div><span style={{ color:'#555' }}>Property</span><br/><span style={{ color:'#aaa' }}>{v.property || '—'}</span></div>
                    <div><span style={{ color:'#555' }}>Location</span><br/><span style={{ color:'#aaa' }}>{v.location || '—'}</span></div>
                  </div>
                  {(v.vehicle_color || v.vehicle_make || v.vehicle_model) && (
                    <p style={{ color:'#555', fontSize:'11px', margin:'0 0 10px' }}>🚗 {[v.vehicle_color, v.vehicle_make, v.vehicle_model].filter(Boolean).join(' ')}</p>
                  )}
                  <a href={TOWED_CAR_LOOKUP_URL} target="_blank" rel="noopener noreferrer"
                    style={{ color:'#C9A227', fontSize:'11px', textDecoration:'underline', padding:'4px 0', display:'block', marginBottom:'8px' }}>
                    🔍 Search FindMyTowedCar.org
                  </a>
                  {v.photos && v.photos.length > 0 && (
                    <div style={{ display:'flex', gap:'6px', marginBottom:'10px', flexWrap:'wrap', alignItems:'flex-start' }}>
                      {/* B41 (2026-05-19): cap removed. Don't-hide-information principle —
                          residents may need every angle of evidence to decide whether to dispute. */}
                      {/* The thumbnail STRIP is kept rather than swapped for
                          ViolationPhotoGrid: B41 removed the cap here so a
                          resident can see every angle, and a 3-column grid of
                          full-width tiles would push the rest of the card off a
                          phone. The "Added later" marker is rendered under the
                          thumbnail it belongs to, same text, same source. */}
                      {v.photos.map((url: string, pi: number) => {
                        const added = addedLaterLabel((v.photo_meta ?? [])[pi] ?? { id: pi, photo_url: url })
                        return (
                          <div key={pi} style={{ maxWidth:'72px' }}>
                            <a href={url} target="_blank" rel="noopener noreferrer">
                              <img src={url} alt="" style={{ width:'56px', height:'56px', objectFit:'cover', borderRadius:'5px', border:'1px solid #2a2f3d' }} />
                            </a>
                            {added && <p style={{ color:'#888', fontSize:'8px', lineHeight:1.2, margin:'2px 0 0' }}>{added}</p>}
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {v.video_url && (
                    <button onClick={() => window.open(v.video_url, '_blank')}
                      style={{ width:'100%', padding:'7px', background:'#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial', marginBottom:'10px' }}>
                      ▶ Play Video
                    </button>
                  )}
                  {/* B210 (2026-06-24): all 5 dispute UI blocks removed
                      from this card (dispBadge / initiate button / window-
                      closed message / inline form / post-resolve panel).
                      Resident→PM dispute flow is retired. */}
                </div>
              )
            })}
          </div>
        )}

        {/* VISITORS TAB */}
        {activeTab === 'visitors' && (
          <div>
            <button
              onClick={() => setShowVisitorForm(!showVisitorForm)}
              style={{ width:'100%', padding:'12px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'14px', border:'none', borderRadius:'8px', cursor:'pointer', marginBottom:'14px' }}
            >
              + Issue Visitor Pass
            </button>

            {showVisitorForm && (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'14px' }}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 14px' }}>New Visitor Pass</p>
                
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Visitor's Plate *</label>
                <input
                  value={visitorForm.plate}
                  onChange={e => setVisitorForm({...visitorForm, plate: normalizePlate(e.target.value)})}
                  placeholder="ABC1234"
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'6px', padding:'10px', fontFamily:'Courier New', fontSize:'16px', fontWeight:'bold', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', textAlign:'center', boxSizing:'border-box' }}
                />
                {limitStatus?.state === 'exempt' && (
                  <p style={{ color:'#4caf50', fontSize:'11px', margin:'0 0 12px' }}>✓ Exempt plate — no limit</p>
                )}
                {limitStatus?.state === 'within' && (
                  // 2026-08-08 — Rolling-30 semantics: drop "active" (the
                  // trigger's count reads every pass issued in the last
                  // 30 days, INCLUDING revoked ones). Same reason as the
                  // at_limit branch below.
                  <p style={{ color:'#888', fontSize:'11px', margin:'0 0 12px' }}>{limitStatus.used} of {limitStatus.limit} passes in the last 30 days.</p>
                )}
                {limitStatus?.state === 'at_limit' && (
                  // 2026-08-08 — Rolling-30 message rewrite:
                  //   1. Drop "active" — trigger reads every issued pass
                  //      in the window, revoked included (is_active NOT
                  //      part of the predicate at
                  //      migrations/20260729_visitor_pass_rolling_30_semantics.sql:98).
                  //   2. Drop "Wait for existing passes to expire" —
                  //      expiry is irrelevant under rolling-30; only the
                  //      30-day window aging out releases the cap. The
                  //      trigger comment explicitly warns against
                  //      re-adding is_active or expires_at to the
                  //      predicate.
                  //   3. Add "eligible again on <date>" — the manager's
                  //      at-cap view shows this exact value (via the
                  //      same shared helper); the resident and the
                  //      manager now read the same date for the same
                  //      cap.
                  //
                  // Deliberate trade recorded at the eligibleAgainStr
                  // state declaration: this date is authenticated-only
                  // here; anon /visitor and /api/visitor/create-pass
                  // keep generic copy without the date (visit-oracle
                  // avoidance).
                  <p style={{ color:'#f44336', fontSize:'11px', margin:'0 0 12px', lineHeight:'1.5' }}>
                    Limit reached: {limitStatus.used} of {limitStatus.limit} passes in the last 30 days.
                    {eligibleAgainStr && <> This plate is eligible again on <strong>{eligibleAgainStr}</strong>.</>}
                    {' '}Contact your property manager if you need access sooner.
                  </p>
                )}
                {!limitStatus && <div style={{ marginBottom:'12px' }} />}
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Visitor Name</label>
                <input
                  value={visitorForm.name}
                  onChange={e => setVisitorForm({...visitorForm, name: e.target.value})}
                  placeholder="John Smith"
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                />
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Vehicle Description</label>
                <input
                  value={visitorForm.vehicle_desc}
                  onChange={e => setVisitorForm({...visitorForm, vehicle_desc: e.target.value})}
                  placeholder="White Toyota RAV4"
                  style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                />
                <p style={{ color:'#555', fontSize:'11px', margin:'4px 0 12px' }}>Optional — helps property staff identify your car.</p>
                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Duration</label>
                <select
                  value={visitorForm.duration}
                  onChange={e => setVisitorForm({...visitorForm, duration: e.target.value})}
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'14px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px' }}
                >
                  <option value='2'>2 hours</option>
                  <option value='4'>4 hours</option>
                  <option value='8'>8 hours</option>
                  <option value='12'>12 hours</option>
                  <option value='24'>24 hours (maximum)</option>
                </select>
                {passError && (
                  <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 12px', marginBottom:'10px' }}>
                    <p style={{ color:'#f44336', fontSize:'12px', margin:'0', lineHeight:'1.5' }}>{passError}</p>
                  </div>
                )}
                <div style={{ display:'flex', gap:'8px' }}>
                  {/* 🔴 isAtLimit no longer disables this, for the same
                      reason as /visitor: the inline check is a separate
                      client-side count, and while it blocked the button
                      the resident never reached the server's refusal —
                      which is the only answer carrying the real expiry
                      of the pass the plate already holds. It also made
                      the limit_reached branch in issueVisitorPass dead
                      code. The warning above stays as advance notice. */}
                  <button onClick={issueVisitorPass} disabled={passSubmitting}
                    style={{ flex:1, padding:'11px', background: passSubmitting ? '#555' : '#C9A227', color: passSubmitting ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: passSubmitting ? 'wait' : 'pointer' }}>
                    {passSubmitting ? 'Issuing…' : 'Issue Pass'}
                  </button>
                  <button onClick={() => { setShowVisitorForm(false); setPassError('') }}
                    style={{ padding:'11px 14px', background:'#1e2535', color:'#aaa', fontSize:'13px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* "No active visitor passes" is a claim. When the read could
                not be confirmed complete it is not one this page can make. */}
            {passesIncomplete ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                <p style={{ color:'#d08770', fontSize:'13px', margin:'0' }}>Your visitor passes could not be loaded. Please refresh.</p>
              </div>
            ) : passes.length === 0 ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No active visitor passes</p>
              </div>
            ) : (
              passes.map((p, i) => (
                <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'8px' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'8px' }}>
                    <p style={{ color:'white', fontFamily:'Courier New', fontSize:'18px', fontWeight:'bold', margin:'0' }}>{p.plate}</p>
                    <span style={{ background:'#1a3a1a', color:'#4caf50', padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>Active</span>
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px', fontSize:'12px' }}>
                    <div><span style={{ color:'#555' }}>Visitor</span><br/><span style={{ color:'#aaa' }}>{p.visitor_name || '—'}</span></div>
                    <div><span style={{ color:'#555' }}>Duration</span><br/><span style={{ color:'#aaa' }}>{p.duration_hours} hours</span></div>
                    <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555' }}>Expires</span><br/><span style={{ color:'#f59e0b' }}>{formatTimestamp(p.expires_at)}</span></div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* RT-4 — GUESTS TAB — resident-submitted guest authorization
            requests (manager-vetted multi-week, distinct from anonymous
            24h visitor passes). Submits go through
            submit_guest_authorization_request RPC; pending → PM approves
            in CRM → active (shielded plate). See B214 for the enforcement
            cascade and 60-day window rules. */}
        {activeTab === 'guests' && (
          <div>
            {!showGuestForm && (
              <button
                onClick={() => { setShowGuestForm(true); setGuestError(''); setGuestMsg('') }}
                style={{ width:'100%', padding:'12px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'14px', border:'none', borderRadius:'8px', cursor:'pointer', marginBottom:'14px' }}
              >
                + Request Guest Authorization
              </button>
            )}

            {guestMsg && (
              <div style={{ background:'#0a2e0a', border:'1px solid #2e7d32', borderRadius:'8px', padding:'10px 14px', marginBottom:'12px' }}>
                <p style={{ color:'#a5d6a7', fontSize:'12.5px', margin:0 }}>{guestMsg}</p>
              </div>
            )}

            {showGuestForm && (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'14px' }}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 6px' }}>Guest Authorization Request</p>
                <p style={{ color:'#888', fontSize:'11.5px', margin:'0 0 14px', lineHeight:'1.5' }}>
                  For a multi-day guest (family, eldercare, extended stay). Different from a visitor pass. Your property manager reviews and approves. Max 60 days per request; up to 3 pending at a time.
                </p>

                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Plate *</label>
                <input
                  value={newGuestForm.plate}
                  onChange={e => setNewGuestForm({...newGuestForm, plate: normalizePlate(e.target.value)})}
                  placeholder="ABC1234"
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', padding:'10px', fontFamily:'Courier New', fontSize:'16px', fontWeight:'bold', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', textAlign:'center', boxSizing:'border-box' }}
                />

                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'12px' }}>
                  <div>
                    <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>State</label>
                    <input
                      value={newGuestForm.state}
                      onChange={e => setNewGuestForm({...newGuestForm, state: e.target.value.toUpperCase().slice(0, 2)})}
                      placeholder="TX"
                      style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                    />
                  </div>
                  <div>
                    <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Color</label>
                    <input
                      value={newGuestForm.color}
                      onChange={e => setNewGuestForm({...newGuestForm, color: e.target.value})}
                      placeholder="White"
                      style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                    />
                  </div>
                </div>

                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'12px' }}>
                  <div>
                    <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Make</label>
                    <input
                      value={newGuestForm.make}
                      onChange={e => setNewGuestForm({...newGuestForm, make: e.target.value})}
                      placeholder="Toyota"
                      style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                    />
                  </div>
                  <div>
                    <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Model</label>
                    <input
                      value={newGuestForm.model}
                      onChange={e => setNewGuestForm({...newGuestForm, model: e.target.value})}
                      placeholder="RAV4"
                      style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                    />
                  </div>
                </div>

                <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Guest Name *</label>
                <input
                  value={newGuestForm.guest_name}
                  onChange={e => setNewGuestForm({...newGuestForm, guest_name: e.target.value})}
                  placeholder="Jane Doe"
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                />

                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'12px' }}>
                  <div>
                    <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Start Date *</label>
                    <input type="date"
                      value={newGuestForm.start_date}
                      onChange={e => setNewGuestForm({...newGuestForm, start_date: e.target.value})}
                      style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                    />
                  </div>
                  <div>
                    <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>End Date *</label>
                    <input type="date"
                      value={newGuestForm.end_date}
                      onChange={e => setNewGuestForm({...newGuestForm, end_date: e.target.value})}
                      style={{ display:'block', width:'100%', marginTop:'6px', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box' }}
                    />
                  </div>
                </div>

                {guestError && (
                  <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 12px', marginBottom:'10px' }}>
                    <p style={{ color:'#f44336', fontSize:'12px', margin:'0', lineHeight:'1.5' }}>{guestError}</p>
                  </div>
                )}

                <div style={{ display:'flex', gap:'8px' }}>
                  <button
                    onClick={submitGuestAuthRequest}
                    disabled={guestSubmitting || !newGuestForm.plate || !newGuestForm.guest_name || !newGuestForm.start_date || !newGuestForm.end_date}
                    style={{ flex:1, padding:'11px', background: guestSubmitting ? '#555' : '#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: guestSubmitting ? 'not-allowed' : 'pointer' }}>
                    {guestSubmitting ? 'Submitting…' : 'Submit for Approval'}
                  </button>
                  <button
                    onClick={() => { setShowGuestForm(false); setGuestError('') }}
                    style={{ padding:'11px 14px', background:'#1e2535', color:'#aaa', fontSize:'13px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {myGuestAuths.length === 0 ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No guest requests yet</p>
              </div>
            ) : (
              myGuestAuths.map(g => {
                // COPY-1 (2026-07-04): window-aware label. Drops "Do-Not-Tow"
                // phrasing (enforcement promise, not resident-facing status),
                // adds "starts <Mon D>" for future-window guests + "Expired"
                // for past-window. Palette varies by key: upcoming = amber
                // (contextually "not yet"), active/upcoming/expired maps to
                // its own visual so a future-start guest doesn't misread as
                // "why is my approved car unauthorized right now".
                const display = guestAuthDisplayStatus(g)
                const pill = display.key === 'pending'  ? { bg:'#3a2e0a', border:'#a16207', color:'#fbbf24' }
                           : display.key === 'upcoming' ? { bg:'#2a1e00', border:'#a16207', color:'#fbbf24' }
                           : display.key === 'active'   ? { bg:'#0a1628', border:'#3b82f6', color:'#93c5fd' }
                           : display.key === 'expired'  ? { bg:'#20242e', border:'#3a4055', color:'#8b919e' }
                           : display.key === 'declined' ? { bg:'#3a1a1a', border:'#b71c1c', color:'#f44336' }
                           : /* revoked */                { bg:'#2a1e00', border:'#a16207', color:'#a16207' }
                return (
                  <div key={g.id} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'8px' }}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'10px', gap:'10px' }}>
                      <div>
                        <p style={{ color:'white', fontFamily:'Courier New', fontSize:'17px', fontWeight:'bold', margin:'0' }}>{g.plate}</p>
                        <p style={{ color:'#aaa', fontSize:'12.5px', margin:'4px 0 0' }}>{g.guest_name}</p>
                      </div>
                      <span style={{ background: pill.bg, color: pill.color, border: `1px solid ${pill.border}`, padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold', whiteSpace:'nowrap' }}>{display.label}</span>
                    </div>
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px', fontSize:'12px' }}>
                      <div><span style={{ color:'#555' }}>Start</span><br/><span style={{ color:'#aaa' }}>{g.start_date}</span></div>
                      <div><span style={{ color:'#555' }}>End</span><br/><span style={{ color:'#aaa' }}>{g.end_date}</span></div>
                    </div>
                    {g.status === 'declined' && g.declined_reason && (
                      <div style={{ background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px', marginTop:'10px' }}>
                        <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 3px' }}>Manager Note</p>
                        <p style={{ color:'#aaa', fontSize:'12px', margin:'0' }}>{g.declined_reason}</p>
                      </div>
                    )}
                    {/* RT-4 (2026-07-09) — Mark-as-Read on declined guest
                        auths. Matches the vehicle + space-request pattern.
                        Removes the row from the badge count so the Guests
                        tab pill no longer stays red once acknowledged. */}
                    {g.status === 'declined' && !(g.resident_read ?? false) && (
                      <button onClick={() => markGuestAuthDeclinedRead(g.id)}
                        style={{ width:'100%', padding:'7px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial', marginTop:'10px' }}>
                        Mark as Read
                      </button>
                    )}
                  </div>
                )
              })
            )}
          </div>
        )}

      {companyName && (
        <div style={{ marginTop: 24 }}>
          <SupportContact role="resident" company={companyName} managerName={propertyManager.name} managerEmail={propertyManager.email} />
        </div>
      )}
      {(supportPhone || supportEmail || supportWebsite) && (
        <p style={{ color:'#333', fontSize:'11px', textAlign:'center', marginTop:'12px' }}>
          {[supportPhone, supportEmail, supportWebsite].filter(Boolean).join(' · ')}
        </p>
      )}
      </div>

      {/* Space Request submit modal — invoked from the "+ Request a Space"
          button in the welcome bar. Optional note (500-char cap; counter
          shows remaining). Submit calls submit_space_request(p_property,
          p_note); errors surface inline (including the friendly "already
          pending" message when the partial UNIQUE catches a 2nd attempt). */}
      {showSpaceRequestModal && (
        <div onClick={() => setShowSpaceRequestModal(false)}
          style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.7)', display:'flex', alignItems:'center', justifyContent:'center', zIndex:100, padding:'16px' }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'12px', padding:'20px', maxWidth:'480px', width:'100%', boxSizing:'border-box' }}>
            <p style={{ color:'white', fontWeight:'bold', fontSize:'15px', margin:'0 0 6px' }}>Request a Parking Space</p>
            <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 14px', lineHeight:'1.5' }}>
              Your property manager will review and approve or decline. You will see the decision here.
            </p>
            <label style={{ color:'#aaa', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', display:'block', marginBottom:'4px' }}>
              Note <span style={{ color:'#555', textTransform:'none', letterSpacing:0 }}>(optional)</span>
            </label>
            <textarea
              value={spaceRequestNote}
              onChange={e => setSpaceRequestNote(e.target.value.slice(0, 500))}
              disabled={spaceRequestSubmitting}
              placeholder="e.g. covered spot preferred, or I have a motorcycle"
              rows={4}
              style={{ width:'100%', padding:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box', fontFamily:'inherit', resize:'vertical' }}
            />
            <p style={{ color:'#555', fontSize:'10px', textAlign:'right', margin:'4px 0 0' }}>{spaceRequestNote.length}/500</p>
            {spaceRequestError && (
              <p style={{ color:'#f44336', fontSize:'12px', margin:'10px 0 0', lineHeight:'1.5' }}>{spaceRequestError}</p>
            )}
            <div style={{ display:'flex', gap:'8px', marginTop:'16px' }}>
              <button onClick={() => setShowSpaceRequestModal(false)} disabled={spaceRequestSubmitting}
                style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'13px', fontFamily:'Arial' }}>
                Cancel
              </button>
              <button onClick={submitSpaceRequest} disabled={spaceRequestSubmitting}
                style={{ flex:2, padding:'10px', background:spaceRequestSubmitting?'#3a4055':'#C9A227', color:spaceRequestSubmitting?'#888':'#0a0e1a', border:'none', borderRadius:'6px', cursor:spaceRequestSubmitting?'not-allowed':'pointer', fontSize:'13px', fontWeight:'bold', fontFamily:'Arial' }}>
                {spaceRequestSubmitting ? 'Submitting…' : 'Submit Request'}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}