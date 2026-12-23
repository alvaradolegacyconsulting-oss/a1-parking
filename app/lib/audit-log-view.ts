// ════════════════════════════════════════════════════════════════════
// audit-log-view — one bounded, honest read for all three audit screens
// ════════════════════════════════════════════════════════════════════
// Dec 23, 2026. /admin, /manager and /company_admin each fetched the
// newest 100–200 audit rows with NO date floor, then filtered that slice
// by a date tab in the render. At 250–520 audit rows a day the slice is
// ~11–15 hours, so "This Week" meant "the newest 100 rows, some of which
// are from this week".
//
// Measured on the case that found it: a search for plate YDB1306 on
// Dec 22 showed only a plate_lookup. Five rows carrying that plate were
// in the table the whole time, written Dec 20 — the vehicle-add trio for
// record 8563 (~970 rows deep) and the violation pair for record 614
// (~1,029 deep). The date tab never saw them; they were never fetched.
//
// 🔴 TRUNCATION IS NOT THE BUG. SILENT truncation is. A screen that
// shows twenty plausible rows and says nothing about its own reach is
// read as "this is what happened", which is how a complete vehicle-add
// trio sitting in the table became "no vehicle add was recorded". Every
// export below exists to make the reach of a read visible to its reader.

import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * 🔴 500, NOT 1,000, and the reason is a gate rather than a taste.
 * `verify:readcap` classifies a `.range()` window of 900 or more as a
 * near-ceiling read and puts it on the debt baseline, which currently
 * stands at 0. 500 is also the house page size (`app/lib/paged-read.ts`)
 * precisely because a full page at 1,000 is ambiguous between "a full
 * page" and "silently capped".
 *
 * The cost is honest and visible: at current volume, one page with
 * visitor-TOS rows hidden reaches about two days back, so the Dec 20
 * rows above sit on page 2. That is what "Load older" is for, and what
 * the coverage line exists to say out loud.
 */
export const AUDIT_PAGE_SIZE = 500

/**
 * Actions hidden by default on the super-admin screen. Measured Dec 23:
 * VISITOR_TOS_ACCEPTED was 103 of the newest 200 rows — 51.5% — all with
 * `user_email = null`. Half the operator's window went to visitor TOS
 * clicks.
 *
 * 🔴 These are excluded IN THE QUERY, never after the fetch. Dropping
 * them client-side would still spend half the page on them and buy no
 * reach at all — the same bug wearing a different hat.
 */
export const AUDIT_NOISY_ACTIONS = ['VISITOR_TOS_ACCEPTED'] as const

export type AuditDateTab = 'today' | 'week' | 'month' | 'all'

export interface AuditRow {
  id?: string
  created_at: string
  user_email?: string | null
  action?: string | null
  table_name?: string | null
  record_id?: string | null
  old_values?: unknown
  new_values?: unknown
  notes?: string | null
}

/**
 * The floor for a date tab, as an ISO string, or null for "all".
 *
 * 🔴 This is now computed ONCE at fetch time and sent to the server,
 * instead of being recomputed in the render and applied to whatever
 * happened to be fetched. That reversal is the whole fix.
 */
export function auditFloorFor(tab: string, now: Date = new Date()): string | null {
  if (tab === 'today') {
    const d = new Date(now); d.setHours(0, 0, 0, 0); return d.toISOString()
  }
  if (tab === 'week') {
    const d = new Date(now); d.setDate(d.getDate() - 7); return d.toISOString()
  }
  if (tab === 'month') {
    const d = new Date(now); d.setMonth(d.getMonth() - 1); return d.toISOString()
  }
  return null
}

/** Human wording for the floor, for the coverage line. */
export function auditFloorLabel(tab: string): string {
  if (tab === 'today') return 'today'
  if (tab === 'week') return 'the last 7 days'
  if (tab === 'month') return 'the last month'
  return 'the beginning'
}

/**
 * Does this row match the search box?
 *
 * 🔴 ONE function, imported by all three screens and by the gate. Not
 * three copies, and emphatically not re-implemented inside the gate —
 * a validator that does not run the same predicate as the render is a
 * named failure in this project, and this is exactly the shape that
 * produces it.
 *
 * `record_id` and `notes` are new here. Jose searched for "record 8563"
 * and for a plate; `record_id` carries the first and `notes` carries the
 * second in plain text on two of the five rows in the founding case.
 * `old_values` is included for symmetry with `new_values` — a search box
 * that reads one half of a diff is a trap.
 */
export function matchesAuditSearch(log: AuditRow, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const hay = (v: unknown): string => {
    if (v === null || v === undefined) return ''
    if (typeof v === 'string') return v
    try { return JSON.stringify(v) } catch { return '' }
  }
  return (
    hay(log.user_email).toLowerCase().includes(q) ||
    hay(log.action).toLowerCase().includes(q) ||
    hay(log.table_name).toLowerCase().includes(q) ||
    hay(log.record_id).toLowerCase().includes(q) ||
    hay(log.notes).toLowerCase().includes(q) ||
    hay(log.new_values).toLowerCase().includes(q) ||
    hay(log.old_values).toLowerCase().includes(q)
  )
}

