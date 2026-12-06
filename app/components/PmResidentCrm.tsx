'use client'
// PM Resident CRM — read-only shell (Slice 1)
// Actions land in later slices (2: approvals · 3: spaces · 4: plate re-approval ·
// 5: deactivate/release · 6: inline edit · 7: permit insight).
//
// Anti-N+1 contract: this component receives already-grouped CrmResident[]
// from the parent. Zero DB access here; grouping done in app/lib/pm-crm.ts.

import { useMemo, useRef, useState } from 'react'
import ParkingTagField from './ParkingTagField'
import type { CrmResident, CrmFilter, CrmResidentSpace, CrmSpace, ResidentDisplayStatus, NoAuthorizedBucket, DuplicateFlag } from '@/app/lib/pm-crm'
import {
  computeInsights, filterCrmRows, initials, residentDisplayStatus,
  vehicleDisplayStatus,
  noAuthorizedBucket, noAuthorizedBadgeText, NO_AUTHORIZED_DISPLAY_SORT_ORDER,
} from '@/app/lib/pm-crm'
import type { UnitOccupancyMap, UnitOccupancy } from '@/app/lib/unit-occupancy'
import { getUnitOccupancy, hasOtherActiveResidents, sumResidentPlates } from '@/app/lib/unit-occupancy'
import {
  CSV_HEADERS,
  flattenResidentsForExport,
  serializeCsv,
  downloadCsv,
  buildExportFilename,
} from '@/app/lib/residents-export'
import { formatDate, formatDateLong } from '@/app/lib/format-time'
import { reasonLabel } from '@/app/lib/deactivation-reasons'

// Convenience wrapper — the reason column on residents stores a
// resident-scoped code, so the lookup is always entity='resident' from
// this file. Kept local to avoid a per-call-site scope arg.
const reasonLabelForResident = (code: string | null | undefined) => reasonLabel('resident', code)

// Same for vehicles. See app/lib/deactivation-reasons.ts for the
// entity-scoped design lock — shared codes may render different
// labels on resident vs vehicle surfaces.
// 2026-10-06 — falls back to the SYSTEM vocabulary.
//
// System codes DO land on vehicle rows: the three cascade codes have
// always stamped cascade-produced rows, and 'resident_removed' now
// stamps resident self-removals. But reasonLabel('vehicle', ...) only
// searches the VEHICLE list, so every one of them has been rendering in
// this panel as the raw `code: cascade_resident_deactivated` fallback —
// a pre-existing wart that resident self-removal would have joined.
//
// The '[system] ' prefix is stripped for display. It exists to mark a
// code as non-selectable in manager-facing PICKERS; this panel is
// read-only history, where the prefix only looks like a leak.
const vehicleReasonLabelForDisplay = (code: string | null | undefined) =>
  reasonLabel('vehicle', code)
  ?? reasonLabel('system', code)?.replace(/^\[system\]\s*/, '')
  ?? null

type SubTab = 'overview' | 'vehicles' | 'spaces' | 'guests' | 'activity'

interface Props {
  crmResidents: CrmResident[]
  propertyName: string
  /** Piece 1 — properties.parking_tags_enabled for THIS property. */
  parkingTagsEnabled: boolean
  managerEmail: string
  // Slice 3.5 — available-spaces pool for the "Assign space" picker on
  // pending space requests. Sourced from crmSpacesAtProperty filtered
  // client-side to status='available' + is_active.
  availableSpaces: Array<Pick<CrmSpace, 'id' | 'label' | 'type'>>
  // 2026-10-07 — pending vehicle id -> the active row its plate
  // collides with. Keyed by String(id) to match VehicleCard's keys.
  // Absent/empty map simply renders no badges, so a failed derivation
  // degrades to today's behaviour rather than to a wrong badge.
  plateDuplicates?: Map<string, DuplicateFlag>
  // 2026-08-04 — unit occupancy batch payload (single source of truth
  // for the four surfaces below + audit stamp on approvals). Feeds:
  //   1. ListRow red flag when unit has ≥1 OTHER active resident
  //   2. OverviewPane amber-callout occupancy line
  //   3. VehicleCard neutral context line (always shown on pending)
  //   4. Bulk lane pre-loop aggregate
  // Fail-quiet: null = fetch failed OR not yet loaded → render NOTHING
  // (no badge, no line, no zero). See app/lib/unit-occupancy.ts.
  unitOccupancy: UnitOccupancyMap | null
  // Slice 2 — permission gate (mirrors legacy 4 approve-affordance sites)
  // + read-only mode for leasing_agent (Decline stays visible regardless
  // per legacy).
  canApproveVehicles: boolean
  isReadOnly: boolean
  // Slice 2 callbacks — parent owns state + meter accounting.
  //   Per-vehicle Approve → parent's approveVehicle wrapper (1 sync).
  //   Per-resident Approve → parent's approveResident wrapper (RPC direct
  //     loop + 1 sync).
  //   Bulk Approve-all → parent's approveAllPendingCrm (RPC direct loop
  //     + 1 sync, no per-resident sync).
  //   Decline paths → parent's declineVehicle / declineResident.
  onApproveVehicle: (vehicleId: string | number) => Promise<void>
  onDeclineVehicle: (vehicleId: string | number) => Promise<void>
  onApproveResident: (resident: CrmResident) => Promise<void>
  onDeclineResident: (resident: CrmResident) => Promise<void>
  onApproveAllPending: (pendingResidents: CrmResident[]) => Promise<void>
  // Slice 3 — space handlers. All server-role-gated (manager|CA); client
  // hides on isReadOnly. Release uses per-tie free_space so co-residents
  // survive.
  onReleaseSpace: (spaceId: number, residentEmail: string) => Promise<void>
  onAssignSpaceRequest: (requestId: number, spaceId: number) => Promise<void>
  onDeclineSpaceRequest: (requestId: number) => Promise<void>
  // Slice 4 — plate re-approval handlers. Approve gated on
  // canApproveVehicles (permit-granting rule); Decline role-only per
  // Jose's standing rule. Meter-none: neither callback fires
  // callSyncOnAdd — a plate change is a substitution, not a new permit.
  onApprovePlateChange: (changeId: number) => Promise<void>
  onDeclinePlateChange: (changeId: number) => Promise<void>
  // Slice 5 — deactivate / reactivate. Deactivate role-only (+
  // !isReadOnly) — removing protection isn't granting. Reactivate
  // gates on canApproveVehicles + !isReadOnly — routes through
  // approve_vehicle wrapper which fires callSyncOnAdd → noop_within_floor
  // same-cycle (net-zero on the meter by ratchet + reconcile design).
  // Task 3 Commit 3 (2026-08-06) — signature widened from
  // (vehicleId) → (v) so the parent can open DeactivateVehicleModal
  // with plate + ymm + resident context without a fetch round-trip.
  // Return type changed to void — the modal opens synchronously; the
  // async write happens after the manager selects a reason.
  onDeactivateVehicle: (v: any) => void
  onReactivateVehicle: (vehicleId: string | number) => Promise<void>
  // Slice 6 — inline edit + audit. Cosmetic fields only:
  //   vehicles:  color / make / model / year / state
  //   residents: phone / lease_end / manager_note (+ tags future)
  // Plate NEVER through this path — routes via submit_plate_change
  // (Slice 4). Server-side handler enforces an allowlist so a bad
  // patch shape can't smuggle a plate write. Gate: role + !isReadOnly
  // (no permit granted). Empty diff → no audit write.
  onEditVehicle: (vehicleId: string | number, patch: Record<string, any>) => Promise<void>
  onEditResident: (residentId: string | number, patch: Record<string, any>) => Promise<void>
  // RT-4 — resident-submitted guest requests. Approve gates on
  // role+!isReadOnly (NOT canApproveVehicles — a guest is not a billed
  // permit); Decline same. Optional dates lets PM trim a resident-proposed
  // window at approve time; server clamps by the existing 60-day CHECK.
  onApproveGuestAuthRequest: (id: number, dates?: { start_date?: string; end_date?: string }) => Promise<void>
  onDeclineGuestAuthRequest: (id: number, reason: string) => Promise<void>
  // RT-D — resident deactivate / reactivate. Deactivate = role +
  // !isReadOnly (NOT canApproveVehicles — deactivation grants no permit,
  // same rule as vehicle deactivate). Reactivate button only rendered on
  // an inactive resident. All cascade side-effects (vehicles via
  // trimDepartedResidentVehicles, spaces via DB trigger, co-resident
  // modal, F2 pending space-requests cancel, F3 pending guest-auth
  // requests cancel) live in the handler; this component only exposes
  // the affordance + gates.
  onDeactivateResident: (r: CrmResident) => Promise<void>
  onReactivateResident: (r: CrmResident) => Promise<void>
  // 🟢 2026-08-28 A1-cluster Item 3 Commit 4 — un-decline affordance.
  // DIFFERENT PATH from onReactivateResident. Reactivate is undo-
  // deactivation (previously approved → restore is_active=true +
  // owner-scoped plate restore). Undecline is undo-decline (never
  // approved; declined → return to pending queue for a real Approve/
  // Decline decision; vehicles → pending, NOT active). Cross-wiring
  // these would silently grant portal access to a rejected resident.
  // Handler details in app/lib/manager-crm-writes.ts's
  // undeclineResidentWrite; surface handler in manager/page.tsx.
  onUndeclineResident: (r: CrmResident) => Promise<void>
  // 2026-08-08 — Manager Add Vehicle for an existing resident. Opens
  // AddVehicleForResidentModal at the parent level. Callback signature
  // is trigger-only (no payload); the parent owns the modal state +
  // knows which resident to attribute the add to. Rendered inside
  // VehiclesPane; gated on canApproveVehicles+active-resident client-
  // side (approve_vehicle RPC also gates on can_approve_vehicles
  // server-side per 20260628_permit_door_piece1_manager_approve_authority).
  onOpenAddVehicle: (resident: CrmResident) => void
  // 2026-07-29 — resident+vehicle CSV export. Optional callback so the
  // parent can log the export (EXPORT_RESIDENT_LIST audit row); the
  // download itself is done inline via lib/residents-export helpers.
  onExportLogged?: (info: { propertyName: string; residentCount: number; vehicleCount: number; filterUsed: CrmFilter; searchUsed: string }) => Promise<void>
}

// Manager-portal design tokens (matched to existing manager/page.tsx palette).
const C = {
  bg: '#0f1117',
  panel: '#161b26',
  panel2: '#1e2535',
  border: '#2a2f3d',
  border2: '#3a4055',
  gold: '#C9A227',
  goldSoft: 'rgba(201,162,39,0.14)',
  goldLine: 'rgba(201,162,39,0.4)',
  amber: '#f0a340',
  amberSoft: 'rgba(224,145,47,0.15)',
  amberLine: '#a16207',
  green: '#5fd08a',
  greenSoft: 'rgba(46,160,90,0.15)',
  greenLine: '#2e7d32',
  red: '#df7676',
  redSoft: 'rgba(180,64,64,0.15)',
  redLine: '#b71c1c',
  blue: '#6fb2e0',
  blueSoft: 'rgba(80,150,210,0.14)',
  text: '#f2f3f5',
  muted: '#8b919e',
  faint: '#5a606c',
}

const chipBase: React.CSSProperties = {
  padding: '5px 10px', borderRadius: '20px', fontSize: '12px', cursor: 'pointer',
  border: `1px solid ${C.border2}`, color: C.muted, background: 'transparent',
  fontFamily: 'inherit',
}
const chipOn: React.CSSProperties = {
  ...chipBase, borderColor: C.goldLine, background: C.goldSoft, color: C.gold, fontWeight: 600,
}

// Shared plate-chip style — every CRM site that renders a plate as a
// license-plate-shaped chip (dark fill, mono text) reuses this. Explicit
// `color: C.text` — dark fill + inherited color was the contrast bug in
// slice 2 (JO3M4M4 unreadable until selected). Any future plate chip in
// slice 3+ (roommate rows use inline mono, not chips; slice 4 plate-
// re-approval renders old→new chips) should spread this.
const plateChipStyle: React.CSSProperties = {
  fontFamily: 'Courier New',
  fontWeight: 800,
  fontSize: '16px',
  letterSpacing: '1px',
  color: C.text,
  background: '#0e1015',
  border: `1.5px solid ${C.border2}`,
  borderRadius: '6px',
  padding: '5px 11px',
  display: 'inline-block',
}

