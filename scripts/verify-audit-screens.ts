#!/usr/bin/env tsx
// ════════════════════════════════════════════════════════════════════
// verify:audit — the audit screens state their own reach
// ════════════════════════════════════════════════════════════════════
// Dec 23, 2026. Guards the step-1 fix in app/lib/audit-log-view.ts and
// its three callers (/admin, /manager, /company_admin).
//
// THE FOUNDING CASE, and the test Jose named: searching YDB1306 on the
// admin screen with a date range that includes Dec 20 must find vehicles
// record 8563 and violations record 614. Before the fix the admin screen
// read the newest 100 rows (~11 hours) with no date floor, and those rows
// sat ~970 and ~1,029 deep.
//
// 🔴 THIS GATE RUNS THE SHIPPED PREDICATE, NOT A COPY OF IT. It imports
// matchesAuditSearch and fetchAuditPage from the same module the screens
// import. A gate that re-implements what it checks is a validator that
// does not match render output — already a named failure here.
//
// 🔴 NO SUPER-ADMIN SESSION IS MINTED (Jose, Dec 23). The service role
// stands in for the admin screen's unrestricted read; Jose checks the
// rendered screen himself. The scoped roles DO get real sessions,
// because their scope is the thing being asserted.
//
// Read-only. Writes nothing, to any table or bucket.

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import * as fs from 'fs'
import * as path from 'path'
import {
  AUDIT_PAGE_SIZE, AUDIT_NOISY_ACTIONS, auditCoverageLine, auditEmptyMessage,
  auditFloorFor, countAuditAction, fetchAuditPage, matchesAuditSearch,
} from '../app/lib/audit-log-view'
import { sessionAs } from './lib/smoke-auth'

const NEAR_CEILING = 900          // verify:readcap's threshold
const PLATE = 'YDB1306'
const TIE_STAMP = '2026-12-20T21:51:06.238078+00:00'

let checks = 0, failures = 0
function chk(label: string, ok: boolean, detail = '') {
  checks++
  if (!ok) failures++
  console.log(`${ok ? '  ✅' : '  ❌'} ${label}${detail ? ` — ${detail}` : ''}`)
}
function bail(msg: string): never {
  // 🔴 throw, never process.exit: exit skips cleanup.
  throw new Error(msg)
}

function src(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), 'utf8')
}