export interface AuditPageResult {
  rows: AuditRow[]
  /** True when this page came back short — the range is exhausted. */
  exhausted: boolean
  /**
   * 🔴 The third outcome. A read error is not an empty result. The
   * caller must render "could not load", never "nothing happened".
   */
  error: string | null
}

export interface FetchAuditPageOptions {
  /** ISO floor from `auditFloorFor`, or null for no floor. */
  floor: string | null
  /**
   * 🔴 ISO ceiling, PINNED when the view was opened or its filters
   * changed. Offset paging without a fixed ceiling is not paging: a row
   * arriving between page 1 and page 2 shifts every offset down one, so
   * the next page repeats a row and skips another. Re-pin on refresh,
   * never mid-scroll.
   */
  ceiling: string
  /** Rows already loaded; the offset of the next page. */
  offset: number
  /** Actions to exclude in the query. */
  excludeActions?: readonly string[]
}

export async function fetchAuditPage(
  db: SupabaseClient,
  { floor, ceiling, offset, excludeActions = [] }: FetchAuditPageOptions,
): Promise<AuditPageResult> {
  let q = db.from('audit_logs').select('*').lte('created_at', ceiling)
  if (floor) q = q.gte('created_at', floor)
  // One `.neq` per action. `.not('action','in',...)` needs its own
  // quoting rules and buys nothing while this list holds one entry.
  for (const a of excludeActions) q = q.neq('action', a)

  // 🔴 TWO SORT KEYS, ALWAYS. `created_at` ties, and a tie is not
  // hypothetical here: two of the five rows in the founding case share
  // 2026-12-20T21:51:06.238078+00:00 to the microsecond. With one key
  // the server may order tied rows differently between two requests, so
  // offset paging drops one and repeats another across the page edge.
  // `id` breaks the tie deterministically. (This is also why keyset
  // paging on `created_at` alone was rejected: a `lt` cursor skips the
  // tied sibling outright.)
  const { data, error } = await q
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + AUDIT_PAGE_SIZE - 1)

  if (error) return { rows: [], exhausted: false, error: error.message }
  const rows = (data ?? []) as AuditRow[]
  return { rows, exhausted: rows.length < AUDIT_PAGE_SIZE, error: null }
}

/**
 * How many rows of one action sit in a window — for the "N hidden"
 * count beside the show/hide switch.
 *
 * 🔴 A switch that hides rows without saying how many is just another
 * silent filter. `head: true` returns metadata only; no row data crosses
 * the wire.
 *
 * Returns null when the count could not be taken, which the caller must
 * render as unknown rather than as zero.
 */
export async function countAuditAction(
  db: SupabaseClient,
  action: string,
  from: string | null,
  to: string,
): Promise<number | null> {
  let q = db.from('audit_logs').select('id', { count: 'exact', head: true })
    .eq('action', action).lte('created_at', to)
  if (from) q = q.gte('created_at', from)
  const { count, error } = await q
  if (error) return null
  return count ?? 0
}

/**
 * The line above the list. Separates "this is everything in the range"
 * from "this is as far back as I have looked".
 *
 * 🔴 It reports what was FETCHED, never what survived the client-side
 * property or company filter. On the manager and CA screens those run
 * after the fetch, so "back to Dec 20" plus an empty list is an honest
 * pair: the range was covered, nothing in it matched. Merging the two
 * statements is how the screen starts lying again.
 */
export function auditCoverageLine(
  tab: string, exhausted: boolean, oldestFetched: string | null, fetchedCount: number,
): string {
  if (fetchedCount === 0) return ''
  if (exhausted) return `Showing all entries since ${auditFloorLabel(tab)}.`
  const d = oldestFetched ? new Date(oldestFetched) : null
  const when = d
    ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'an unknown point'
  return `Showing ${fetchedCount} entries back to ${when}. Older entries are not loaded yet.`
}

/**
 * What to say when nothing is on screen. Four outcomes, not two.
 *
 * 🔴 The searching-and-capped case is the one that matters, and it is
 * Jose's wording: the search box only ever sees rows already loaded, so
 * "no results" is a claim the screen cannot support while older entries
 * remain unread.
 */
export function auditEmptyMessage(opts: {
  tab: string
  search: string
  exhausted: boolean
  fetchedCount: number
  oldestFetched: string | null
}): string {
  const { tab, search, exhausted, fetchedCount, oldestFetched } = opts
  const when = oldestFetched
    ? new Date(oldestFetched).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null

  if (search.trim()) {
    if (!exhausted && when) {
      return `No match in entries back to ${when}. Load older to keep looking.`
    }
    return `No match in any entry since ${auditFloorLabel(tab)}.`
  }
  if (fetchedCount === 0) return `No entries recorded since ${auditFloorLabel(tab)}.`
  // Rows were fetched but a client-side scope filter removed them all.
  return 'No entries match the current filters.'
}