// ══════════════════════════════════════════════════════════════════════
// useResidentDecisionGuard — Commit E (2026-08-13)
// ══════════════════════════════════════════════════════════════════════
//
// Preflight (see docs/backlog + audit_logs Q1 bucket query, 2026-08-13):
// six duplicate APPROVE_RESIDENT / DECLINE_RESIDENT audit pairs over
// five weeks. `distinct_message_ids == notify_rows` in every group
// (two rows = two emails actually sent), same actor in every group,
// 5 of 6 under 1.3s, one outlier at 4.26s over three sends. Signature
// of a client-side double-click, not a server-side re-fire.
//
// Mateo Aug 13 spec — the plain "disabled during promise" guard is not
// enough. If the promise resolves before the CRM refetch visibly
// updates the queue, the button re-enables and the manager clicks
// again in good faith. Guard must hold **through the refetch** —
// release only when the row visibly leaves the pending queue.
//
// This hook implements four layers:
//   1. `isBusy` state disabling the button on click (per-resident+kind)
//   2. `useRef` synchronous guard so a rapid second click cannot fire
//      before React re-renders (also covers strict-mode
//      double-invocation concerns)
//   3. NO release on the success path. The buttons only render when
//      `resident.status === 'pending'`; a successful approve/decline
//      flips status out of pending, the parent's refetch surfaces the
//      new status, showApprove/showDecline become false, and the
//      button subtree UNMOUNTS. Guard state dies with the unmount.
//      That is the "release through refetch" — automatic by virtue of
//      the render condition, no timer, no explicit refetch signal.
//   4. Release ONLY on the error path (setState + inFlight.delete),
//      so the manager can retry after a network/RPC failure.
//
// Guard is keyed by resident.id so a bulk-approve of many residents
// (via a different code path — this hook only wraps single-resident
// buttons) or a second manager acting on a different resident is not
// blocked. Preflight confirmed the pattern is same-actor same-resident.
//
// Deliberately NOT server-side: Mateo Aug 13 held the audit_logs
// dedup check in reserve pending Green Acres impact from the client
// guard. Re-run the Q1 bucket query in two weeks; zero new pairs =
// arc closed.
// ══════════════════════════════════════════════════════════════════════

type DecisionKind = 'approve' | 'decline'

function useResidentDecisionGuard(
  onApprove: (r: CrmResident) => Promise<void>,
  onDecline: (r: CrmResident) => Promise<void>,
) {
  const [busy, setBusy] = useState<{ id: string; kind: DecisionKind } | null>(null)
  const inFlight = useRef<Set<string>>(new Set())

  const guard = (kind: DecisionKind, fn: (r: CrmResident) => Promise<void>) =>
    async (r: CrmResident) => {
      const id = String(r.id)
      // Synchronous double-click guard — blocks the second click
      // before React has a chance to re-render with `busy` set. Also
      // makes the wrapper safe against strict-mode double invocation.
      if (inFlight.current.has(id)) return
      inFlight.current.add(id)
      setBusy({ id, kind })
      try {
        await fn(r)
      } finally {
        // 🔴 2026-10-07 — finally, not catch. The old comment here said
        // "Success: leave busy set... state dies with the unmount",
        // which holds for success and for a thrown error but NOT for a
        // handled one. The write cores return { ok: false } and never
        // throw, so a refused decision left this button stuck on
        // "Approving…"/"Declining…" with no way back but a reload.
        // Releasing unconditionally is correct for all three outcomes;
        // on success the setState lands on an unmounted subtree and
        // React no-ops it. Same fix as useVehicleDecisionGuard below.
        inFlight.current.delete(id)
        setBusy(null)
      }
    }

  return {
    approve: guard('approve', onApprove),
    decline: guard('decline', onDecline),
    // Returns which button (if any) is currently busy for this resident.
    // Null if this resident has no in-flight decision.
    busyFor: (id: string | number): DecisionKind | null =>
      busy?.id === String(id) ? busy.kind : null,
  }
}

// ══════════════════════════════════════════════════════════════════════
// useVehicleDecisionGuard — Commit E fast-follow (2026-08-13)
// ══════════════════════════════════════════════════════════════════════
//
// Parallel to useResidentDecisionGuard for the vehicle approve/decline
// buttons on VehicleCard. Preflight bucket query (Mateo Aug 13 sibling
// run):
//   APPROVE_VEHICLE:  4 pairs, tightest 0.215s
//   DECLINE_VEHICLE:  1 pair,  tightest 0.396s
// Same double-click class as the resident-decision buttons. Plate-
// change decisions returned zero pairs and are NOT wired.
//
// Render-condition invariant re-verified per surface (Mateo Aug 13):
// "unmount-release argument holds only where the button's render
// condition is the same field the action mutates." Confirmed for
// VehicleCard at :1299-1300:
//   const isPending  = vehicleDisplayStatus(v) === 'pending'
//   const showApprove = isPending && ...
//   const showDecline = isPending && ...
// approve_vehicle RPC sets is_active=TRUE, status='active'; decline
// sets is_active=FALSE, status='declined' (app/lib/manager-crm-writes.
// ts:620). Both flip vehicleDisplayStatus(v) out of 'pending' →
// showApprove/showDecline become false → button subtree unmounts.
// Guard state dies with unmount, same as resident case.
//
// Handler signature differs from resident version — vehicles pass
// (id: string | number) not the whole object. Keyed by String(id).
// ══════════════════════════════════════════════════════════════════════

function useVehicleDecisionGuard(
  onApprove: (id: string | number) => Promise<void>,
  onDecline: (id: string | number) => Promise<void>,
) {
  const [busy, setBusy] = useState<{ id: string; kind: DecisionKind } | null>(null)
  const inFlight = useRef<Set<string>>(new Set())

  const guard = (kind: DecisionKind, fn: (id: string | number) => Promise<void>) =>
    async (id: string | number) => {
      const key = String(id)
      if (inFlight.current.has(key)) return
      inFlight.current.add(key)
      setBusy({ id: key, kind })
      try {
        await fn(id)
      } finally {
        // 🔴 2026-10-07 — finally, not catch.
        //
        // This was a catch-only release resting on "guard state dies
        // with unmount": on success the row leaves 'pending', the
        // button's render condition goes false, the subtree unmounts
        // and the state goes with it. True for success. True for a
        // THROWN error. False for the only kind of failure this layer
        // actually produces — manager-crm-writes.ts has 19
        // `return { ok: false }` and zero `throw`, so a refused
        // approve returned normally, the status stayed 'pending', the
        // button never unmounted, and `busy` stayed set forever.
        //
        // A1 live, 2026-10-07: approving a duplicate plate raised 23505
        // on vehicles_plate_norm_uniq, the write core turned it into
        // ok:false, and "Approving…" never came back.
        //
        // Releasing in finally is correct for all three outcomes. On
        // success the setState lands on an unmounted subtree, which
        // React treats as a no-op.
        inFlight.current.delete(key)
        setBusy(null)
      }
    }

  return {
    approve: guard('approve', onApprove),
    decline: guard('decline', onDecline),
    busyFor: (id: string | number): DecisionKind | null =>
      busy?.id === String(id) ? busy.kind : null,
  }
}