/** Page through a range the way a screen does, up to a page budget. */
async function loadRange(
  db: SupabaseClient, floor: string | null, ceiling: string,
  exclude: readonly string[], maxPages: number,
) {
  const rows: any[] = []
  let exhausted = false, pages = 0
  for (; pages < maxPages; ) {
    const page = await fetchAuditPage(db, { floor, ceiling, offset: rows.length, excludeActions: exclude })
    if (page.error) bail(`fetchAuditPage failed: ${page.error}`)
    pages++
    rows.push(...page.rows)
    if (page.exhausted) { exhausted = true; break }
  }
  return { rows, exhausted, pages }
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) bail('missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY — run with --env-file=.env.local')
  const db = createClient(url, key, { auth: { persistSession: false } })

  console.log('\n── A. the module keeps the bounds the gates depend on ──')
  chk(`A1. page size ${AUDIT_PAGE_SIZE} is under verify:readcap's ${NEAR_CEILING} threshold`,
    AUDIT_PAGE_SIZE < NEAR_CEILING,
    AUDIT_PAGE_SIZE >= NEAR_CEILING ? `${AUDIT_PAGE_SIZE} would land on the read-cap debt baseline` : `${AUDIT_PAGE_SIZE} rows/page`)

  const mod = src('app/lib/audit-log-view.ts')
  // 🔴 Two sort keys. created_at ties to the microsecond in real data,
  // and offset paging over a single key can reorder tied rows between
  // requests — one skipped, one repeated across the page edge.
  chk('A2. the query orders by created_at AND id',
    /\.order\('created_at'[\s\S]{0,80}\.order\('id'/.test(mod),
    'a single sort key lets tied rows swap between pages')
  chk('A3. the ceiling is a parameter, not a per-call new Date()',
    /ceiling/.test(mod) && !/\.lte\('created_at',\s*new Date\(\)/.test(mod),
    'an unpinned ceiling shifts every offset when a row lands mid-paging')

  console.log('\n── B. every screen uses the shared read ──')
  for (const [name, rel] of [
    ['admin', 'app/admin/page.tsx'],
    ['manager', 'app/manager/page.tsx'],
    ['company_admin', 'app/company_admin/page.tsx'],
  ] as [string, string][]) {
    const s = src(rel)
    chk(`B1.${name} imports audit-log-view`, /from '\.\.\/lib\/audit-log-view'/.test(s))
    chk(`B1.${name} calls fetchAuditPage`, /fetchAuditPage\(/.test(s))
    chk(`B1.${name} uses matchesAuditSearch`, /matchesAuditSearch\(/.test(s))
    // The old shape: a bare limit on audit_logs with no date floor.
    const oldShape = /from\('audit_logs'\)[\s\S]{0,200}?\.limit\(\s*\d+\s*\)/.test(s)
    chk(`B1.${name} has no bare .limit() on audit_logs`, !oldShape,
      oldShape ? 'an unfloored limit is the defect this closes' : '')
    chk(`B1.${name} renders a failed-to-load state`, /auditError/.test(s))
    chk(`B1.${name} offers Load older`, /Load older entries/.test(s))
  }

  console.log('\n── C. the predicate matches on the fields Jose searched ──')
  const probe = {
    created_at: '2026-01-01T00:00:00Z', user_email: 'a@b.c', action: 'ADD_VIOLATION',
    table_name: 'violations', record_id: '8563', notes: 'plate YDB1306 at Alden Park',
    new_values: { plate: 'ZZZ9999' }, old_values: { was: 'QQQ1111' },
  }
  chk('C1. record_id matches', matchesAuditSearch(probe, '8563'))
  chk('C2. notes match', matchesAuditSearch(probe, 'ydb1306'))
  chk('C3. new_values match', matchesAuditSearch(probe, 'zzz9999'))
  chk('C4. old_values match', matchesAuditSearch(probe, 'qqq1111'))
  chk('C5. table_name matches', matchesAuditSearch(probe, 'violations'))
  chk('C6. a non-match is a non-match', !matchesAuditSearch(probe, 'nothing-here'))
  chk('C7. an empty query matches everything', matchesAuditSearch(probe, '   '))

  console.log('\n── D. THE NAMED TEST — YDB1306 across Dec 20 ──')
  const ceiling = new Date().toISOString()
  // A range that includes Dec 20, as the admin screen's "This Week" does
  // today. Pinned explicitly so the gate does not drift with the clock.
  const floorIncl = '2026-12-19T00:00:00Z'
  const incl = await loadRange(db, floorIncl, ceiling, AUDIT_NOISY_ACTIONS, 12)
  const hits = incl.rows.filter(r => matchesAuditSearch(r, PLATE))
  const ids = new Set(hits.map(r => `${r.table_name}/${r.record_id}`))
  chk('D1. the range loaded', incl.rows.length > 0, `${incl.rows.length} rows over ${incl.pages} page(s), exhausted=${incl.exhausted}`)
  chk('D2. vehicles record 8563 is found', ids.has('vehicles/8563'))
  chk('D3. violations record 614 is found', ids.has('violations/614'))
  // 🔴 On the COUNT, not just the two ids: the tie below is what a
  // single-sort-key pager drops, and dropping it still leaves 8563
  // "found" by its two siblings.
  //
  // Scoped to Dec 20 deliberately. The plate also appears on a Dec 22
  // plate_lookup — Amanda's, the one row that WAS visible before this
  // fix — so an unscoped count of "all YDB1306 rows" would assert 6 and
  // drift again the next time anyone looks that plate up.
  const dec20 = hits.filter(h => h.created_at < '2026-12-21T00:00:00Z')
  chk('D4. all five Dec 20 YDB1306 rows survive paging', dec20.length === 5,
    `${dec20.length} of 5 — ${dec20.map(h => h.action).sort().join(', ')}`)
  chk('D4b. the Dec 22 plate_lookup is still found too', hits.length > dec20.length,
    `${hits.length} YDB1306 rows in range overall`)
  const tied = dec20.filter(r => r.created_at === TIE_STAMP)
  chk('D5. BOTH rows sharing one microsecond survive', tied.length === 2,
    `${tied.length} of 2 at ${TIE_STAMP} — ${tied.map(t => t.action).join(', ')}`)

  console.log('\n── E. controls ──')
  // Negative: a range that excludes the rows must exclude them.
  const excl = await loadRange(db, '2026-12-21T00:00:00Z', ceiling, AUDIT_NOISY_ACTIONS, 12)
  const exclHits = excl.rows.filter(r => matchesAuditSearch(r, PLATE))
    .filter(r => ['8563', '614'].includes(String(r.record_id)))
  chk('E1. NEGATIVE — a Dec 21 floor finds neither record', exclHits.length === 0,
    `${exclHits.length} leaked`)
  // Positive: a fetch that returns nothing passes every negative test.
  const posHits = incl.rows.filter(r => matchesAuditSearch(r, 'alden park at kingsland'))
  chk('E2. POSITIVE — a string known to be in range is found', posHits.length > 0,
    `${posHits.length} rows`)
  // The ordering the pager relies on, asserted on real rows.
  let ordered = true
  for (let i = 1; i < incl.rows.length; i++) {
    if (incl.rows[i - 1].created_at < incl.rows[i].created_at) { ordered = false; break }
  }
  chk('E3. rows come back newest-first across page edges', ordered)
  const uniq = new Set(incl.rows.map(r => r.id))
  chk('E4. no row is repeated across pages', uniq.size === incl.rows.length,
    `${incl.rows.length - uniq.size} duplicate(s)`)

  console.log('\n── F. the screen says what it is showing ──')
  const capped = auditCoverageLine('week', false, '2026-12-21T06:00:00Z', 500)
  const whole = auditCoverageLine('week', true, '2026-12-16T00:00:00Z', 120)
  chk('F1. a capped view says "back to", not "all"',
    capped.includes('back to') && !capped.includes('all entries'), capped)
  chk('F2. an exhausted view says "all entries since"',
    whole.includes('all entries since'), whole)
  chk('F3. the two are not interchangeable', capped !== whole)
  // 🔴 Jose's wording. The search box only sees loaded rows, so "no
  // results" is a claim the screen cannot support while older entries
  // remain unread.
  const msgCapped = auditEmptyMessage({ tab: 'week', search: PLATE, exhausted: false, fetchedCount: 500, oldestFetched: '2026-12-21T06:00:00Z' })
  chk('F4. a capped search says to load older', /Load older to keep looking/.test(msgCapped), msgCapped)
  chk('F5. it names how far back it looked', /back to/.test(msgCapped))
  const msgWhole = auditEmptyMessage({ tab: 'week', search: PLATE, exhausted: true, fetchedCount: 120, oldestFetched: '2026-12-16T00:00:00Z' })
  chk('F6. an exhausted search does NOT say to load older',
    !/Load older/.test(msgWhole) && /No match in any entry/.test(msgWhole), msgWhole)
  const msgEmpty = auditEmptyMessage({ tab: 'week', search: '', exhausted: true, fetchedCount: 0, oldestFetched: null })
  chk('F7. a genuinely empty range is distinct from a non-match',
    /No entries recorded/.test(msgEmpty) && msgEmpty !== msgWhole, msgEmpty)

  console.log('\n── G. the visitor-TOS switch hides and counts ──')
  const tosRows = incl.rows.filter(r => r.action === 'VISITOR_TOS_ACCEPTED')
  chk('G1. with the switch off, no TOS row comes back', tosRows.length === 0, `${tosRows.length} leaked`)
  const hidden = await countAuditAction(db, 'VISITOR_TOS_ACCEPTED', floorIncl, ceiling)
  chk('G2. the hidden count is taken, not assumed', hidden !== null && hidden > 0, `${hidden} hidden`)
  const withTos = await fetchAuditPage(db, { floor: floorIncl, ceiling, offset: 0, excludeActions: [] })
  if (withTos.error) bail(`control fetch failed: ${withTos.error}`)
  chk('G3. with the switch on, TOS rows are present',
    withTos.rows.some(r => r.action === 'VISITOR_TOS_ACCEPTED'))
  const adminSrc = src('app/admin/page.tsx')
  chk('G4. the exclusion is in the query, not the render',
    /excludeActions:\s*(exclude|auditShowTos)/.test(adminSrc),
    'filtering after the fetch would still spend the page on TOS rows')
  chk('G5. only the admin screen carries the switch',
    !/AUDIT_NOISY_ACTIONS/.test(src('app/manager/page.tsx')) &&
    !/AUDIT_NOISY_ACTIONS/.test(src('app/company_admin/page.tsx')),
    'TOS rows have user_email=null and never reach a scoped screen')

  console.log('\n── H. the label matches the measured scope ──')
  // 🔴 "Your recent activity" is true ONLY while the scope is self-only.
  // If the Oct 12 company_id arc ships and widens it, this goes red and
  // names the labels that must change in the same commit.
  for (const [email, label, rel] of [
    ['legacy-manager@test.shieldmylot.com', 'manager', 'app/manager/page.tsx'],
    ['legacy-ca@test.shieldmylot.com', 'company_admin', 'app/company_admin/page.tsx'],
  ] as [string, string, string][]) {
    let s: Awaited<ReturnType<typeof sessionAs>>
    try { s = await sessionAs(email, { targetEnv: 'test' }) }
    catch (e) { chk(`H1.${label} session`, false, `sessionAs failed: ${(e as Error).message}`); continue }
    const cl = (s as any).client ?? (s as any).supabase ?? s
    const { data, error } = await cl.from('audit_logs')
      .select('user_email').order('created_at', { ascending: false }).range(0, 499)
    if (error) { chk(`H1.${label} read`, false, error.message) }
    else {
      const actors = new Set((data ?? []).map((r: any) => (r.user_email ?? '').toLowerCase()))
      chk(`H1.${label} sees only its own rows`, actors.size <= 1,
        actors.size <= 1
          ? `${data?.length ?? 0} rows, ${actors.size} actor`
          : `${actors.size} actors — scope widened; "Your recent activity" in ${rel} is now UNDERSTATED and must change`)
      chk(`H2.${label} is labelled "Your recent activity"`,
        /Your recent activity/.test(src(rel)))
    }
    if ((s as any).signOut) await (s as any).signOut()
  }
  // anon stays refused.
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (anonKey) {
    const anon = createClient(url, anonKey, { auth: { persistSession: false } })
    const a = await anon.from('audit_logs').select('id').limit(1)
    chk('H3. anon is refused at the table grant', a.error?.code === '42501',
      a.error ? `${a.error.code}` : `returned ${a.data?.length} rows`)
  }

  console.log(failures === 0
    ? `\n✅ all green — ${checks} checks. The named test passes: YDB1306 across Dec 20 finds 8563 and 614.`
    : `\n❌ ${failures} of ${checks} checks failed.`)
  process.exitCode = failures === 0 ? 0 : 1
}

main().catch(e => { console.error(`\n🟡 NOTHING VERIFIED — ${e.message}`); process.exitCode = 2 })
