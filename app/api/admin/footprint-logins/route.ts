import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseServerClient } from '../../../lib/server-auth'
import { createSupabaseServiceClient } from '../../../lib/supabase-admin'
import { escapeIlikeValue } from '../../../lib/supabase-query-escape'
import { pageAll } from '../../../lib/paged-read'

// ════════════════════════════════════════════════════════════════════
// Footprint — what "resident logins" actually means
// ════════════════════════════════════════════════════════════════════
// The console's Footprint panel showed "Resident logins: 1281 / 1311 ·
// 30 without a login". It was counting user_roles rows with
// role='resident', which bulk import creates at UPLOAD time — before
// anyone has an account. Measured 2026-12-08 for A1: of 1,281 such
// rows, 714 had NO auth user at all, 567 had one, and 503 had ever
// signed in. So the tile overstated accounts-existing by 2.3× and
// reported the adoption gap as 30 where it was 744 — on the one tile
// that looks like an adoption metric.
//
// 🔴 WHY A ROUTE AND NOT A CLIENT READ. auth.users is reachable only
// through the Admin API, which needs the service-role key. That key
// cannot go to the browser. No DB object is added for this — no view,
// no function, no column; the join is done here in app code, which is
// what the Dec 8 ruling allows.
//
// Three numbers, because they answer three different questions and
// conflating any two of them is how the old tile went wrong:
//   role_rows        — resident records with a login row on file
//   accounts_created — ...that actually have an auth user
//   ever_signed_in   — ...that have ever authenticated (lifetime)
//
// 🔴 EVERY READ HERE IS COUNT-ASSERTED. This endpoint exists because of
// the 1,000-row cap; shipping it with an unasserted read of its own
// would be absurd. A short read returns `ok: false` and the panel shows
// "unavailable", because a display that cannot confirm it has the whole
// set must never show a smaller number as if it were the truth.

export const runtime = 'nodejs'

const PAGE = 500
/** Admin API hard ceiling per page. */
const AUTH_PAGE = 1000
/** A tenant past this many auth users means the loop below is wrong, not slow. */
const AUTH_PAGE_CAP = 200

export async function POST(req: NextRequest) {
  let body: { company?: unknown }
  try { body = await req.json() } catch {
    return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400 })
  }
  const company = typeof body.company === 'string' ? body.company.trim() : ''
  if (!company) return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400 })

  const sb = await createSupabaseServerClient()
  const { data: { user }, error: authErr } = await sb.auth.getUser()
  if (authErr || !user?.email) {
    return NextResponse.json({ ok: false, error: 'unauthenticated' }, { status: 401 })
  }

  const db = createSupabaseServiceClient()

  // Super-admin only: this is the platform console, and the answer spans
  // a tenant's whole user base. One escaped, count-asserted lookup of
  // the caller's own address — the shape 6a8e55d and e905958 settled.
  const callerRead = await db
    .from('user_roles')
    .select('email, role, is_active', { count: 'exact' })
    .ilike('email', escapeIlikeValue(user.email.trim().toLowerCase()))
  if (callerRead.error) {
    console.error('[footprint-logins] caller role read:', callerRead.error)
    return NextResponse.json({ ok: false, error: 'lookup_failed' }, { status: 500 })
  }
  if (callerRead.count === null || (callerRead.data ?? []).length !== callerRead.count) {
    console.error('[footprint-logins] caller role read TRUNCATED')
    return NextResponse.json({ ok: false, error: 'lookup_failed' }, { status: 500 })
  }
  const isAdmin = (callerRead.data ?? []).some(r => r.role === 'admin' && r.is_active === true)
  if (!isAdmin) return NextResponse.json({ ok: false, error: 'not_permitted' }, { status: 403 })

  // ── the company's resident role rows, paged and count-asserted ────
  //
  // 🔴 ASSERTED ON THE RAW ROW COUNT, NOT ON THE DEDUPLICATED SET. My
  // first version of this compared `roleEmails.size` to the count and
  // allowed a smaller set on the grounds that lowercasing can only
  // merge addresses. It can — but a TRUNCATED read also returns fewer,
  // and the two are indistinguishable from the Set alone. That is the
  // same "a smaller number is not evidence of anything" mistake this
  // whole endpoint exists to undo, so the completeness assertion lives
  // on `rows.length` inside pageAll and dedup happens afterwards.
  //
  // Shares pageAll with the console panel rather than hand-rolling a
  // second page loop: two implementations of "did I get all of it" is
  // how one of them ends up without the assertion.
  const roleRead = await pageAll<{ email: string | null }>((from, to) =>
    db.from('user_roles')
      .select('email', { count: 'exact' })
      .eq('company', company)
      .eq('role', 'resident')
      .range(from, to), PAGE)
  if (roleRead.error) {
    console.error('[footprint-logins] user_roles page:', roleRead.error)
    return NextResponse.json({ ok: false, error: 'lookup_failed' }, { status: 500 })
  }
  if (roleRead.incomplete) {
    console.error('[footprint-logins] role rows incomplete —', roleRead.rows.length, 'of', roleRead.expected)
    return NextResponse.json({ ok: false, error: 'incomplete' }, { status: 503 })
  }
  const roleEmails = new Set(
    roleRead.rows.map(r => String(r.email ?? '').trim().toLowerCase()).filter(Boolean))

  // ── auth users, paged to exhaustion ───────────────────────────────
  let accounts = 0
  let signedIn = 0
  let pages = 0
  for (let p = 1; ; p++) {
    if (p > AUTH_PAGE_CAP) {
      console.error('[footprint-logins] auth paging exceeded', AUTH_PAGE_CAP, 'pages — refusing a partial answer')
      return NextResponse.json({ ok: false, error: 'incomplete' }, { status: 503 })
    }
    const { data, error } = await db.auth.admin.listUsers({ page: p, perPage: AUTH_PAGE })
    if (error) {
      console.error('[footprint-logins] listUsers:', error)
      return NextResponse.json({ ok: false, error: 'lookup_failed' }, { status: 500 })
    }
    const users = data?.users ?? []
    pages++
    for (const u of users) {
      const e = (u.email ?? '').trim().toLowerCase()
      if (!e || !roleEmails.has(e)) continue
      accounts++
      if (u.last_sign_in_at) signedIn++
    }
    if (users.length < AUTH_PAGE) break
  }

  return NextResponse.json({
    ok: true,
    role_rows: roleRead.rows.length,
    distinct_addresses: roleEmails.size,
    accounts_created: accounts,
    ever_signed_in: signedIn,
    auth_pages_read: pages,
  })
}
