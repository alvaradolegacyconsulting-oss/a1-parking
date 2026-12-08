// ════════════════════════════════════════════════════════════════════
// verify:claimread — the claim route's residents read cannot truncate
// ════════════════════════════════════════════════════════════════════
// THE INCIDENT (2026-12-07). app/api/register/claim/route.ts read
// `residents` with NO FILTER and matched in Node. PostgREST caps an
// unfiltered select at 1,000 rows; `residents` had grown to 1,376. The
// route silently received 1,000 and never saw the other 376. Truncation
// is in PHYSICAL order, so the rows dropped are the most recently
// inserted — the newest bulk batch. Orleans at Fannin Station (batch 76)
// was 0 of 277 visible and every resident who followed their setup link
// got `no_match`, the same answer a stranger gets. 359 of 1,262 active
// residents could not claim. No error was raised at any point.
//
// 🔴 WHY THE EXISTING verify:claim COULD NOT CATCH THIS. That gate
// exercises 35 @test.shieldmylot.com records which are old, and
// therefore sit near the PHYSICAL FRONT of the table — permanently
// inside the 1,000-row window. It would have stayed green at any table
// size. A fixture that cannot reach the failing condition is not
// coverage, so this gate derives its subjects from the physical TAIL
// instead: the rows the cap actually drops.
//
// 🔴 NO RESIDENT EMAILS ARE HARDCODED HERE. The three reported addresses
// are real A1 residents; writing them into a repo file would persist
// personal data in git for a one-day incident. The subjects are derived
// by id order and reported as counts and masked addresses, which is
// also more durable — it keeps testing "the newest residents can claim"
// after those three have signed in.
//
// READ-ONLY. No writes, no invites, no emails. Safe to run against
// production, which is the point: the bug only exists at production row
// counts.
//
// Usage: npm run verify:claimread

import fs from 'fs'
import { createClient } from '@supabase/supabase-js'
import { escapeIlikeValue } from '../app/lib/supabase-query-escape'