export default function PmResidentCrm({
  crmResidents, propertyName, parkingTagsEnabled, availableSpaces, unitOccupancy, plateDuplicates,
  canApproveVehicles, isReadOnly,
  onApproveVehicle: onApproveVehicleRaw, onDeclineVehicle: onDeclineVehicleRaw,
  onApproveResident: onApproveResidentRaw, onDeclineResident: onDeclineResidentRaw,
  onApproveAllPending,
  onReleaseSpace, onAssignSpaceRequest, onDeclineSpaceRequest,
  onApprovePlateChange, onDeclinePlateChange,
  onDeactivateVehicle, onReactivateVehicle,
  onEditVehicle, onEditResident,
  onApproveGuestAuthRequest, onDeclineGuestAuthRequest,
  onDeactivateResident, onReactivateResident, onUndeclineResident,
  onOpenAddVehicle,
  onExportLogged,
}: Props) {
  // Commit E — submit guard on approve/decline resident buttons. See
  // useResidentDecisionGuard header. Wraps the incoming handlers with
  // in-flight tracking + busy state so a rapid second click cannot
  // fire a duplicate email while the first request is still returning
  // or the refetch is still landing.
  const decisionGuard = useResidentDecisionGuard(onApproveResidentRaw, onDeclineResidentRaw)
  const onApproveResident = decisionGuard.approve
  const onDeclineResident = decisionGuard.decline

  // Commit E fast-follow — vehicle approve/decline guard. See
  // useVehicleDecisionGuard header for the render-condition invariant
  // re-check on VehicleCard. Same double-click class, same
  // unmount-release release semantics.
  const vehicleDecisionGuard = useVehicleDecisionGuard(onApproveVehicleRaw, onDeclineVehicleRaw)
  const onApproveVehicle = vehicleDecisionGuard.approve
  const onDeclineVehicle = vehicleDecisionGuard.decline

  const [filter, setFilter] = useState<CrmFilter>('all')
  const [search, setSearch] = useState('')
  const [selectedEmail, setSelectedEmail] = useState<string | null>(
    crmResidents[0]?.email ?? null
  )
  const [subTab, setSubTab] = useState<SubTab>('overview')

  const insights = useMemo(() => computeInsights(crmResidents), [crmResidents])
  const filtered = useMemo(() => {
    const base = filterCrmRows(crmResidents, filter, search)
    // For the 'no-authorized' chip, override sort with the bucket
    // display order (C → B → D → A → E_deact per Aug 6 lock in
    // pm-crm.ts NO_AUTHORIZED_DISPLAY_SORT_ORDER). Anything containing
    // a declined plate ranks above a pure pending queue — pending
    // resolves as the manager works the queue; declined does not.
    if (filter === 'no-authorized') {
      const rank = (r: CrmResident): number => {
        const b = noAuthorizedBucket(r)
        return b === null ? 999 : NO_AUTHORIZED_DISPLAY_SORT_ORDER.indexOf(b)
      }
      return [...base].sort((a, b) => {
        const dr = rank(a) - rank(b)
        if (dr !== 0) return dr
        // Within a bucket, sort by unit then name for stable output.
        const du = (a.unit || '').localeCompare(b.unit || '')
        if (du !== 0) return du
        return (a.name || '').localeCompare(b.name || '')
      })
    }
    return base
  }, [crmResidents, filter, search])
  const selected = useMemo(
    () => crmResidents.find(r => r.email.toLowerCase() === (selectedEmail ?? '').toLowerCase()) ?? null,
    [crmResidents, selectedEmail]
  )
  const needsApprovalResidents = useMemo(
    () => crmResidents.filter(r => r.status === 'pending'),
    [crmResidents]
  )

  return (
    <div>
      {/* ── Insights strip (5 columns; 2 on mobile) ── */}
      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '10px', marginBottom: '14px',
      }}>
        <InsightCard n={insights.needApproval} label="Need approval" color={C.gold} />
        <InsightCard n={insights.spaceRequests} label="Space requests" color={C.text}
          subtitle="Each request needs a space assigned — reviewed one at a time." />
        <InsightCard n={insights.platesUnderReview} label="Plates under review" color={C.amber} />
        <InsightCard n={insights.activeResidents} label="Active residents" color={C.green} />
        <InsightCard
          n={insights.approvedPermits}
          label="Approved permits"
          color={C.gold}
        />
      </div>

      {/* ── CRM grid: left list + right detail ── */}
      <div style={{ display: 'grid', gridTemplateColumns: '370px 1fr', gap: '16px' }}>

        {/* ── Left: list ── */}
        <div style={{
          background: C.panel, border: `1px solid ${C.border}`, borderRadius: '12px', overflow: 'hidden',
          alignSelf: 'start',
        }}>
          <div style={{ padding: '14px 14px 10px', borderBottom: `1px solid ${C.border}` }}>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '10px', gap: '10px', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: '15px', color: C.text }}>Residents</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ color: C.faint, fontSize: '12px' }}>
                  {filtered.length} {filtered.length === 1 ? 'person' : 'people'}
                </span>
                {/* 2026-07-29 — Export CSV button. Exports the currently
                    filtered + searched set (matches what's on screen).
                    Filename encodes property + date. Audit row fired via
                    onExportLogged prop so parent (which has managerEmail
                    + supabase client) writes the EXPORT_RESIDENT_LIST
                    audit_logs row — this component just does the flatten
                    + download. */}
                <button
                  onClick={async () => {
                    const { rows, residentCount, vehicleCount } = flattenResidentsForExport(filtered)
                    const csv = serializeCsv(CSV_HEADERS, rows)
                    downloadCsv(buildExportFilename(propertyName), csv)
                    if (onExportLogged) {
                      try {
                        await onExportLogged({ propertyName, residentCount, vehicleCount, filterUsed: filter, searchUsed: search })
                      } catch (err) {
                        console.error('[export-residents] audit-log callback failed', err)
                      }
                    }
                    alert(`${residentCount} ${residentCount === 1 ? 'resident' : 'residents'}, ${vehicleCount} ${vehicleCount === 1 ? 'vehicle' : 'vehicles'} exported.`)
                  }}
                  disabled={filtered.length === 0}
                  style={{
                    padding: '5px 10px',
                    background: filtered.length === 0 ? C.panel2 : C.panel2,
                    color: filtered.length === 0 ? C.faint : C.gold,
                    border: `1px solid ${filtered.length === 0 ? C.border : C.goldLine}`,
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontWeight: 700,
                    cursor: filtered.length === 0 ? 'not-allowed' : 'pointer',
                    fontFamily: 'inherit',
                    whiteSpace: 'nowrap',
                  }}
                  title={filtered.length === 0 ? 'No residents to export' : 'Export current filtered list as CSV'}
                >
                  ↓ Export CSV
                </button>
              </div>
            </div>
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search name, email, unit, plate…"
              style={{
                width: '100%', background: C.panel2, border: `1px solid ${C.border2}`, borderRadius: '9px',
                padding: '9px 11px', color: C.text, fontSize: '13px', fontFamily: 'inherit',
              }}
            />
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '10px' }}>
              {(['all', 'active', 'needs', 'review', 'no-authorized'] as CrmFilter[]).map(f => {
                // 'no-authorized' shows a count when non-zero — makes the
                // panel discoverable without clicking. See pm-crm.ts
                // noAuthorizedBucket header for population + predicate.
                const noAuthCount = f === 'no-authorized'
                  ? crmResidents.filter(r => noAuthorizedBucket(r) !== null).length
                  : 0
                const label =
                  f === 'all' ? 'All' :
                  f === 'active' ? 'Active' :
                  f === 'needs' ? 'Needs approval' :
                  f === 'review' ? 'Plate under review' :
                  (noAuthCount > 0 ? `No authorized vehicle (${noAuthCount})` : 'No authorized vehicle')
                return (
                  <div key={f} onClick={() => setFilter(f)} style={filter === f ? chipOn : chipBase}>
                    {f === 'needs' && <span style={{
                      display: 'inline-block', width: '6px', height: '6px', borderRadius: '50%',
                      background: C.amber, marginRight: '5px',
                    }} />}
                    {f === 'no-authorized' && noAuthCount > 0 && <span style={{
                      display: 'inline-block', width: '6px', height: '6px', borderRadius: '50%',
                      background: C.red, marginRight: '5px',
                    }} />}
                    {label}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Bulk lane — visible when filter="needs" and there's approval work.
              Gated on canApproveVehicles (per Jose slice-2 rule: the bulk lane
              is the easiest gate to forget). Delegates to onApproveAllPending
              — parent's approveAllPendingCrm handles meter-once accounting
              (RPC direct loop + ONE sync).
              Copy sweep 2026-07-09 — the button labels the two categories the
              handler actually touches (residents + vehicles); plates, guest
              passes, and space requests are handled row-by-row and NOT part
              of the bulk lane. Preserves the "meter-once" semantics + avoids
              the overpromise Jose flagged. */}
          {filter === 'needs' && insights.needApproval > 0 && !isReadOnly && canApproveVehicles && (
            <div style={{
              margin: '11px 14px 0', padding: '10px 12px',
              border: `1px solid ${C.goldLine}`, background: C.goldSoft, borderRadius: '9px',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap',
            }}>
              <div style={{ fontSize: '12.5px', color: C.gold, flex: 1, minWidth: '200px' }}>
                <div><b>{insights.needApproval}</b> residents with pending items</div>
                {/* 2026-08-04 unit-occupancy aggregate — fail-quiet: hidden
                    entirely when unitOccupancy is null OR the count is 0.
                    Counts pending residents whose unit already holds at
                    least one OTHER active resident. */}
                {(() => {
                  if (!unitOccupancy) return null
                  const joining = needsApprovalResidents.filter(r =>
                    r.status === 'pending' && hasOtherActiveResidents(unitOccupancy, r.unit, r.email)
                  ).length
                  if (joining === 0) return null
                  return (
                    <div style={{ fontSize: '11.5px', color: C.text, marginTop: '4px', lineHeight: '1.4' }}>
                      <b>{joining}</b> of these {needsApprovalResidents.length} would join units that already have active residents.
                    </div>
                  )
                })()}
                <div style={{ fontSize: '11px', color: C.muted, marginTop: '4px', lineHeight: '1.4' }}>
                  Bulk approves pending <b>residents &amp; vehicles</b>. Plate changes, guest passes, and space requests are approved individually per row.
                </div>
              </div>
              <button onClick={() => onApproveAllPending(needsApprovalResidents)} style={{
                padding: '6px 12px', background: C.gold, color: '#0f1117', border: 'none',
                borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: 700, fontFamily: 'inherit',
                whiteSpace: 'nowrap',
              }}>
                Approve all pending residents &amp; vehicles
              </button>
            </div>
          )}

          <div style={{ maxHeight: '600px', overflow: 'auto' }}>
            {filtered.length === 0 ? (
              /* 🔴 TWO DIFFERENT EMPTIES, TWO DIFFERENT SENTENCES
                 (2026-12-06). "Try a different filter or search" is
                 advice that only works when there is something to find.
                 On a visitor-only property — A1 has several — there are
                 genuinely no residents, and telling the manager to adjust
                 a filter implies the list is being hidden from them. That
                 reading is what made the old red banner plausible. The
                 property-level empty is a plain statement of fact, with
                 no instruction attached. */
              <div style={{ padding: '44px 20px', textAlign: 'center', color: C.faint }}>
                {crmResidents.length === 0 ? (
                  <div style={{ fontSize: '15px', color: C.muted }}>No residents at this property.</div>
                ) : (
                  <>
                    <div style={{ fontSize: '15px', color: C.muted, marginBottom: '5px' }}>No residents match</div>
                    Try a different filter or search.
                  </>
                )}
              </div>
            ) : filtered.map(r => (
              <ListRow
                key={r.id}
                resident={r}
                selected={r.email.toLowerCase() === (selectedEmail ?? '').toLowerCase()}
                onClick={() => { setSelectedEmail(r.email); setSubTab('overview') }}
                unitOccupancy={unitOccupancy}
              />
            ))}
          </div>
        </div>

        {/* ── Right: detail ── */}
        <div style={{
          background: C.panel, border: `1px solid ${C.border}`, borderRadius: '12px', overflow: 'hidden',
          minHeight: '600px',
        }}>
          {!selected ? (
            <EmptyDetail />
          ) : (
            <>
              <DetailHeader
                resident={selected}
                canApproveVehicles={canApproveVehicles}
                isReadOnly={isReadOnly}
                onApproveResident={onApproveResident}
                onDeclineResident={onDeclineResident}
                onDeactivateResident={onDeactivateResident}
                onReactivateResident={onReactivateResident}
                onUndeclineResident={onUndeclineResident}
                decisionBusy={decisionGuard.busyFor(selected.id)}
              />
              <FactsStrip resident={selected} />
              <SubTabBar tab={subTab} setTab={setSubTab} resident={selected} />
              <div style={{ padding: '16px' }}>
                {subTab === 'overview' && (
                  <OverviewPane
                    resident={selected}
                    canApproveVehicles={canApproveVehicles}
                    isReadOnly={isReadOnly}
                    onApproveResident={onApproveResident}
                    onDeclineResident={onDeclineResident}
                    onJumpToGuests={() => setSubTab('guests')}
                    onEditResident={onEditResident}
                    unitOccupancy={unitOccupancy}
                    decisionBusy={decisionGuard.busyFor(selected.id)}
                  />
                )}
                {subTab === 'vehicles' && (
                  <VehiclesPane
                    resident={selected}
                    propertyName={propertyName}
                    parkingTagsEnabled={parkingTagsEnabled}
                    canApproveVehicles={canApproveVehicles}
                    isReadOnly={isReadOnly}
                    onApproveVehicle={onApproveVehicle}
                    onDeclineVehicle={onDeclineVehicle}
                    onApprovePlateChange={onApprovePlateChange}
                    onDeclinePlateChange={onDeclinePlateChange}
                    onDeactivateVehicle={onDeactivateVehicle}
                    onReactivateVehicle={onReactivateVehicle}
                    onEditVehicle={onEditVehicle}
                    unitOccupancy={unitOccupancy}
                    onOpenAddVehicle={onOpenAddVehicle}
                    getVehicleDecisionBusy={vehicleDecisionGuard.busyFor}
                    plateDuplicates={plateDuplicates}
                  />
                )}
                {subTab === 'spaces' && (
                  <SpacesPane
                    resident={selected}
                    isReadOnly={isReadOnly}
                    availableSpaces={availableSpaces}
                    onReleaseSpace={onReleaseSpace}
                    onAssignSpaceRequest={onAssignSpaceRequest}
                    onDeclineSpaceRequest={onDeclineSpaceRequest}
                  />
                )}
                {subTab === 'guests' && (
                  <GuestsPane
                    resident={selected}
                    isReadOnly={isReadOnly}
                    onApproveGuestAuthRequest={onApproveGuestAuthRequest}
                    onDeclineGuestAuthRequest={onDeclineGuestAuthRequest}
                  />
                )}
                {subTab === 'activity' && <ActivityPane resident={selected} />}
              </div>
            </>
          )}
        </div>
      </div>

      <div style={{
        maxWidth: '1300px', margin: '18px auto 0', padding: '11px 16px',
        border: `1px dashed ${C.border2}`, borderRadius: '10px',
        color: C.faint, fontSize: '12px',
      }}>
        Property: <b>{propertyName}</b>.
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────
// Subcomponents
// ─────────────────────────────────────────────────────────────────────

function InsightCard({ n, label, color, subtitle }: { n: number; label: React.ReactNode; color: string; subtitle?: React.ReactNode }) {
  return (
    <div style={{
      background: C.panel, border: `1px solid ${C.border}`, borderRadius: '10px', padding: '12px 14px',
    }}>
      <div style={{ fontSize: '22px', fontWeight: 800, lineHeight: 1, color }}>{n}</div>
      <div style={{ color: C.muted, fontSize: '11.5px', marginTop: '5px' }}>{label}</div>
      {subtitle && <div style={{ color: C.faint, fontSize: '10px', marginTop: '4px', lineHeight: '1.3' }}>{subtitle}</div>}
    </div>
  )
}

function ListRow({ resident, selected, onClick, unitOccupancy }: { resident: CrmResident; selected: boolean; onClick: () => void; unitOccupancy: UnitOccupancyMap | null }) {
  const { approved, pending, underReview } = resident.vehicleCounts
  const badges: React.ReactNode[] = []
  if (approved) badges.push(<Badge key="ok" color={C.green} bg={C.greenSoft}>✓ {approved}</Badge>)
  if (pending) badges.push(<Badge key="pn" color={C.gold} bg={C.goldSoft}>• {pending} pending</Badge>)
  if (underReview) badges.push(<Badge key="rv" color={C.amber} bg={C.amberSoft}>⚠ {underReview} review</Badge>)
  if (resident.spaceRequest) badges.push(<Badge key="sq" color={C.blue} bg={C.blueSoft}>◇ space req</Badge>)
  // No-authorized-vehicle badge (2026-08-06). Rendered on the default
  // 'all' view too so a manager scrolling all residents sees the flag
  // even without clicking the chip. Bucket colors:
  //   C_orphaned / B_all_declined → red (silent-serious / dead-end)
  //   A_all_pending / D_mixed     → gold (queue / needs review)
  //   E_deactivated               → faint neutral (deliberate action)
  const noAuthBucket = noAuthorizedBucket(resident)
  if (noAuthBucket) {
    const label = noAuthorizedBadgeText(resident, noAuthBucket)
    const bucketStyle: { color: string; bg: string } =
      noAuthBucket === 'C_orphaned'      ? { color: C.red,   bg: C.redSoft }   :
      noAuthBucket === 'B_all_declined'  ? { color: C.red,   bg: C.redSoft }   :
      noAuthBucket === 'A_all_pending'   ? { color: C.gold,  bg: C.goldSoft }  :
      noAuthBucket === 'D_mixed'         ? { color: C.gold,  bg: C.goldSoft }  :
      /* E_deactivated */                  { color: C.faint, bg: 'transparent' }
    badges.push(
      <Badge key="noauth" color={bucketStyle.color} bg={bucketStyle.bg}>⚑ {label}</Badge>
    )
  }
  if (!approved && !pending && !underReview && !resident.spaceRequest) {
    badges.push(<Badge key="nv" color={C.faint} bg="transparent">no vehicles</Badge>)
  }
  // 2026-08-04 unit-occupancy flag — fires when the unit already holds
  // ≥1 OTHER active resident (excluding this row's own email). Fail-
  // quiet: nothing renders when unitOccupancy is null (RPC error / not
  // yet loaded) OR when the unit is absent from the batch response —
  // absence must look like absence, never a "clean unit" claim.
  const otherOcc = unitOccupancy ? getUnitOccupancy(unitOccupancy, resident.unit, resident.email) : null
  if (otherOcc && otherOcc.total_active_residents > 0) {
    badges.push(
      <Badge key="occ" color={C.red} bg={C.redSoft}>⚑ {otherOcc.total_active_residents} active in unit</Badge>
    )
  }
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex', gap: '11px', alignItems: 'center',
        padding: '12px 14px', borderBottom: `1px solid ${C.border}`, cursor: 'pointer',
        borderLeft: `3px solid ${selected ? C.gold : 'transparent'}`,
        background: selected ? C.panel2 : 'transparent',
      }}
    >
      <div style={{
        width: '34px', height: '34px', borderRadius: '9px', background: '#262b36',
        display: 'grid', placeItems: 'center', fontWeight: 700, color: C.gold, fontSize: '13px', flex: 'none',
      }}>{initials(resident.name)}</div>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontWeight: 600, fontSize: '13.5px', color: C.text }}>{resident.name}</div>
        <div style={{
          color: C.faint, fontSize: '11.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        }}>Unit {resident.unit} · {resident.email}</div>
        <div style={{ display: 'flex', gap: '5px', marginTop: '5px', flexWrap: 'wrap' }}>{badges}</div>
      </div>
      <StatusPill status={residentDisplayStatus(resident)} />
    </div>
  )
}

