// ══════════════════════════════════════════════════════════════════════
// format-time — single source of truth for user-visible timestamps
// ══════════════════════════════════════════════════════════════════════
//
// Motivation (Mateo diagnostic 2026-08-03):
//
// Same tow, two surfaces, five hours apart at Green Acres. The two
// hosted tow-ticket pages (`/ticket/pm/[id]`, `/ticket/view/[token]`)
// are async server components rendering on Vercel Node — runtime
// timezone UTC. The rest of the app renders client-side in the
// browser — runtime timezone whatever the user is in. Same
// `.toLocaleString()` call, different runtime, five-hour delta in
// summer, six in winter. On a Chapter 2308 record a timestamp that
// reads differently depending on who opens it is an evidentiary
// problem.
//
// The fix (Mateo lock 2026-08-03):
//   1. Pin the timezone explicitly on every user-visible render
//   2. Print the zone abbreviation so the reader knows what they're
//      looking at (`CDT` in summer, `CST` in winter — from the same
//      formatter, so label can never disagree with the value it
//      labels)
//   3. Centralize both in a helper so the next surface can't drift
//      the way three call sites did to produce this incident
//
// Locale is pinned deliberately. A bare .toLocaleString() also
// inherits the runtime LOCALE, so a server render can differ from a
// browser render in date ORDER as well as in zone. Both defaults are
// the bug.
//
// ── PROPERTY_TIME_ZONE — Texas-only today ────────────────────────────
//
// Texas is MOSTLY Central. El Paso and Hudspeth counties are Mountain
// Time. B3 confirmed no `time_zone` column exists on `properties` or
// `companies` today. When a property in one of those counties onboards,
// this constant becomes the default for a per-property column, and one
// file changes. Not built now — Mateo lock.

export const PROPERTY_TIME_ZONE = 'America/Chicago'

/**
 * Full timestamp (date + time + zone abbreviation).
 *
 * Renders: "8/2/2026, 7:11:48 PM CDT"
 *
 * `null` / `undefined` / invalid dates render as em-dash rather than
 * "Invalid Date" or a crash. Empty visitor_pass rows, un-issued
 * ticket rows, and missing snapshot fields all take this path.
 */
export function formatTimestamp(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-US', {
    timeZone: PROPERTY_TIME_ZONE,
    timeZoneName: 'short',
    year:   'numeric',
    month:  'numeric',
    day:    'numeric',
    hour:   'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
}

/**
 * Date-only (no time, no zone label).
 *
 * Renders: "8/2/2026"
 *
 * A UTC instant of `2026-08-03T00:11:48Z` renders as `8/3` on a
 * server default and `8/2` in a Houston browser. Every late-evening
 * tow lands on the wrong calendar day on any date-only surface that
 * ever server-renders. Same root cause as the full-timestamp bug,
 * quieter symptom.
 *
 * NO zone label — a bare date with "CDT" appended reads oddly and
 * there is no time to disambiguate.
 */
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', {
    timeZone: PROPERTY_TIME_ZONE,
  })
}

/**
 * Long date (short month name + day + year).
 *
 * Renders: "Aug 5, 2026"
 *
 * For contexts where the mm/dd/yyyy numeric form reads awkwardly
 * (billing dates, code-expiry notes, "registered on" copy). Same
 * timezone pinning as formatDate; different display shape.
 */
export function formatDateLong(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('en-US', {
    timeZone: PROPERTY_TIME_ZONE,
    year:  'numeric',
    month: 'short',
    day:   'numeric',
  })
}

/**
 * Short date + time, no zone label.
 *
 * Renders: "Dec 20, 2:14 PM"
 *
 * The shape the observed/recorded pair is written in. No zone
 * abbreviation: the pair always appears as two halves of ONE line, and
 * repeating "CST" twice in it reads as noise. Where the zone matters on
 * its own — a single authoritative timestamp on a legal record — use
 * formatTimestamp, which still carries it.
 */