let fails = 0
let checks = 0
const chk = (n: string, ok: boolean, d = '') => {
  checks++
  if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`)
}
const mask = (e: string) => e.replace(/^(.{3}).*?@/, '$1***@')
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase()

function env(k: string): string {
  const raw = fs.readFileSync('.env.local', 'utf8')
  const m = raw.match(new RegExp('^' + k + '=(.*)$', 'm'))
  if (!m) throw new Error(`${k} missing from .env.local`)
  return m[1].trim().replace(/^["']|["']$/g, '')
}

const db = createClient(env('NEXT_PUBLIC_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false },
})

const ROUTE = 'app/api/register/claim/route.ts'

async function main() {
  // ── A. the route's source: narrowed, escaped, count-asserted ──────
  // Comments stripped: this fix's own comments quote every identifier
  // asserted below, including the shape being forbidden.
  const SRC = fs.readFileSync(ROUTE, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n')

  console.log('── A. the route reads residents narrowly ──')

  const residentsReads = [...SRC.matchAll(/\.from\(\s*['"]residents['"]\s*\)([\s\S]{0,400}?)(?=\n\s*(?:if|const|let|return)\b)/g)]
  chk('A1. exactly one residents read in the route', residentsReads.length === 1,
    `found ${residentsReads.length}`)

  const read = residentsReads[0]?.[1] ?? ''
  chk('A2. it is narrowed with .ilike on email', /\.ilike\(\s*['"]email['"]/.test(read),
    'an unfiltered select is capped at 1000 rows by PostgREST')
  chk('A3. the email pattern is escaped', /escapeIlikeValue\(/.test(read),
    '`_` is a LIKE wildcard guardEmail does not block; 44 addresses on file contain one')
  chk('A4. the read asks for an exact count', /count:\s*['"]exact['"]/.test(read),
    'without a count there is nothing to compare the row length against')

  // 🔴 The defect assertion: a short read must not reach the matcher.
  const truncIdx = SRC.indexOf('residents_read_truncated')
  const matchIdx = SRC.indexOf('.find(r =>')
  chk('A5. the truncation guard sits BEFORE the matcher',
    truncIdx !== -1 && matchIdx !== -1 && truncIdx < matchIdx,
    `guard@${truncIdx} matcher@${matchIdx} — a matcher over a partial table answers "no such record" when the truth is "we did not look"`)
  chk('A6. truncation is its own outcome, not no_match',
    /\|\s*'residents_read_truncated'/.test(SRC) &&
    /done\(\s*db,\s*t0,\s*'residents_read_truncated'/.test(SRC),
    'collapsing it into no_match is the incident')

  chk('A7. the staff-role lookup escapes its pattern too',
    /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,200}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/.test(SRC),
    'same lookup, same wildcard exposure')

  // ── B. the cap is real, and still bites an unfiltered read ────────
  console.log('\n── B. the cap this gate exists for ──')
  const { count: total, error: cErr } = await db
    .from('residents').select('*', { count: 'exact', head: true })
  if (cErr || total === null) { chk('B0. residents count readable', false, String(cErr?.message)); return }

  const { data: unfiltered, error: uErr } = await db
    .from('residents').select('id')
  if (uErr) { chk('B0. unfiltered read', false, uErr.message); return }

  chk(`B1. residents is past the 1,000 ceiling`, total > 1000,
    `${total} rows — if this ever fails the cap stopped biting and B2 proves nothing`)
  chk('B2. an UNFILTERED read is still short (the bug is live, not historical)',
    (unfiltered ?? []).length < total,
    `unfiltered returns ${unfiltered?.length} of ${total} — this is what the route used to do`)

  // ── C. the physical tail — the rows the cap drops — can claim ─────
  console.log('\n── C. the newest residents (the class that was blocked) ──')
  const inWindow = new Set((unfiltered ?? []).map(r => r.id as number))

  const { data: newest, error: nErr } = await db
    .from('residents')
    .select('id, email, property, is_active, status')
    .eq('is_active', true).eq('status', 'active')
    .order('id', { ascending: false }).limit(25)
  if (nErr) { chk('C0. newest residents readable', false, nErr.message); return }

  const tail = newest ?? []
  const blocked = tail.filter(r => !inWindow.has(r.id as number))
  chk('C1. the newest residents ARE outside the unfiltered window', blocked.length > 0,
    `${blocked.length} of ${tail.length} newest active rows — these are exactly the people who got no_match`)

  // Each of them must now be found by the route's own query shape.
  let found = 0
  for (const r of tail) {
    const { data, count, error } = await db
      .from('residents')
      .select('id, email, property, is_active, status', { count: 'exact' })
      .ilike('email', escapeIlikeValue(norm(r.email)))
    if (error || count === null) continue
    if ((data ?? []).length !== count) continue              // would be residents_read_truncated
    const hit = (data ?? []).find(x =>
      norm(x.email) === norm(r.email) && norm(x.property) === norm(r.property)
      && x.is_active === true && x.status === 'active')
    if (hit) found++
  }
  chk('C2. every one of them matches under the narrowed read', found === tail.length,
    `${found}/${tail.length} — sample: ${tail.slice(0, 3).map(r => mask(norm(r.email))).join(', ')}`)

  // ── D. every property is fully claimable ──────────────────────────
  console.log('\n── D. matchable == active, for every property ──')
  const all: { id: number; email: string; property: string }[] = []
  for (let from = 0; from < total; from += 500) {
    const { data, error } = await db.from('residents')
      .select('id, email, property, is_active, status')
      .eq('is_active', true).eq('status', 'active')
      .order('id', { ascending: true }).range(from, from + 499)
    if (error) { chk('D0. paging', false, error.message); return }
    all.push(...(data ?? []) as typeof all)
    if ((data ?? []).length < 500) break
  }

  const byProp = new Map<string, { active: number; matchable: number }>()
  for (const r of all) {
    const k = norm(r.property) || '(null)'
    const e = byProp.get(k) ?? { active: 0, matchable: 0 }
    e.active++
    byProp.set(k, e)
  }
  // Matchable under the narrowed read = found by its own email query.
  // Done per distinct property with one paged read per property so the
  // gate's own reads cannot truncate — the mistake it exists to catch.
  for (const [prop, e] of byProp) {
    const { data, count, error } = await db.from('residents')
      .select('id, email, property, is_active, status', { count: 'exact' })
      .ilike('property', escapeIlikeValue(prop))
    if (error || count === null) continue
    if ((data ?? []).length !== count) {
      chk(`D. ${prop} — gate's own read truncated`, false, `${data?.length}/${count}`)
      continue
    }
    e.matchable = (data ?? []).filter(r => r.is_active === true && r.status === 'active').length
  }

  let shortfall = 0
  for (const [prop, e] of [...byProp].sort((a, b) => a[1].matchable - a[1].active - (b[1].matchable - b[1].active))) {
    if (e.matchable < e.active) {
      shortfall++
      console.log(`   🔴 ${prop}: ${e.matchable}/${e.active} matchable`)
    }
  }
  chk('D1. no property has a claimable shortfall', shortfall === 0,
    `${byProp.size} propert${byProp.size === 1 ? 'y' : 'ies'}, ${all.length} active residents, all matchable`)

  const EXPECTED = 12
  const ran = checks
  console.log('')
  chk(`all ${EXPECTED} checks were reached`, ran === EXPECTED, `ran ${ran}`)

  console.log(fails === 0 ? `\n✅ all green — ${checks} checks` : `\n❌ ${fails} FAILED of ${checks}`)
  process.exit(fails === 0 ? 0 : 1)
}

main().catch(e => { console.error('🔴 gate errored — NOTHING VERIFIED:', e); process.exit(2) })