function Badge({ color, bg, children }: { color: string; bg: string; children: React.ReactNode }) {
  return (
    <span style={{
      fontSize: '10.5px', padding: '2px 7px', borderRadius: '20px', fontWeight: 700,
      color, background: bg, display: 'inline-flex', gap: '4px', alignItems: 'center',
    }}>{children}</span>
  )
}

function StatusPill({ status }: { status: ResidentDisplayStatus }) {
  const cfg = status === 'active'
    ? { color: C.green, bg: C.greenSoft, border: C.greenLine, text: 'Active' }
    : status === 'pending'
      ? { color: C.gold, bg: C.goldSoft, border: C.goldLine, text: 'Pending' }
      : status === 'declined'
        ? { color: C.red, bg: C.redSoft, border: C.redLine, text: 'Declined' }
        : { color: C.muted, bg: 'rgba(139,145,158,0.14)', border: 'rgba(139,145,158,0.4)', text: 'Deactivated' }
  return (
    <span style={{
      fontSize: '10.5px', fontWeight: 700, padding: '3px 9px', borderRadius: '20px', flex: 'none',
      color: cfg.color, background: cfg.bg, border: `1px solid ${cfg.border}`,
    }}>{cfg.text}</span>
  )
}

function EmptyDetail() {
  return (
    <div style={{ padding: '80px 20px', textAlign: 'center', color: C.faint }}>
      <div style={{ fontSize: '15px', color: C.muted, marginBottom: '5px' }}>Select a resident</div>
      Pick someone from the list to see their profile.
    </div>
  )
}