export function formatDateTimeShort(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-US', {
    timeZone: PROPERTY_TIME_ZONE,
    month:  'short',
    day:    'numeric',
    hour:   'numeric',
    minute: '2-digit',
  })
}

// ══════════════════════════════════════════════════════════════════════
// Observed vs recorded
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20. A violation now carries two times: when the
// driver SAW it (observed_at) and when the row was WRITTEN (created_at).
// The rule is one sentence — the recorded time is never hidden.
//
// Both helpers honour that. They differ only in what they do when the
// two times are the same instant, which is the ordinary case because
// observed_at defaults to now():
//
//   • observedRecordedFull    — always prints both halves when
//     observed_at is present. For the legal surfaces: the printed tow
//     ticket, /ticket/pm, /ticket/view. On a Chapter 2308 record the
//     ABSENCE of an "Observed" label must not be ambiguous between
//     "not captured" and "same as recorded", so those pages say which.
//
//   • observedRecordedCompact — collapses to the recorded half alone
//     when the two agree, for the in-app list cards where a doubled
//     identical timestamp is clutter rather than evidence.
//
// 🔴 A NULL observed_at renders as the recorded time ALONE, never as a
// guess. Every violation written before 2026-12-20 has NULL here, and
// printing the recorded time under an "Observed" label would assert an
// observation that was never captured — which is exactly what
// /ticket/pm did before this change.

/** Two timestamps are "the same instant" within this many ms. */
const SAME_INSTANT_MS = 60_000

function sameInstant(a: string | Date, b: string | Date): boolean {
  const da = new Date(a).getTime()
  const db = new Date(b).getTime()
  if (isNaN(da) || isNaN(db)) return false
  return Math.abs(da - db) < SAME_INSTANT_MS
}

/**
 * Renders: "Observed Dec 20, 2:14 PM · Recorded Dec 20, 2:31 PM"
 *          "Recorded Dec 20, 2:31 PM"            (observed_at NULL)
 *
 * Always prints both halves when observed_at is present, even when the
 * two agree. For legal / motorist-facing records.
 */
export function observedRecordedFull(
  observedAt: string | Date | null | undefined,
  recordedAt: string | Date | null | undefined,
): string {
  const recorded = `Recorded ${formatDateTimeShort(recordedAt)}`
  if (!observedAt) return recorded
  return `Observed ${formatDateTimeShort(observedAt)} · ${recorded}`
}

/**
 * Renders: "Observed Dec 20, 2:14 PM · Recorded Dec 20, 2:31 PM"
 *          "Recorded Dec 20, 2:31 PM"   (observed_at NULL, or equal)
 *
 * For compact list rows. Collapses when the driver observed and
 * recorded in the same breath, which is what the default produces.
 */
export function observedRecordedCompact(
  observedAt: string | Date | null | undefined,
  recordedAt: string | Date | null | undefined,
): string {
  const recorded = `Recorded ${formatDateTimeShort(recordedAt)}`
  if (!observedAt || !recordedAt) return recorded
  if (sameInstant(observedAt, recordedAt)) return recorded
  return `Observed ${formatDateTimeShort(observedAt)} · ${recorded}`
}

/**
 * True when there is an observation time worth showing separately —
 * i.e. the driver moved it off "now". Drives the "Corrected" marker's
 * neighbours and the compact collapse, so the three stay in step.
 */
export function hasDistinctObservedTime(
  observedAt: string | Date | null | undefined,
  recordedAt: string | Date | null | undefined,
): boolean {
  if (!observedAt || !recordedAt) return false
  return !sameInstant(observedAt, recordedAt)
}

/**
 * Time-only (HH:MM AM/PM).
 *
 * Renders: "7:11 PM"
 *
 * For contexts where the date is separately labelled and only the
 * time-of-day matters (Active Passes list, activity feed rows).
 */
export function formatTime(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '—'
  return d.toLocaleTimeString('en-US', {
    timeZone: PROPERTY_TIME_ZONE,
    hour:   'numeric',
    minute: '2-digit',
  })
}
