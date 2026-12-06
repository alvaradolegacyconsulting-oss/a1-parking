// ════════════════════════════════════════════════════════════════════
// residents-read-state — when is an empty resident list suspicious?
// ════════════════════════════════════════════════════════════════════
// 🔴 NO `server-only` HERE: this is imported by the manager page, which
// is a client component. It is pure — values in, a label out, no
// database, no Supabase, no clock — which is what lets a gate execute
// the real decision instead of grepping the page for a condition that
// looks right. Same shape and same reason as import-batch-block.ts.
//
// 🔴 AND IT IS NOT A FAULT-INJECTION SEAM. The standing rule is no such
// seam in production code. Nothing here exists only for tests: this is
// the function fetchResidents calls, with the inputs it has there. A
// gate hands it a tag and a row count and reads the answer back.
//
// ── Why this decision exists at all ─────────────────────────────────
// RLS denials return {data: [], error: null} — they FILTER, they don't
// ERROR (feedback_rls_denials_return_empty_not_error.md). So a property
// -scope drift, a deactivated user_roles row, or the wrong session all
// present as ZERO ROWS WITH NO ERROR. "Empty" therefore cannot be taken
// at face value, and the manager portal says so out loud rather than
// rendering a confident blank list.
//
// ── Why it was wrong, and the correction (2026-12-06) ───────────────
// The original test was "are there zero rows now, where there were rows
// a moment ago." On a property SWITCH that second clause is a fact about
// a DIFFERENT property. Alden at Kingsland (277 residents) → McClendon
// Park Village (visitor-only, genuinely 0) therefore tripped it: the
// manager got a red "your account may have been deactivated" banner, and
// Alden's 277 rows stayed on screen under McClendon's header with live
// Approve / Decline buttons.
//
// Prior rows are evidence when the scope is the SAME and are evidence of
// nothing when it isn't. That — not empty-vs-error — is the discriminator.

/**
 * Which property the residents state belongs to, and how many rows it
 * holds. `null` means it holds no property's rows: first load, or just
 * cleared on a property switch.
 *
 * 🔴 Must be carried in a REF, not derived from `residents.length`.
 * React closures snapshot at render, and the clears on a property switch
 * are batched with the fetch that follows them, so a closure read of the
 * state length reports the PREVIOUS property's count at exactly the
 * moment this decision is made. That read is the Dec 6 bug.
 */
export type ResidentsStateTag = { property: string; rows: number } | null

export type ResidentsReadOutcome =
  /** Take the rows at face value: write them to state. */
  | 'ok'
  /** Zero rows where this same property had rows. Likely RLS/scope
   *  drift — preserve what is on screen and tell the manager. */
  | 'unexpectedly_empty'

/**
 * Property names are compared case-insensitively and trimmed because the
 * query itself matches with `.ilike()`. Comparing raw would read a
 * same-property refetch as a switch on nothing but capitalisation, which
 * would silently retire the suspicious-empty signal — the failure mode
 * that is invisible precisely because it looks like the fix working.
 */
const same = (a: string, b: string) =>
  a.toLowerCase().trim() === b.toLowerCase().trim()

/**
 * @param tag   what the residents state currently holds (ref, not state)
 * @param property       the property this read was issued for
 * @param rowsReturned   how many rows came back (error already handled
 *                       by the caller — this function never sees one)
 */
export function classifyResidentsRead(
  tag: ResidentsStateTag,
  property: string,
  rowsReturned: number,
): ResidentsReadOutcome {
  // Rows came back. Nothing to infer.
  if (rowsReturned > 0) return 'ok'

  // Zero rows, and state holds nothing to compare against — a first
  // load, or a switch that cleared. Empty is authoritative.
  if (tag === null) return 'ok'

  // Zero rows for a DIFFERENT property than the one state describes.
  // This is the property-switch case: a legitimately empty property,
  // and the rows on screen belong to somewhere else.
  if (!same(tag.property, property)) return 'ok'

  // Same property, and it was empty last time too. Still empty. Fine.
  if (tag.rows === 0) return 'ok'

  // Same property, had rows, now has none, and the query did not error.
  // That is the RLS-denial signature. Do not blank the view.
  return 'unexpectedly_empty'
}