function DetailHeader({ resident, canApproveVehicles, isReadOnly, onApproveResident, onDeclineResident, onDeactivateResident, onReactivateResident, onUndeclineResident, decisionBusy }: {
  resident: CrmResident
  canApproveVehicles: boolean
  isReadOnly: boolean
  onApproveResident: (r: CrmResident) => Promise<void>
  onDeclineResident: (r: CrmResident) => Promise<void>
  onDeactivateResident: (r: CrmResident) => Promise<void>
  onReactivateResident: (r: CrmResident) => Promise<void>
  onUndeclineResident: (r: CrmResident) => Promise<void>
  // Commit E — set when a decision is in flight for this resident.
  // Buttons render disabled with a "-ing…" label. See
  // useResidentDecisionGuard header for the release semantics.
  decisionBusy: DecisionKind | null
  duplicateOf?: DuplicateFlag | null
}) {
  const showApprove = resident.status === 'pending' && canApproveVehicles && !isReadOnly
  const showDecline = resident.status === 'pending' && !isReadOnly
  // RT-D — deactivate on ACTIVE resident (role + !isReadOnly, no permit-
  // gate). Reactivate only when currently inactive. Both hidden on
  // pending residents (approve/decline is the correct action there).
  const showDeactivate = resident.status === 'active' && resident.is_active && !isReadOnly
  const showReactivate = resident.status === 'active' && !resident.is_active && !isReadOnly
  // 🟢 A1-cluster Item 3 Commit 4 — un-decline affordance on declined
  // residents. Hidden by default because the CRM's default filters
  // (all/active/needs/review/no-authorized) don't surface declined
  // rows conspicuously; a manager finds them via 'all' + search.
  const showUndecline = resident.status === 'declined' && !isReadOnly
  return (
    <div style={{ padding: '18px 20px 16px', borderBottom: `1px solid ${C.border}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '14px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '13px', alignItems: 'center' }}>
          <div style={{
            width: '46px', height: '46px', fontSize: '17px', borderRadius: '11px',
            background: '#262b36', display: 'grid', placeItems: 'center', fontWeight: 700, color: C.gold, flex: 'none',
          }}>{initials(resident.name)}</div>
          <div>
            <h2 style={{ margin: 0, fontSize: '19px', color: C.text, display: 'flex', alignItems: 'center', gap: '10px' }}>
              {resident.name}
              <StatusPill status={residentDisplayStatus(resident)} />
            </h2>
            <div style={{ color: C.muted, fontSize: '12.5px', marginTop: '3px' }}>
              Unit {resident.unit} · {resident.email}
              {resident.phone && ` · ${resident.phone}`}
            </div>
          </div>
        </div>
        {(showApprove || showDecline || showDeactivate || showReactivate || showUndecline) && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {showApprove && (
              <button onClick={() => onApproveResident(resident)}
                disabled={decisionBusy !== null}
                title="Cascades to pending vehicles" style={{
                padding: '8px 14px', background: C.greenSoft, color: C.green,
                border: `1px solid ${C.greenLine}`, borderRadius: '6px',
                cursor: decisionBusy !== null ? 'wait' : 'pointer',
                opacity: decisionBusy !== null ? 0.55 : 1,
                fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
              }}>{decisionBusy === 'approve' ? 'Approving…' : 'Approve resident'}</button>
            )}
            {showDecline && (
              <button onClick={() => onDeclineResident(resident)}
                disabled={decisionBusy !== null}
                style={{
                padding: '8px 14px', background: C.redSoft, color: C.red,
                border: `1px solid ${C.redLine}`, borderRadius: '6px',
                cursor: decisionBusy !== null ? 'wait' : 'pointer',
                opacity: decisionBusy !== null ? 0.55 : 1,
                fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
              }}>{decisionBusy === 'decline' ? 'Declining…' : 'Decline'}</button>
            )}
            {showDeactivate && (
              <button onClick={() => onDeactivateResident(resident)}
                title="Deactivate resident — cascades to vehicles (drops enforcement), frees spaces, offers co-resident deactivate, cancels pending requests"
                style={{
                  padding: '8px 14px', background: C.redSoft, color: C.red,
                  border: `1px solid ${C.redLine}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Deactivate resident</button>
            )}
            {showReactivate && (
              <button onClick={() => onReactivateResident(resident)}
                title="Reactivate resident — restores their own owner-stamped vehicles; cascade-swept unit vehicles are NOT auto-restored"
                style={{
                  padding: '8px 14px', background: C.greenSoft, color: C.green,
                  border: `1px solid ${C.greenLine}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Reactivate resident</button>
            )}
            {showUndecline && (
              <button onClick={() => onUndeclineResident(resident)}
                title="Return this resident to the pending queue. They will NOT get portal access — you'll still need to Approve or Decline. Their previously-declined vehicles will move to pending alongside them."
                style={{
                  padding: '8px 14px', background: C.greenSoft, color: C.green,
                  border: `1px solid ${C.greenLine}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Return to pending</button>
            )}
          </div>
        )}
      </div>

      {/* Deactivation info (2026-08-05 Task 3 Commit 2)
          Gate is `is_active === false` ALONE — a reactivated resident
          returns is_active=true and this panel disappears (stale reason
          columns are populated but the guard suppresses them).
          Pre-migration deactivated rows carry NULL for all four fields;
          they still show the panel with "No reason recorded" copy per
          the honesty rule — do NOT invent history.
          Manager-CRM-only display — per the deactivation-reasons module
          design lock, these fields are internal-only and are NOT
          exposed to residents, drivers, or the CSV export
          (residents-export.ts enforces the exclusion at the type
          level via Pick<CrmResident, ExportableResidentField>).

          🔴 GATE ON residentDisplayStatus, NOT `!is_active`. Pending
          residents ARE is_active=false — that's how pending is encoded
          (pm-crm.ts:418-436 documents this exact overlap and exists
          precisely to disambiguate). Gating on `!is_active` alone
          rendered a red "DEACTIVATED — No reason recorded" panel on
          every pending registration awaiting approval, which shipped
          live to Green Acres 2026-08-06. residentDisplayStatus returns
          'pending' | 'active' | 'declined' | 'deactivated' as distinct
          values — use it. */}
      {residentDisplayStatus(resident) === 'deactivated' && (
        <div style={{
          marginTop: '12px', padding: '10px 12px',
          background: 'rgba(180,64,64,0.10)', border: `1px solid ${C.redLine}`,
          borderRadius: '8px',
        }}>
          <div style={{ fontSize: '11px', color: C.red, textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700, marginBottom: '4px' }}>
            Deactivated
          </div>
          <div style={{ fontSize: '12.5px', color: C.text, lineHeight: '1.5' }}>
            {resident.deactivation_reason
              ? (reasonLabelForResident(resident.deactivation_reason) ?? <span style={{ color: C.faint }}>No reason recorded.</span>)
              : <span style={{ color: C.faint }}>No reason recorded.</span>}
            {resident.deactivated_at && (
              <span style={{ color: C.muted }}>
                {' '} · {formatDateLong(resident.deactivated_at)}
              </span>
            )}
            {resident.deactivated_by && (
              <span style={{ color: C.muted }}>
                {' '} · by {resident.deactivated_by}
              </span>
            )}
          </div>
          {resident.deactivation_note && (
            <div style={{ fontSize: '12px', color: C.muted, marginTop: '5px', fontStyle: 'italic', lineHeight: '1.5' }}>
              &ldquo;{resident.deactivation_note}&rdquo;
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function FactsStrip({ resident }: { resident: CrmResident }) {
  const spaceLabels = resident.assignedSpaces.map(s => s.label).join(', ') || '—'
  const vsum = [
    resident.vehicleCounts.approved && `${resident.vehicleCounts.approved} approved`,
    resident.vehicleCounts.pending && `${resident.vehicleCounts.pending} pending`,
    resident.vehicleCounts.underReview && `${resident.vehicleCounts.underReview} under review`,
  ].filter(Boolean).join(' · ') || 'none on file'
  const regDate = formatDateLong(resident.created_at)
  return (
    <div style={{
      display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1px', background: C.border,
      borderTop: `1px solid ${C.border}`, borderBottom: `1px solid ${C.border}`,
    }}>
      <Fact k={<>Assigned space(s) <SrcTag /></>} v={spaceLabels === '—' ? <span style={{ color: C.faint }}>—</span> : spaceLabels} />
      <Fact k="Vehicles" v={vsum} />
      <Fact k="Lease end" v={resident.lease_end || <span style={{ color: C.faint }}>—</span>} />
      <Fact k="Registered" v={regDate} />
    </div>
  )
}

function Fact({ k, v }: { k: React.ReactNode; v: React.ReactNode }) {
  return (
    <div style={{ background: C.panel, padding: '13px 16px' }}>
      <div style={{
        color: C.faint, fontSize: '10.5px', textTransform: 'uppercase', letterSpacing: '.6px',
        marginBottom: '4px', display: 'flex', alignItems: 'center', gap: '5px',
      }}>{k}</div>
      <div style={{ fontSize: '14px', fontWeight: 600, color: C.text }}>{v}</div>
    </div>
  )
}

function SrcTag() {
  return (
    <span style={{
      fontSize: '9px', color: C.faint, border: `1px solid ${C.border2}`,
      borderRadius: '5px', padding: '1px 4px', textTransform: 'none', letterSpacing: 0, fontWeight: 600,
    }}>spaces table</span>
  )
}

function SubTabBar({ tab, setTab, resident }: { tab: SubTab; setTab: (t: SubTab) => void; resident: CrmResident }) {
  const pendCount = resident.vehicleCounts.pending + (resident.spaceRequest ? 1 : 0) + resident.vehicleCounts.underReview
  const tabs: Array<{ id: SubTab; label: string; badge?: number; hot?: boolean }> = [
    { id: 'overview', label: 'Overview', badge: pendCount, hot: pendCount > 0 },
    { id: 'vehicles', label: 'Vehicles', badge: resident.vehicles.length },
    { id: 'spaces', label: 'Spaces', badge: resident.spaceRequest ? 1 : undefined, hot: !!resident.spaceRequest },
    { id: 'guests', label: 'Guests', badge: resident.guests.length + resident.pendingGuestRequests.length, hot: resident.pendingGuestRequests.length > 0 },
    { id: 'activity', label: 'Activity' },
  ]
  return (
    <div style={{ display: 'flex', gap: '4px', padding: '12px 16px 0', overflow: 'auto' }}>
      {tabs.map(t => (
        <div key={t.id} onClick={() => setTab(t.id)} style={{
          padding: '9px 13px', borderRadius: '8px 8px 0 0', cursor: 'pointer', fontSize: '13px', fontWeight: 600,
          color: tab === t.id ? C.gold : C.muted,
          borderBottom: tab === t.id ? `2px solid ${C.gold}` : 'none',
          whiteSpace: 'nowrap',
        }}>
          {t.label}
          {t.badge != null && t.badge > 0 && (
            <span style={{
              display: 'inline-grid', placeItems: 'center', minWidth: '15px', height: '15px', padding: '0 3px',
              marginLeft: '4px', borderRadius: '8px', fontSize: '9.5px', fontWeight: 800, verticalAlign: 'middle',
              background: t.hot ? '#c0392b' : '#262b36', color: t.hot ? '#fff' : C.muted,
            }}>{t.badge}</span>
          )}
        </div>
      ))}
    </div>
  )
}

// ── Sub-tab panes ────────────────────────────────────────────────────

function OverviewPane({ resident, canApproveVehicles, isReadOnly, onApproveResident, onDeclineResident, onJumpToGuests, onEditResident, unitOccupancy, decisionBusy }: {
  resident: CrmResident
  canApproveVehicles: boolean
  isReadOnly: boolean
  onApproveResident: (r: CrmResident) => Promise<void>
  onDeclineResident: (r: CrmResident) => Promise<void>
  onJumpToGuests: () => void
  onEditResident: (id: string | number, patch: Record<string, any>) => Promise<void>
  unitOccupancy: UnitOccupancyMap | null
  // Commit E — see DetailHeader's decisionBusy comment.
  decisionBusy: DecisionKind | null
}) {
  // Slice 6 — resident cosmetic edit (phone / lease_end / manager_note).
  // Tags deferred to a later iteration (needs multi-value input UI).
  const [editingRes, setEditingRes] = useState(false)
  const [resEdit, setResEdit] = useState<{ phone?: string; lease_end?: string; manager_note?: string }>({})
  const startResEdit = () => {
    setResEdit({
      phone: resident.phone ?? '',
      lease_end: resident.lease_end ?? '',
      manager_note: resident.manager_note ?? '',
    })
    setEditingRes(true)
  }
  const saveResEdit = async () => {
    const patch: Record<string, any> = {
      phone: (resEdit.phone ?? '').trim() || null,
      lease_end: (resEdit.lease_end ?? '').trim() || null,
      manager_note: (resEdit.manager_note ?? '').trim() || null,
    }
    await onEditResident(resident.id, patch)
    setEditingRes(false)
  }
  const cancelResEdit = () => setEditingRes(false)
  const showResEdit = !isReadOnly
  const { pending, underReview } = resident.vehicleCounts
  const showCallout = resident.needsApproval
  const showApproveResident = resident.status === 'pending' && canApproveVehicles && !isReadOnly
  const showDeclineResident = resident.status === 'pending' && !isReadOnly
  return (
    <>
      {showCallout && (
        <div style={{
          border: `1px solid ${C.goldLine}`, background: C.goldSoft, borderRadius: '10px',
          padding: '12px 14px', marginBottom: '14px', display: 'flex', justifyContent: 'space-between',
          alignItems: 'center', gap: '12px', flexWrap: 'wrap',
        }}>
          <div style={{ fontSize: '13px', color: C.text }}>
            <b style={{ color: C.gold }}>Action needed.</b>{' '}
            {resident.status === 'pending' && 'New registration awaiting approval. '}
            {pending > 0 && `${pending} vehicle${pending === 1 ? '' : 's'} pending. `}
            {resident.spaceRequest && '1 space request. '}
            {underReview > 0 && `${underReview} plate${underReview === 1 ? '' : 's'} under review. `}
            {resident.pendingGuestRequests.length > 0 && `${resident.pendingGuestRequests.length} guest request${resident.pendingGuestRequests.length === 1 ? '' : 's'}.`}
          </div>
          {/* 2026-08-04 unit-occupancy line — fail-quiet: hidden when
              unitOccupancy is null OR the unit is absent from the batch
              OR the unit has 0 other active residents. Excludes THIS
              resident's own row from the count so a solo-active pending
              approval doesn't self-flag. Copy per Mateo lock 2026-08-04
              ("N plates currently authorized" — enforcement matches
              plate+property, unit attribution is display fidelity). */}
          {(() => {
            const occ = getUnitOccupancy(unitOccupancy, resident.unit, resident.email)
            if (!occ || occ.total_active_residents === 0) return null
            const sumPer = sumResidentPlates(occ)
            const orphan = Math.max(0, occ.total_active_plates - sumPer)
            const residentLabels = occ.residents.map(r => {
              const displayName = (r.name && r.name.trim()) || r.email
              return `${displayName} (${r.plate_count})`
            }).join(' · ')
            return (
              <div style={{
                marginTop: '8px', paddingTop: '8px',
                borderTop: `1px dashed ${C.goldLine}`,
                fontSize: '12.5px', color: C.text, lineHeight: '1.45',
              }}>
                <b>Unit {resident.unit} — {occ.total_active_residents} active resident{occ.total_active_residents === 1 ? '' : 's'} · {occ.total_active_plates} authorized plate{occ.total_active_plates === 1 ? '' : 's'}</b>
                {orphan > 0 && (
                  <span style={{ color: C.muted, fontWeight: 400 }}>{' '}({orphan} not linked to a resident)</span>
                )}
                {residentLabels && (
                  <div style={{ color: C.muted, fontSize: '11.5px', marginTop: '3px' }}>
                    {residentLabels}
                  </div>
                )}
              </div>
            )
          })()}
          {(showApproveResident || showDeclineResident) && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {showApproveResident && (
                <button onClick={() => onApproveResident(resident)}
                  disabled={decisionBusy !== null}
                  title="Cascades to pending vehicles" style={{
                  padding: '7px 12px', background: C.greenSoft, color: C.green,
                  border: `1px solid ${C.greenLine}`, borderRadius: '6px',
                  cursor: decisionBusy !== null ? 'wait' : 'pointer',
                  opacity: decisionBusy !== null ? 0.55 : 1,
                  fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>{decisionBusy === 'approve' ? 'Approving…' : 'Approve resident'}</button>
              )}
              {showDeclineResident && (
                <button onClick={() => onDeclineResident(resident)}
                  disabled={decisionBusy !== null}
                  style={{
                  padding: '7px 12px', background: C.redSoft, color: C.red,
                  border: `1px solid ${C.redLine}`, borderRadius: '6px',
                  cursor: decisionBusy !== null ? 'wait' : 'pointer',
                  opacity: decisionBusy !== null ? 0.55 : 1,
                  fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>{decisionBusy === 'decline' ? 'Declining…' : 'Decline'}</button>
              )}
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '14px' }}>
        <Card title={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span>Authorized guests</span>
            {(resident.guests.length > 0 || resident.pendingGuestRequests.length > 0) && (
              <button onClick={onJumpToGuests} style={{
                background: 'transparent', border: 'none', color: C.gold, fontSize: '11px',
                fontFamily: 'inherit', cursor: 'pointer', padding: 0, letterSpacing: 'normal', textTransform: 'none',
              }}>→ Guests</button>
            )}
          </div>
        }>
          {resident.pendingGuestRequests.length > 0 && (
            <div style={{
              border: `1px solid ${C.amberLine}`, background: C.amberSoft, borderRadius: '6px',
              padding: '6px 9px', marginBottom: '8px', fontSize: '12px', color: C.text,
            }}>
              <b style={{ color: C.amber }}>{resident.pendingGuestRequests.length}</b>{' '}
              guest request{resident.pendingGuestRequests.length === 1 ? '' : 's'} awaiting approval
            </div>
          )}
          {resident.guests.length === 0 && resident.pendingGuestRequests.length === 0 ? (
            <div style={{ color: C.faint, fontSize: '12.5px' }}>None on file.</div>
          ) : resident.guests.length > 0 ? (
            <>
              <div style={{ color: C.text, fontSize: '13px', marginBottom: '4px' }}>
                <b>{resident.guests.length}</b> {resident.guests.length === 1 ? 'guest' : 'guests'} on file
              </div>
              <div style={{ color: C.muted, fontSize: '12px' }}>
                {resident.guests.slice(0, 2).map(g => (g as any).guest_name || (g as any).name || '(unnamed)').filter(Boolean).join(' · ')}
                {resident.guests.length > 2 && ` · +${resident.guests.length - 2} more`}
              </div>
            </>
          ) : null}
        </Card>
        <Card title={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span>Notes + resident details</span>
            {showResEdit && !editingRes && (
              <button onClick={startResEdit} style={{
                background: 'transparent', border: 'none', color: C.gold, fontSize: '11px',
                fontFamily: 'inherit', cursor: 'pointer', padding: 0, letterSpacing: 'normal', textTransform: 'none',
              }}>✎ edit</button>
            )}
          </div>
        }>
          {!editingRes ? (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '10px', fontSize: '12.5px' }}>
                <div>
                  <span style={{ color: C.faint, fontSize: '10px', textTransform: 'uppercase' }}>Phone</span><br />
                  <span style={{ color: C.text }}>{resident.phone || <span style={{ color: C.faint }}>—</span>}</span>
                </div>
                <div>
                  <span style={{ color: C.faint, fontSize: '10px', textTransform: 'uppercase' }}>Lease end</span><br />
                  <span style={{ color: C.text }}>{resident.lease_end || <span style={{ color: C.faint }}>—</span>}</span>
                </div>
              </div>
              <div style={{
                width: '100%', background: C.panel2, border: `1px solid ${C.border2}`, borderRadius: '9px',
                padding: '11px', color: C.text, fontFamily: 'inherit', fontSize: '13px', minHeight: '64px',
              }}>
                {resident.manager_note || <span style={{ color: C.faint }}>No notes.</span>}
              </div>
            </>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
                <EditField label="Phone" value={resEdit.phone ?? ''} onChange={v => setResEdit(e => ({ ...e, phone: v }))} placeholder="713-555-0100" />
                <EditField label="Lease end" value={resEdit.lease_end ?? ''} onChange={v => setResEdit(e => ({ ...e, lease_end: v }))} placeholder="YYYY-MM-DD" />
              </div>
              <label style={{ display: 'block', fontSize: '10px', color: C.faint, textTransform: 'uppercase', letterSpacing: '.5px', fontWeight: 700, marginBottom: '3px' }}>Manager notes</label>
              <textarea value={resEdit.manager_note ?? ''} onChange={e => setResEdit(prev => ({ ...prev, manager_note: e.target.value }))}
                style={{
                  width: '100%', background: C.panel2, border: `1px solid ${C.border2}`, borderRadius: '6px',
                  padding: '8px', color: C.text, fontFamily: 'inherit', fontSize: '13px', minHeight: '64px',
                  boxSizing: 'border-box', resize: 'vertical',
                }} />
              <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                <button onClick={saveResEdit} style={{
                  flex: 1, padding: '7px', background: C.greenSoft, color: C.green,
                  border: `1px solid ${C.greenLine}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Save</button>
                <button onClick={cancelResEdit} style={{
                  flex: 1, padding: '7px', background: 'transparent', color: C.muted,
                  border: `1px solid ${C.border2}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Cancel</button>
              </div>
            </>
          )}
        </Card>
      </div>
    </>
  )
}

function VehiclesPane({ resident, propertyName, parkingTagsEnabled, canApproveVehicles, isReadOnly, onApproveVehicle, onDeclineVehicle, onApprovePlateChange, onDeclinePlateChange, onDeactivateVehicle, onReactivateVehicle, onEditVehicle, unitOccupancy, onOpenAddVehicle, getVehicleDecisionBusy, plateDuplicates }: {
  propertyName: string
  parkingTagsEnabled: boolean
  resident: CrmResident
  canApproveVehicles: boolean
  isReadOnly: boolean
  onApproveVehicle: (id: string | number) => Promise<void>
  onDeclineVehicle: (id: string | number) => Promise<void>
  onApprovePlateChange: (changeId: number) => Promise<void>
  onDeclinePlateChange: (changeId: number) => Promise<void>
  onDeactivateVehicle: (v: any) => void
  onReactivateVehicle: (id: string | number) => Promise<void>
  onEditVehicle: (id: string | number, patch: Record<string, any>) => Promise<void>
  unitOccupancy: UnitOccupancyMap | null
  onOpenAddVehicle: (resident: CrmResident) => void
  // Commit E fast-follow — per-vehicle busy lookup. Passed through to
  // VehicleCard so each card queries its own v.id.
  getVehicleDecisionBusy: (id: string | number) => DecisionKind | null
  plateDuplicates?: Map<string, DuplicateFlag>
}) {
  // 2026-08-08 — Add Vehicle affordance. Gated on the aggregate
  // residentDisplayStatus (matches the pattern at :721 for the
  // deactivated banner) so pending / declined / deactivated residents
  // never see the button. can_approve_vehicles gate matches every
  // other permit-granting surface in the CRM (approve, reactivate) —
  // add is a permit grant too. Server-side backstop:
  // approve_vehicle RPC also gates on can_approve_vehicles per
  // 20260628_permit_door_piece1_manager_approve_authority.
  const canAddVehicle = residentDisplayStatus(resident) === 'active' && canApproveVehicles && !isReadOnly

  const AddVehicleButton = canAddVehicle ? (
    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '10px' }}>
      <button
        onClick={() => onOpenAddVehicle(resident)}
        style={{
          padding: '7px 14px', background: C.gold, color: '#0f1117',
          border: 'none', borderRadius: '6px', cursor: 'pointer',
          fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
        }}
      >
        + Add Vehicle
      </button>
    </div>
  ) : null

  if (resident.vehicles.length === 0) {
    return (
      <>
        {AddVehicleButton}
        <div style={{ padding: '44px 20px', textAlign: 'center', color: C.faint }}>
          <div style={{ fontSize: '15px', color: C.muted, marginBottom: '5px' }}>No vehicles on file</div>
          {canAddVehicle
            ? 'Add one on the resident’s behalf.'
            : 'This resident hasn’t submitted a vehicle yet.'}
        </div>
      </>
    )
  }
  return (
    <>
      {AddVehicleButton}
      {resident.vehicles.map(v => (
        <VehicleCard
          key={v.id} v={v}
          propertyName={propertyName}
          parkingTagsEnabled={parkingTagsEnabled}
          canApproveVehicles={canApproveVehicles}
          isReadOnly={isReadOnly}
          onApproveVehicle={onApproveVehicle}
          onDeclineVehicle={onDeclineVehicle}
          onApprovePlateChange={onApprovePlateChange}
          onDeclinePlateChange={onDeclinePlateChange}
          onDeactivateVehicle={onDeactivateVehicle}
          onReactivateVehicle={onReactivateVehicle}
          onEditVehicle={onEditVehicle}
          unitOccupancy={unitOccupancy}
          decisionBusy={getVehicleDecisionBusy(v.id)}
          duplicateOf={plateDuplicates?.get(String(v.id)) ?? null}
        />
      ))}
    </>
  )
}

function VehicleCard({ v, propertyName, parkingTagsEnabled, canApproveVehicles, isReadOnly, onApproveVehicle, onDeclineVehicle, onApprovePlateChange, onDeclinePlateChange, onDeactivateVehicle, onReactivateVehicle, onEditVehicle, unitOccupancy, decisionBusy, duplicateOf }: {
  v: any
  propertyName: string
  parkingTagsEnabled: boolean
  canApproveVehicles: boolean
  isReadOnly: boolean
  onApproveVehicle: (id: string | number) => Promise<void>
  onDeclineVehicle: (id: string | number) => Promise<void>
  onApprovePlateChange: (changeId: number) => Promise<void>
  onDeclinePlateChange: (changeId: number) => Promise<void>
  onDeactivateVehicle: (v: any) => void
  onReactivateVehicle: (id: string | number) => Promise<void>
  onEditVehicle: (id: string | number, patch: Record<string, any>) => Promise<void>
  unitOccupancy: UnitOccupancyMap | null
  // Commit E fast-follow — set when this vehicle has an in-flight
  // approve/decline. Buttons render disabled with "-ing…" label.
  decisionBusy: DecisionKind | null
  // 2026-10-07 — set when this PENDING plate already exists as an
  // active vehicle at the property. Drives the duplicate badge.
  duplicateOf?: DuplicateFlag | null
}) {
  // Slice 6 — inline edit mode + form state. Plate is DELIBERATELY NOT
  // in the form — it's read-only on the plate chip. If the resident
  // needs to change plate on an approved vehicle, they submit via
  // Slice 4's re-approval flow from the resident portal.
  const [editing, setEditing] = useState(false)
  const [edit, setEdit] = useState<{ color?: string; make?: string; model?: string; year?: string; state?: string }>({})
  const startEdit = () => {
    setEdit({
      color: v.color ?? '',
      make: v.make ?? '',
      model: v.model ?? '',
      year: v.year != null ? String(v.year) : '',
      state: v.state ?? '',
    })
    setEditing(true)
  }
  const saveEdit = async () => {
    // Coerce year: '' → null, otherwise parseInt; skip if unchanged.
    const patch: Record<string, any> = {
      color: (edit.color ?? '').trim() || null,
      make: (edit.make ?? '').trim() || null,
      model: (edit.model ?? '').trim() || null,
      year: edit.year && edit.year.trim() ? parseInt(edit.year, 10) || null : null,
      state: (edit.state ?? '').trim() || null,
    }
    await onEditVehicle(v.id, patch)
    setEditing(false)
  }
  const cancelEdit = () => setEditing(false)
  // Task 3 Commit 3 (2026-08-06): stat pill reads vehicleDisplayStatus
  // rather than raw v.status.toLowerCase(). Same source of truth as
  // the display gates below.
  const _displayStatus = vehicleDisplayStatus(v)
  const stat = _displayStatus === 'under_review'
    ? { color: C.amber, bg: C.amberSoft, border: '#a16207', text: 'Plate under review' }
    : _displayStatus === 'pending'
      ? { color: C.gold, bg: C.goldSoft, border: C.goldLine, text: 'Pending approval' }
      : _displayStatus === 'active'
        ? { color: C.green, bg: C.greenSoft, border: C.greenLine, text: 'Approved' }
        : _displayStatus === 'deactivated'
          ? { color: C.faint, bg: 'transparent', border: C.border2, text: 'Deactivated' }
          : _displayStatus === 'declined'
            ? { color: C.red, bg: C.redSoft, border: C.redLine, text: 'Declined' }
            : _displayStatus === 'expired'
              ? { color: C.faint, bg: 'transparent', border: C.border2, text: 'Expired' }
              : { color: C.faint, bg: 'transparent', border: C.border, text: (v.status || 'unknown') }
  const ymm = [v.year, v.make, v.model].filter(Boolean).join(' ') || '—'
  // Task 3 Commit 3 (2026-08-06): migrate inline status computation
  // onto vehicleDisplayStatus per Aug 6 finding — the same raw-status
  // trap that shipped a red DEACTIVATED banner onto pending residents
  // in Commit 2. Single source of truth for vehicle display state;
  // any future gate on this card must read the helper, not raw
  // v.is_active or v.status.
  const displayStatus = vehicleDisplayStatus(v)
  const isPending      = displayStatus === 'pending'
  const isUnderReview  = displayStatus === 'under_review'
  const isActive       = displayStatus === 'active'
  const isDeactivated  = displayStatus === 'deactivated'
  const showApprove = isPending && canApproveVehicles && !isReadOnly
  const showDecline = isPending && !isReadOnly
  // Slice 6 — edit gate: role only (+ !isReadOnly). No permit granted;
  // no can_approve_vehicles needed. Available on any non-deactivated
  // status — pending vehicles can be edited (cosmetic tweaks pre-
  // approval), active vehicles too. Deactivated shows Reactivate
  // instead (already gated below).
  const showEdit = !isReadOnly && !isDeactivated
  // Slice 4 — plate re-approval affordances. pendingPlateChange is
  // attached by buildCrmResidents Phase 3 when the vehicle has a
  // vehicle_plate_changes row with status='pending'.
  const pc = v.pendingPlateChange
  const showApprovePlateChange = isUnderReview && !!pc && canApproveVehicles && !isReadOnly
  const showDeclinePlateChange = isUnderReview && !!pc && !isReadOnly
  // Slice 5 — deactivate/reactivate. Both permit-granting.
  //
  // Slice 5's original lock (superseded 2026-08-05): "Deactivate is
  // subtractive, so role-only; Reactivate is additive, so
  // permit-gated." Reversed because the framing had risk backwards —
  // deactivating a plate is the action that gets a car towed
  // (subtractive removes protection → wrongful tow), while approving
  // grants a permit whose worst case is an unauthorized car parking.
  // Treating the subtractive action as needing LESS authority
  // inverted the actual harm. Second reason: the old gate let a
  // manager take an action they could not undo — deactivate without
  // approve authority, then no way to reactivate.
  //
  // ✅ Server-side gate now enforced (Task 3 Commit 3, 2026-08-06).
  // deactivateVehicleWrite routes through deactivate_vehicle DEFINER
  // RPC (migrations/20260806_deactivate_vehicle_rpc.sql) which checks
  // user_roles.can_approve_vehicles for managers. A crafted request
  // from a read-only manager is rejected with 'authority_not_granted'.
  // This client-side gate is now belt (fast-fail before round-trip)
  // rather than the load-bearing enforcement.
  const showDeactivate = isActive && canApproveVehicles && !isReadOnly
  const showReactivate = isDeactivated && canApproveVehicles && !isReadOnly
  return (
    <div style={{
      border: `1px solid ${C.border}`, borderRadius: '10px', padding: '14px',
      marginBottom: '12px', background: C.panel2,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
        <div>
          <div style={plateChipStyle}>{v.plate}</div>
          <div style={{ color: C.muted, fontSize: '12.5px', marginTop: '7px' }}>
            {ymm}{v.color && ` · ${v.color}`}
          </div>
        </div>
        <span style={{
          fontSize: '11px', fontWeight: 700, padding: '4px 10px', borderRadius: '20px',
          color: stat.color, background: stat.bg, border: `1px solid ${stat.border}`, whiteSpace: 'nowrap',
        }}>{stat.text}</span>
      </div>

      {/* Piece 1 — physical parking tag. Mounted HERE, in PmResidentCrm,
          because this is the LIVE manager surface: manager/page.tsx
          renders this component under PM_CRM_ENABLED (true), and the
          legacy residents/vehicles blocks behind !PM_CRM_ENABLED never
          render. The first version of this mount went into the legacy
          block and was invisible — the same dead-branch trap the CA
          file documents, which is now gated for both flags. */}
      <ParkingTagField
        vehicleId={Number(v.id)}
        plate={String(v.plate ?? '')}
        propertyName={propertyName}
        tagsEnabled={parkingTagsEnabled}
        canManage={!isReadOnly}
      />
      {/* Task 3 Commit 3 (2026-08-06) — deactivation panel on
          vehicles. Gated on vehicleDisplayStatus (isDeactivated), NOT
          raw v.is_active — pending vehicles are ALSO is_active=false,
          same trap that shipped the red DEACTIVATED banner onto
          pending residents in Commit 2 (6269fdf fix). Panel renders
          only for truly-deactivated vehicles.

          🔴 INTERNAL-ONLY. deactivation_note MUST NOT appear on the
          resident portal (v.manager_note is rendered there at
          resident/page.tsx:1391-1394 for pending/declined; do NOT
          conflate). Not shown in CSV export. residents-export.ts
          type-level Pick already excludes the fields. */}
      {isDeactivated && (v.deactivation_reason || v.deactivated_at) && (
        <div style={{
          marginTop: '12px', padding: '10px 12px',
          background: 'rgba(139,145,158,0.10)', border: `1px solid ${C.border2}`,
          borderRadius: '8px',
        }}>
          <div style={{ fontSize: '11px', color: C.faint, textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700, marginBottom: '4px' }}>
            Deactivated
          </div>
          <div style={{ fontSize: '12.5px', color: C.text, lineHeight: '1.5' }}>
            {v.deactivation_reason
              ? (vehicleReasonLabelForDisplay(v.deactivation_reason) ?? `code: ${v.deactivation_reason}`)
              : <span style={{ color: C.faint }}>No reason recorded.</span>}
            {v.deactivated_at && (
              <span style={{ color: C.muted }}>
                {' '} · {formatDateLong(v.deactivated_at)}
              </span>
            )}
            {v.deactivated_by && (
              <span style={{ color: C.muted }}>
                {' '} · by {v.deactivated_by}
              </span>
            )}
          </div>
          {v.deactivation_note && (
            <div style={{ fontSize: '12px', color: C.muted, marginTop: '5px', fontStyle: 'italic', lineHeight: '1.5' }}>
              &ldquo;{v.deactivation_note}&rdquo;
            </div>
          )}
        </div>
      )}
      {/* 2026-08-04 unit-occupancy context — NEUTRAL, ALWAYS SHOWN,
          NEVER colored. Per Mateo lock 2026-08-04 the vehicle-approval
          affordance always gets the context line (whether or not the
          unit is occupied by other residents) because there's no per-
          unit vehicle ceiling to color-code against. Reads the same
          batch payload the badge/panel do. Fail-quiet: renders nothing
          when unitOccupancy is null OR the unit is absent. Does NOT
          exclude the vehicle's own resident_email from the count —
          this is a decision surface for a plate, not for a person, so
          the reader wants the full unit picture. */}
      {(() => {
        const occ = getUnitOccupancy(unitOccupancy, v.unit)
        if (!occ) return null
        return (
          <div style={{
            marginTop: '10px', fontSize: '12px', color: C.muted, lineHeight: '1.4',
          }}>
            Unit {v.unit} — {occ.total_active_plates} authorized plate{occ.total_active_plates === 1 ? '' : 's'} across {occ.total_active_residents} active resident{occ.total_active_residents === 1 ? '' : 's'}
          </div>
        )
      })()}
      {/* ── 2026-10-07 — DUPLICATE BADGE ─────────────────────────────
          Sits ABOVE the buttons, because its whole purpose is to be read
          before one is pressed. Approving this row raises 23505 on
          vehicles_plate_norm_uniq; the manager used to find that out by
          clicking and watching the button hang.

          The two wordings differ because the next action differs: a
          re-submission is a duplicate to clear, a different household is
          a decision the office has to make. Same split as
          plateClashMessage, which the post-click dialog uses. */}
      {duplicateOf && (
        <div style={{
          marginTop: '10px', padding: '9px 11px', borderRadius: '8px',
          background: duplicateOf.sameResident ? 'rgba(201,162,39,0.10)' : 'rgba(239,68,68,0.10)',
          border: `1px solid ${duplicateOf.sameResident ? 'rgba(201,162,39,0.40)' : 'rgba(239,68,68,0.40)'}`,
        }}>
          <div style={{
            fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em',
            color: duplicateOf.sameResident ? '#C9A227' : '#f87171', marginBottom: '3px',
          }}>
            Duplicate of active vehicle
          </div>
          <div style={{ fontSize: '12px', color: C.muted, lineHeight: 1.45 }}>
            {duplicateOf.sameResident
              ? `Already approved for this resident at Unit ${duplicateOf.existingUnit?.trim() || '—'}. Approving will fail; clear this request instead.`
              : `Already active at Unit ${duplicateOf.existingUnit?.trim() || '—'} (${duplicateOf.existingResidentEmail || 'another resident'}). Deactivate that record first if the vehicle moved.`}
          </div>
        </div>
      )}
      {(showApprove || showDecline) && (
        <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
          {showApprove && (
            <button onClick={() => onApproveVehicle(v.id)}
              disabled={decisionBusy !== null}
              style={{
              flex: 1, padding: '8px', background: C.greenSoft, color: C.green,
              border: `1px solid ${C.greenLine}`, borderRadius: '6px',
              cursor: decisionBusy !== null ? 'wait' : 'pointer',
              opacity: decisionBusy !== null ? 0.55 : 1,
              fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
            }}>{decisionBusy === 'approve' ? 'Approving…' : 'Approve'}</button>
          )}
          {showDecline && (
            <button onClick={() => onDeclineVehicle(v.id)}
              disabled={decisionBusy !== null}
              style={{
              flex: showApprove ? 1 : undefined, padding: '8px 14px', background: C.redSoft, color: C.red,
              border: `1px solid ${C.redLine}`, borderRadius: '6px',
              cursor: decisionBusy !== null ? 'wait' : 'pointer',
              opacity: decisionBusy !== null ? 0.55 : 1,
              fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
            }}>{decisionBusy === 'decline' ? 'Declining…' : 'Decline'}</button>
          )}
        </div>
      )}
      {/* Slice 4 — Do-Not-Tow banner + old→new plates + Approve new/Keep current.
          Renders only when the vehicle is under_review AND a pendingPlateChange
          row is attached. The old plate stays enforce-valid until the PM decides
          (both DB invariant + driver plate lookup honor this). */}
      {isUnderReview && pc && (
        <>
          <div style={{
            marginTop: '12px', background: C.amberSoft, border: `1px solid ${C.amberLine}`,
            borderRadius: '8px', padding: '10px 12px', fontSize: '12.5px', display: 'flex',
            gap: '9px', alignItems: 'flex-start',
          }}>
            <span style={{ color: C.amber, fontSize: '15px', marginTop: '1px' }}>⚠</span>
            <div>
              <b style={{ color: C.amber }}>Do not tow — plate change under review.</b>{' '}
              <span style={{ color: C.text }}>
                The prior plate stays valid until you decide. Old → new:
              </span>
              <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div style={{ ...plateChipStyle, opacity: 0.55, textDecoration: 'line-through', fontSize: '13px' }}>{pc.old_plate}</div>
                <span style={{ color: C.amber, fontWeight: 800, fontSize: '18px' }}>→</span>
                <div style={{ ...plateChipStyle, fontSize: '13px' }}>{pc.new_plate}</div>
                <span style={{ color: C.faint, fontSize: '11px' }}>
                  submitted {formatDate(pc.submitted_at)}
                </span>
              </div>
            </div>
          </div>
          {(showApprovePlateChange || showDeclinePlateChange) && (
            <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
              {showApprovePlateChange && (
                <button onClick={() => onApprovePlateChange(pc.id)} title="Substitutes the new plate on this vehicle. No permit charge — substitution, not a new permit." style={{
                  flex: 1, padding: '8px', background: C.greenSoft, color: C.green,
                  border: `1px solid ${C.greenLine}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Approve new plate</button>
              )}
              {showDeclinePlateChange && (
                <button onClick={() => onDeclinePlateChange(pc.id)} style={{
                  flex: showApprovePlateChange ? 1 : undefined, padding: '8px 14px', background: C.redSoft, color: C.red,
                  border: `1px solid ${C.redLine}`, borderRadius: '6px',
                  cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
                }}>Keep current plate</button>
              )}
            </div>
          )}
        </>
      )}
      {/* Slice 5 — Deactivate button on active vehicles + Reactivate
          button on deactivated. Deactivate role-only (removing protection
          isn't granting). Reactivate routes through approve_vehicle
          (permit-granting → can_approve_vehicles gate). */}
      {/* Slice 6 — Edit affordance (cosmetic fields only). Plate is
          intentionally EXCLUDED from the form (rendered read-only on
          the plate chip above). To change plate on an approved vehicle,
          resident submits via the plate-change flow (Slice 4). */}
      {showEdit && !editing && (
        <button onClick={startEdit} title="Edit cosmetic fields (color, make, model, year, state). Plate is not editable here — changes route through the resident's plate-change request." style={{
          marginTop: '12px', width: '100%', padding: '8px', background: 'transparent', color: C.gold,
          border: `1px solid ${C.goldLine}`, borderRadius: '6px',
          cursor: 'pointer', fontSize: '11.5px', fontWeight: 700, fontFamily: 'inherit',
        }}>Edit</button>
      )}
      {editing && (
        <div style={{
          marginTop: '12px', padding: '12px', background: C.panel, border: `1px solid ${C.goldLine}`, borderRadius: '8px',
        }}>
          <div style={{ fontSize: '11px', color: C.gold, textTransform: 'uppercase', letterSpacing: '.5px', fontWeight: 700, marginBottom: '8px' }}>Edit cosmetic fields</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <EditField label="Color" value={edit.color ?? ''} onChange={(v) => setEdit(e => ({ ...e, color: v }))} />
            <EditField label="Year" value={edit.year ?? ''} onChange={(v) => setEdit(e => ({ ...e, year: v }))} placeholder="e.g. 2020" />
            <EditField label="Make" value={edit.make ?? ''} onChange={(v) => setEdit(e => ({ ...e, make: v }))} />
            <EditField label="Model" value={edit.model ?? ''} onChange={(v) => setEdit(e => ({ ...e, model: v }))} />
            <EditField label="State" value={edit.state ?? ''} onChange={(v) => setEdit(e => ({ ...e, state: v }))} placeholder="e.g. TX" />
          </div>
          <div style={{ fontSize: '10.5px', color: C.faint, fontStyle: 'italic', marginTop: '8px' }}>
            Plate change? The resident submits it from their portal — routes through re-approval.
          </div>
          <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
            <button onClick={saveEdit} style={{
              flex: 1, padding: '7px', background: C.greenSoft, color: C.green,
              border: `1px solid ${C.greenLine}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
            }}>Save</button>
            <button onClick={cancelEdit} style={{
              flex: 1, padding: '7px', background: 'transparent', color: C.muted,
              border: `1px solid ${C.border2}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
            }}>Cancel</button>
          </div>
        </div>
      )}
      {showDeactivate && !editing && (
        <button onClick={() => onDeactivateVehicle(v)} title="Drops the plate out of the approved / do-not-tow set. Record is kept — you can Reactivate later (routes through approval)." style={{
          marginTop: '12px', width: '100%', padding: '8px', background: 'transparent', color: C.faint,
          border: `1px solid ${C.border2}`, borderRadius: '6px',
          cursor: 'pointer', fontSize: '11.5px', fontWeight: 700, fontFamily: 'inherit',
        }}>Deactivate</button>
      )}
      {showReactivate && (
        <button onClick={() => onReactivateVehicle(v.id)} title="Re-authorize this plate. Routes through the same approval flow used for new vehicles." style={{
          marginTop: '12px', width: '100%', padding: '8px', background: C.greenSoft, color: C.green,
          border: `1px solid ${C.greenLine}`, borderRadius: '6px',
          cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
        }}>Reactivate</button>
      )}
    </div>
  )
}

function SpacesPane({ resident, isReadOnly, availableSpaces, onReleaseSpace, onAssignSpaceRequest, onDeclineSpaceRequest }: {
  resident: CrmResident
  isReadOnly: boolean
  availableSpaces: Array<Pick<CrmSpace, 'id' | 'label' | 'type'>>
  onReleaseSpace: (spaceId: number, residentEmail: string) => Promise<void>
  onAssignSpaceRequest: (requestId: number, spaceId: number) => Promise<void>
  onDeclineSpaceRequest: (requestId: number) => Promise<void>
}) {
  const hasSpaces = resident.assignedSpaces.length > 0
  return (
    <>
      <div style={{
        fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.6px',
        color: C.faint, margin: '2px 0 10px', fontWeight: 700,
      }}>Assigned space(s)</div>
      {!hasSpaces && (
        <div style={{ color: C.faint, fontSize: '12.5px', marginBottom: '12px' }}>No space assigned.</div>
      )}
      {resident.assignedSpaces.map(s => (
        <SpaceCard
          key={s.id} s={s}
          residentEmail={resident.email}
          isReadOnly={isReadOnly}
          onReleaseSpace={onReleaseSpace}
        />
      ))}
      {resident.spaceRequest && (
        <SpaceRequestCard
          req={resident.spaceRequest}
          isReadOnly={isReadOnly}
          availableSpaces={availableSpaces}
          onAssignSpaceRequest={onAssignSpaceRequest}
          onDeclineSpaceRequest={onDeclineSpaceRequest}
        />
      )}
    </>
  )
}

function SpaceCard({ s, residentEmail, isReadOnly, onReleaseSpace }: {
  s: CrmResidentSpace
  residentEmail: string
  isReadOnly: boolean
  onReleaseSpace: (spaceId: number, residentEmail: string) => Promise<void>
}) {
  const roommateCount = s.roommateCount
  return (
    <div style={{
      border: `1px solid ${C.border}`, borderRadius: '10px', padding: '14px',
      marginBottom: '12px', background: C.panel2,
    }}>
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', gap: '8px', flexWrap: 'wrap',
      }}>
        <div style={{ fontWeight: 600, fontSize: '13.5px', color: C.text }}>
          Space {s.label}{' '}
          <span style={{
            fontSize: '10.5px', fontWeight: 700, padding: '3px 9px', borderRadius: '20px', marginLeft: '4px',
            color: C.green, background: C.greenSoft, border: `1px solid ${C.greenLine}`,
          }}>Assigned</span>
          {s.type && (
            <span style={{ color: C.faint, fontSize: '11px', marginLeft: '8px' }}>· {s.type}</span>
          )}
          {/* 2026-08-19 designated-vehicle Commit 3 — display-only chip.
              Reference data; enforcement unaffected. Same styling as
              the spaces-list-row chip for consistency across surfaces. */}
          {s.designated_vehicle_plate && (
            <span title="Designated vehicle (for your records — does not affect enforcement)" style={{
              marginLeft: '8px', fontSize: '10.5px', padding: '2px 7px', borderRadius: '20px',
              background: '#1a1400', color: C.gold, border: `1px solid ${C.goldLine}`,
              fontFamily: 'Courier New', fontWeight: 700,
            }}>
              ★ {s.designated_vehicle_plate}
            </span>
          )}
        </div>
        {!isReadOnly && (
          <button onClick={() => onReleaseSpace(s.id, residentEmail)} title="Frees this resident's tie for reassignment. Co-residents (if any) retain their tie." style={{
            padding: '6px 12px', background: C.redSoft, color: C.red,
            border: `1px solid ${C.redLine}`, borderRadius: '6px',
            cursor: 'pointer', fontSize: '11px', fontWeight: 700, fontFamily: 'inherit',
          }}>Release</button>
        )}
      </div>
      <div style={{
        fontSize: '10.5px', textTransform: 'uppercase', letterSpacing: '.6px',
        color: C.faint, margin: '2px 0 8px', fontWeight: 700,
      }}>
        Plates authorized on this space
        {roommateCount > 0 && <span style={{ color: C.blue, textTransform: 'none', letterSpacing: 'normal', marginLeft: '6px', fontWeight: 600 }}>· shared with {roommateCount} other</span>}
      </div>
      {s.authorizedPlates.length === 0 ? (
        <div style={{ color: C.faint, fontSize: '12px' }}>No approved plates authorized on this space yet.</div>
      ) : s.authorizedPlates.map((p, i) => (
        <div key={i} style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          padding: '6px 0', borderTop: i === 0 ? 'none' : `1px solid ${C.border}`,
        }}>
          <span style={{ fontSize: '12.5px' }}>
            <span style={{ fontFamily: 'Courier New', color: C.text, fontWeight: 600 }}>{p.plate}</span>
            <span style={{ color: C.muted }}> · {p.owner_name || p.owner_email}</span>
            {!p.isThisResident && p.owner_unit && (
              <span style={{ color: C.faint }}> · Unit {p.owner_unit}</span>
            )}
            {p.plateChangeUnderReview && (
              <span style={{ color: C.amber }}> · plate change under review</span>
            )}
          </span>
          <span style={{
            fontSize: '10.5px', fontWeight: 700, padding: '3px 9px', borderRadius: '20px', flex: 'none', whiteSpace: 'nowrap',
            color: p.isThisResident ? C.green : C.blue,
            background: p.isThisResident ? C.greenSoft : C.blueSoft,
          }}>{p.isThisResident ? 'this resident' : 'roommate'}</span>
        </div>
      ))}
    </div>
  )
}

function SpaceRequestCard({ req, isReadOnly, availableSpaces, onAssignSpaceRequest, onDeclineSpaceRequest }: {
  req: NonNullable<CrmResident['spaceRequest']>
  isReadOnly: boolean
  availableSpaces: Array<{ id: number; label: string; type: string | null }>
  onAssignSpaceRequest: (requestId: number, spaceId: number) => Promise<void>
  onDeclineSpaceRequest: (requestId: number) => Promise<void>
}) {
  const [pickedSpaceId, setPickedSpaceId] = useState<string>('')
  const canDecline = !isReadOnly
  const canAssign = !isReadOnly && availableSpaces.length > 0 && pickedSpaceId !== ''
  return (
    <div style={{
      border: `1px solid ${C.goldLine}`, borderRadius: '10px', padding: '12px 14px',
      marginBottom: '10px', background: C.goldSoft,
    }}>
      <div style={{ fontWeight: 600, fontSize: '13.5px', color: C.text }}>
        Space request from resident
      </div>
      <div style={{ color: C.muted, fontSize: '12px', marginTop: '2px' }}>
        Requested {formatDate(req.requested_at)} · awaiting decision
      </div>
      {req.note && (
        <div style={{ color: C.muted, fontSize: '12px', marginTop: '6px', fontStyle: 'italic' }}>
          "{req.note}"
        </div>
      )}
      {!isReadOnly && (
        <>
          {availableSpaces.length > 0 ? (
            <div style={{ marginTop: '10px' }}>
              <label style={{ color: C.faint, fontSize: '10.5px', textTransform: 'uppercase', letterSpacing: '.6px', fontWeight: 700 }}>Pick a space to assign</label>
              <select value={pickedSpaceId} onChange={e => setPickedSpaceId(e.target.value)} style={{
                width: '100%', background: C.panel2, border: `1px solid ${C.border2}`, borderRadius: '8px',
                padding: '8px 10px', color: C.text, fontSize: '13px', fontFamily: 'inherit', marginTop: '4px',
              }}>
                <option value=''>— Select an available space —</option>
                {availableSpaces.map(s => (
                  <option key={s.id} value={String(s.id)}>{s.label}{s.type ? ` (${s.type})` : ''}</option>
                ))}
              </select>
            </div>
          ) : (
            <div style={{ color: C.faint, fontSize: '12px', marginTop: '10px', fontStyle: 'italic' }}>
              No available spaces at this property. Generate more via the Spaces tab or decline this request.
            </div>
          )}
        </>
      )}
      {(canAssign || canDecline) && (
        <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
          {canAssign && (
            <button onClick={() => onAssignSpaceRequest(req.id, parseInt(pickedSpaceId, 10))} style={{
              padding: '7px 12px', background: C.greenSoft, color: C.green,
              border: `1px solid ${C.greenLine}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
            }}>Assign space</button>
          )}
          {canDecline && (
            <button onClick={() => onDeclineSpaceRequest(req.id)} style={{
              padding: '7px 12px', background: C.redSoft, color: C.red,
              border: `1px solid ${C.redLine}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '12px', fontWeight: 700, fontFamily: 'inherit',
            }}>Decline</button>
          )}
        </div>
      )}
    </div>
  )
}

function GuestsPane({ resident, isReadOnly, onApproveGuestAuthRequest, onDeclineGuestAuthRequest }: {
  resident: CrmResident
  isReadOnly: boolean
  onApproveGuestAuthRequest: (id: number, dates?: { start_date?: string; end_date?: string }) => Promise<void>
  onDeclineGuestAuthRequest: (id: number, reason: string) => Promise<void>
}) {
  const pending = resident.pendingGuestRequests
  const active = resident.guests
  if (pending.length === 0 && active.length === 0) {
    return (
      <div style={{ padding: '44px 20px', textAlign: 'center', color: C.faint }}>
        <div style={{ fontSize: '15px', color: C.muted, marginBottom: '5px' }}>No authorized guests</div>
        Guests this resident authorizes will appear here.
      </div>
    )
  }
  return (
    <>
      {/* RT-4 — pending requests block. Approve/Decline gated on !isReadOnly.
          NOT gated on canApproveVehicles — a guest is not a billed permit
          and fires zero meter, so the standing "permission gate for
          permit-granting" rule doesn't apply. */}
      {pending.length > 0 && (
        <div style={{ marginBottom: '14px' }}>
          <div style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px',
            color: C.amber, fontWeight: 700, marginBottom: '8px' }}>
            Pending PM approval ({pending.length})
          </div>
          {pending.map(g => (
            <PendingGuestCard
              key={g.id}
              guest={g}
              isReadOnly={isReadOnly}
              onApprove={(dates) => onApproveGuestAuthRequest(g.id, dates)}
              onDecline={(reason) => onDeclineGuestAuthRequest(g.id, reason)}
            />
          ))}
        </div>
      )}
      {active.length > 0 && (
        <div>
          {pending.length > 0 && (
            <div style={{ fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.5px',
              color: C.muted, fontWeight: 700, marginBottom: '8px' }}>
              Approved ({active.length})
            </div>
          )}
          {active.map((g, i) => (
            <div key={i} style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px',
              padding: '12px 14px', border: `1px solid ${C.border}`, borderRadius: '10px',
              marginBottom: '10px', background: C.panel2,
            }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '13.5px', color: C.text }}>
                  {(g as any).guest_name || (g as any).name || '(unnamed)'}
                </div>
                <div style={{ color: C.muted, fontSize: '12px', marginTop: '2px' }}>
                  <span style={{ fontFamily: 'Courier New' }}>{(g as any).plate || '—'}</span>
                  {(g as any).start_date && (g as any).end_date && (
                    <> · {(g as any).start_date} – {(g as any).end_date}</>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function PendingGuestCard({ guest, isReadOnly, onApprove, onDecline }: {
  guest: any
  isReadOnly: boolean
  onApprove: (dates?: { start_date?: string; end_date?: string }) => Promise<void>
  onDecline: (reason: string) => Promise<void>
}) {
  const [showAdjust, setShowAdjust] = useState(false)
  const [start, setStart] = useState(guest.start_date ?? '')
  const [end, setEnd] = useState(guest.end_date ?? '')
  const [declineReason, setDeclineReason] = useState<string | null>(null)
  const submitApprove = async () => {
    const dates = (showAdjust && (start !== guest.start_date || end !== guest.end_date))
      ? { start_date: start, end_date: end }
      : undefined
    await onApprove(dates)
  }
  return (
    <div style={{
      border: `1px solid ${C.amberLine}`, background: C.amberSoft, borderRadius: '10px',
      padding: '12px 14px', marginBottom: '10px',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: '13.5px', color: C.text }}>
            {guest.guest_name || '(unnamed)'}
          </div>
          <div style={{ color: C.muted, fontSize: '12px', marginTop: '2px' }}>
            <span style={{ ...plateChipStyle, fontSize: '13px', padding: '2px 8px' }}>{guest.plate || '—'}</span>
            {guest.state && <span style={{ marginLeft: '6px' }}>· {guest.state}</span>}
          </div>
          <div style={{ color: C.muted, fontSize: '12px', marginTop: '4px' }}>
            Requested: <b style={{ color: C.text }}>{guest.start_date}</b> – <b style={{ color: C.text }}>{guest.end_date}</b>
          </div>
        </div>
        {!isReadOnly && declineReason === null && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <button onClick={submitApprove} style={{
              padding: '6px 12px', background: C.greenSoft, color: C.green,
              border: `1px solid ${C.greenLine}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '11.5px', fontWeight: 700, fontFamily: 'inherit',
            }}>Approve</button>
            <button onClick={() => setShowAdjust(v => !v)} style={{
              padding: '6px 10px', background: 'transparent', color: C.muted,
              border: `1px solid ${C.border2}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '11.5px', fontFamily: 'inherit',
            }}>{showAdjust ? 'Hide adjust' : 'Adjust dates'}</button>
            <button onClick={() => setDeclineReason('')} style={{
              padding: '6px 12px', background: C.redSoft, color: C.red,
              border: `1px solid ${C.redLine}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '11.5px', fontWeight: 700, fontFamily: 'inherit',
            }}>Decline</button>
          </div>
        )}
      </div>
      {showAdjust && declineReason === null && (
        <div style={{ marginTop: '10px', display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <EditField label="Start date" value={start} onChange={setStart} placeholder="YYYY-MM-DD" />
          <EditField label="End date" value={end} onChange={setEnd} placeholder="YYYY-MM-DD" />
          <span style={{ color: C.faint, fontSize: '11px' }}>Max 60 days. Server clamps.</span>
        </div>
      )}
      {declineReason !== null && (
        <div style={{ marginTop: '10px' }}>
          <EditField label="Decline reason (optional)" value={declineReason} onChange={setDeclineReason} placeholder="Note visible to resident" />
          <div style={{ display: 'flex', gap: '6px', marginTop: '8px' }}>
            <button onClick={() => onDecline(declineReason)} style={{
              padding: '6px 12px', background: C.redSoft, color: C.red,
              border: `1px solid ${C.redLine}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '11.5px', fontWeight: 700, fontFamily: 'inherit',
            }}>Confirm decline</button>
            <button onClick={() => setDeclineReason(null)} style={{
              padding: '6px 12px', background: 'transparent', color: C.muted,
              border: `1px solid ${C.border2}`, borderRadius: '6px',
              cursor: 'pointer', fontSize: '11.5px', fontFamily: 'inherit',
            }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}

function ActivityPane({ resident }: { resident: CrmResident }) {
  return (
    <div style={{ padding: '20px 0', color: C.faint, fontSize: '13px' }}>
      <div style={{ color: C.muted, marginBottom: '4px' }}>Activity timeline coming in a later slice.</div>
      Will fetch this resident's audit_logs (registration, approvals, plate changes,
      space assign/release, deactivations, edits) — {resident.name}'s recent events.
    </div>
  )
}

function EditField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div>
      <label style={{ display: 'block', fontSize: '10px', color: C.faint, textTransform: 'uppercase', letterSpacing: '.5px', fontWeight: 700, marginBottom: '3px' }}>{label}</label>
      <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
        style={{
          width: '100%', background: C.panel2, border: `1px solid ${C.border2}`,
          borderRadius: '6px', padding: '6px 8px', color: C.text, fontSize: '13px',
          fontFamily: 'inherit', boxSizing: 'border-box',
        }} />
    </div>
  )
}

function Card({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <div style={{ border: `1px solid ${C.border}`, borderRadius: '10px', padding: '14px', background: C.panel2 }}>
      <div style={{
        fontSize: '11px', textTransform: 'uppercase', letterSpacing: '.6px',
        color: C.faint, margin: '2px 0 10px', fontWeight: 700,
      }}>{title}</div>
      {children}
    </div>
  )
}
