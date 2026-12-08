// ════════════════════════════════════════════════════════════════════
// paged-read — a read that knows whether it got everything
// ════════════════════════════════════════════════════════════════════
// PostgREST answers at most 1,000 rows and RAISES NO ERROR. Truncation
// is in physical order, so what disappears is the most recently
// inserted — the newest bulk batch, the newest property, the newest
// manager. Between 2026-12-07 and 2026-12-08 that produced six defects
// in six files: 277 Orleans residents told "no record" at /claim, two
// consoles blind to their newest administrator, the existing-login
// check blind to 347 addresses, and the console Footprint panel showing
// a per-property breakdown that summed to exactly 1,000 against 1,311
// on file.
//
// 🔴 A FILTER IS NOT A BOUND. The Footprint read had `.eq('company',
// name)` and still truncated, because A1 is 1,311 of 1,376 residents.
// A filter's selectivity is a fact about today's data; a page loop that
// checks itself against the server's own count is a fact about the
// code. That is the difference this module exists to make.
//
// 🔴 THE THIRD OUTCOME IS THE POINT. `incomplete` is not an error and
// not an empty result — it is "I could not confirm I have all of it".
// A caller must render "unavailable" or retry on it, and must never
// show the rows it did get as if they were the whole set. That is the
// standing rule from the Dec 8 ruling, and the mistake every one of the
// six defects above made.

export interface PagedResult<T> {
  rows: T[]
  /** A real transport/RLS error, shaped like a PostgREST error. */
  error: { message: string } | null
  /** True when the rows cannot be shown as the complete set. */
  incomplete: boolean
  /** The server's own count for the same filter, when it gave one. */
  expected: number | null
}

export interface PageResponse<T> {
  data: T[] | null
  error: { message: string } | null
  count: number | null
}

/**
 * Read every matching row in windows, and say whether it is all of them.
 *
 * `build(from, to)` must apply `{ count: 'exact' }` and `.range(from,
 * to)` to the SAME query it would otherwise have run unpaged.
 *
 * Page size defaults to 500 — comfortably under the 1,000 ceiling, so a
 * full page is never ambiguous between "a full page" and "capped".
 * Measured 2026-12-07: `.range(0, 1499)` returns 1,000 rows, so a
 * window WIDER than the ceiling is itself a silent truncation.
 */
export async function pageAll<T>(
  build: (from: number, to: number) => PromiseLike<PageResponse<T>>,
  pageSize = 500,
): Promise<PagedResult<T>> {
  if (pageSize < 1 || pageSize > 1000) {
    // Refusing beats paging in windows the server will silently narrow.
    return { rows: [], error: { message: `page size ${pageSize} is outside 1..1000` }, incomplete: true, expected: null }
  }

  const rows: T[] = []
  let expected: number | null = null
  const MAX_PAGES = 1000

  for (let p = 0; ; p++) {
    if (p >= MAX_PAGES) {
      return { rows, error: null, incomplete: true, expected }
    }
    const from = p * pageSize
    const res = await build(from, from + pageSize - 1)
    if (res.error) return { rows: [], error: res.error, incomplete: true, expected }
    // The count comes back on every page and describes the whole filter,
    // not the window. Taking the FIRST one makes a mid-read insert show
    // up as a mismatch below rather than quietly changing the target.
    if (expected === null) expected = res.count
    const batch = res.data ?? []
    rows.push(...batch)
    if (batch.length < pageSize) break
    // A page that comes back exactly at the ceiling means the server
    // narrowed it, not that the window was full.
    if (batch.length > pageSize) {
      return { rows, error: null, incomplete: true, expected }
    }
  }

  // 🔴 ASSERT AGAINST THE SERVER'S COUNT, NOT AGAINST A GUESS. No count
  // means no assertion is possible, which is `incomplete` — not a pass.
  // Any mismatch (short read, or rows inserted mid-loop) is also
  // `incomplete`: a drifting total is exactly the case where showing a
  // number would be wrong.
  const incomplete = expected === null || rows.length !== expected
  return { rows, error: null, incomplete, expected }
}
