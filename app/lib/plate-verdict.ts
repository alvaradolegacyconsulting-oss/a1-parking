// ════════════════════════════════════════════════════════════════════
// SHARED PLATE VERDICT — one pick order for every lookup surface
// ════════════════════════════════════════════════════════════════════
//
// 🔴 WHY THIS EXISTS — the Dec 19 2026 wrongful-tow near-miss.
//
// A driver searched 79380DLR at Esperanza @ Queenston. The plate held a
// visitor pass live until 9:06 PM that night. The screen said
// ⚠ PERMIT EXPIRED, offered a red Issue Violation button, and listed the
// live pass as a footnote under "Also on record". A violation was
// issued (#605). The car was authorized the whole time.
//
// Nothing failed to match. Every branch found its row. The driver's
// cascade simply ranked a DEAD vehicle record at position 4 and the
// LIVE visitor pass at position 7, so the corpse won the headline. The
// CA portal had the identical order and was worse: a serial cascade
// with an early return, so it never fetched the pass at all and had no
// footnote to contradict itself with.
//
// The manager path was never affected, and that is the whole argument
// for this file. pm_plate_lookup is one SQL cascade with no catch-all
// inactive branch, so a deactivated vehicle matches nothing and the
// live pass wins. Two hand-written client cascades drifted from it;
// the one SQL implementation did not. So the order moves here, both
// clients consume it, and scripts/verify-plate-verdict.ts asserts it
// still equals the RPC's.
//
// ── THE RULE (Architect, Dec 19 2026) ───────────────────────────────
//
//   Any currently valid authorization wins the headline. Inactive,
//   expired and declined records are HISTORY: shown below the verdict,
//   never as the verdict. "Not authorized" is allowed only when no
//   valid authorization exists.
//
// ── WHAT IS DELIBERATELY *NOT* CHANGED ──────────────────────────────
//
// `pendingVeh` stays AHEAD of `livePass`, matching the RPC. A pending
// registration and a live pass are both protective and neither invites
// a tow, so the choice between them is cosmetic today. Whether a
// granted pass should outrank a pending registration is a real
// question — but it has to be answered for the SQL and the clients
// together, or this file drifts from the RPC again on the very first
// commit after the one that created it. Backlogged, not decided here.

export type VerdictBranch =
  | 'dnt'              // active do_not_tow_plates row
  | 'activeVeh'        // vehicles.is_active = true
  | 'authorizedPlate'  // check_authorized_plate (staff / vendor standing auth)
  | 'pendingVeh'       // vehicles.is_active = false AND status = 'pending'
  | 'pendingPc'        // vehicle_plate_changes.status = 'pending' on the scanned plate
  | 'guestAuth'        // guest_authorizations active today
  | 'livePass'         // visitor_passes is_active AND expires_at > now()
  | 'prohibited'       // active property_plate_prohibitions row

// 🔴 THE ORDER. Mirrors pm_plate_lookup's cascade exactly:
//   do_not_tow → resident → authorized_plate → pending →
//   plate_under_review → guest_authorized → visitor → prohibited →
//   unauthorized
//
// Live protective states first, prohibition below every grant, and
// NOTHING dead anywhere in this list. An inactive or declined vehicle
// row is not a branch here at all — that is the fix, stated
// structurally rather than by a comment asking people to be careful.
//
// verify-plate-verdict.ts fails if this array stops matching the RPC.
export const VERDICT_ORDER: readonly VerdictBranch[] = [
  'dnt',
  'activeVeh',
  'authorizedPlate',
  'pendingVeh',
  'pendingPc',
  'guestAuth',
  'livePass',
  'prohibited',
] as const

// The PlateStatus each branch produces. Keys of PLATE_STATUS_META in
// app/lib/plate-status.ts, which owns the copy and the doNotTow flag.
export const VERDICT_STATUS: Record<VerdictBranch, string> = {
  dnt:             'do_not_tow',
  activeVeh:       'authorized',
  authorizedPlate: 'authorized_plate',
  pendingVeh:      'pending',
  pendingPc:       'plate_under_review',
  guestAuth:       'guest_authorized',
  livePass:        'visitor',
  prohibited:      'prohibited',
}

// What the surfaces render when no branch matched. The driver has
// always called this 'notfound'; the RPC calls it 'unauthorized'. Same
// state, two names, both already in PlateStatus — not unified here
// because renaming a status that reaches an enforcement screen is its
// own change with its own gate.
export const NO_MATCH_STATUS = 'notfound'

// Branch name → the RPC's own name for the same cascade step. The gate
// maps VERDICT_ORDER through this and compares against the cascade the
// RPC documents, so a reorder on either side is caught.
export const RPC_CASCADE_EQUIVALENT: Record<VerdictBranch | 'noMatch', string> = {
  dnt:             'do_not_tow',
  activeVeh:       'resident',
  authorizedPlate: 'authorized_plate',
  pendingVeh:      'pending',
  pendingPc:       'plate_under_review',
  guestAuth:       'guest_authorized',
  livePass:        'visitor',
  prohibited:      'prohibited',
  noMatch:         'unauthorized',
}

export interface Verdict {
  status:       string
  sourceBranch: VerdictBranch | null
}

// The whole decision, in one place, for both surfaces.
//
// Takes only "did this branch find a row" — no row data — so it is
// pure, testable with literals, and cannot be tempted into re-reading
// a field and making a second decision somewhere downstream.
export function pickVerdict(found: Partial<Record<VerdictBranch, boolean>>): Verdict {
  for (const branch of VERDICT_ORDER) {
    if (found[branch]) return { status: VERDICT_STATUS[branch], sourceBranch: branch }
  }
  return { status: NO_MATCH_STATUS, sourceBranch: null }
}

// ── Inactive vehicle rows: history, never a verdict ─────────────────
//
// 🔴 The old code labelled EVERY unrecognised inactive status
// 'expired':
//
//     s === 'pending' ? 'pending' : s === 'declined' ? 'declined' : 'expired'
//
// That else-branch is what put "⚠ PERMIT EXPIRED" on 79380DLR, whose
// row reads status='active', is_active=false. Measured the same day:
// `is_active = false AND status = 'expired'` is ZERO rows across the
// whole table, while 68 rows sit at status='active' and 84 at
// 'declined'. So the headline had never once described a real expired
// permit — it was always the else.
//
// Now: a row whose status we recognise keeps its own word, and anything
// else is reported as what we actually know — the registration is not
// live — instead of inventing a reason.
export type InactiveVehicleHistory = 'vehicle_pending' | 'vehicle_declined' | 'vehicle_expired' | 'vehicle_inactive'

export function inactiveVehicleHistoryType(status: string | null | undefined): InactiveVehicleHistory {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'pending':  return 'vehicle_pending'
    case 'declined': return 'vehicle_declined'
    case 'expired':  return 'vehicle_expired'
    default:         return 'vehicle_inactive'
  }
}
