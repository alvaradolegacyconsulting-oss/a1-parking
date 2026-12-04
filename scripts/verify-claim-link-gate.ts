// ════════════════════════════════════════════════════════════════════
// verify:claimlink — a /claim flyer that names no property is refused,
// and a valid one behaves exactly as it did
// ════════════════════════════════════════════════════════════════════
//
// Ruled 2026-12-04, after two hand-typed links arrived during the A1
// rollout as `Nantucket$20 ats20Fannins20Station` and `Nantucket520`.
// Both are in here as regression inputs, because they are the actual
// strings that failed.
//
// BOTH DIRECTIONS, which is most of the point. A check that refused
// everything would pass every "is it refused" assertion in here and
// take the claim door away from every resident A1 is onboarding this
// week. The positive controls (A1-A3, and the no-audit-row assertion)
// are what prove it refuses the right amount.
//
// 🔴 NO PRODUCTION TENANT IS TOUCHED. The fixtures are Test-LEGACY
// properties; the only production-shaped values are the two mangled
// strings, which match nothing by construction — that is what makes
// them the test. The resolve route only ever SELECTs, so nothing here
// writes to properties at all.
//
// 🔴 WHAT THIS GATE WRITES: audit_logs rows, which is the behaviour
// under test. The rows it asserts on carry a unique zz-gate stamp in
// the raw param so they can never be mistaken for a real resident's
// mistyped link. The two REAL strings are asserted on their HTTP
// verdict only, so the log keeps one meaning.
//
// Usage: npm run verify:claimlink

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { startDevServer, portBusy, type DevServer } from './lib/dev-server'

const env = readFileSync('.env.local', 'utf8')
const g = (k: string) => (env.match(new RegExp('^' + k + '=(.*)$', 'm'))?.[1] || '').trim()
const db = createClient(g('NEXT_PUBLIC_SUPABASE_URL'), g('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })

const PORT = 3123
const BASE = `http://127.0.0.1:${PORT}`
const RESOLVE = `${BASE}/api/register/claim/resolve`

// Non-production fixtures, verified present before anything is asserted.
const OK_PROP = 'Test Legacy Property'
const OK_CO = 'Test-LEGACY'
const DEAD_PROP = 'Test Driver Add'      // exists, is_active = false

// Unique per run: pid + random, never Date.now() alone — two concurrent
// runs inside one millisecond would otherwise assert on each other's rows.
const STAMP = `zzgate-${process.pid}-${randomUUID().slice(0, 8)}`

// Must match MAX_RAW in the route. Asserted, not assumed: a cap that
// silently grew would let an attacker-controlled string into the log
// at any length.
const MAX_RAW_EXPECTED = 200

let fails = 0
let ran = 0
const EXPECTED_MIN = 46 // set by RUNNING the gate; see the tail
const chk = (n: string, ok: boolean, d = '') => {
  ran++
  if (ok) console.log(`✅ ${n}`)
  else { fails++; console.log(`❌ ${n}${d ? `  — ${d}` : ''}`) }
}

// 🔴 THE PAGE, NOT A HELPER. app/lib/claim-link-resolve.ts is
// `server-only`, so it cannot be imported here — and driving the real
// URL is the stronger test anyway: it is what a resident's phone asks
// for, and the verdict has to be visible in the SERVER-RENDERED html,
// which is the requirement verify:flyer enforces.
const FORM_MARKER = 'id="claim-email"'
const REFUSED_MARKER = 'Setup link not recognized'
const MISSING_MARKER = 'missing its property'

type Page = { status: number; html: string; form: boolean; refused: boolean; missing: boolean }
async function load(property: string | null, company?: string): Promise<Page> {
  const qs = new URLSearchParams()
  if (property !== null) qs.set('property', property)
  if (company !== undefined) qs.set('company', company)
  const res = await fetch(`${BASE}/claim?${qs.toString()}`)
  const html = await res.text()
  return {
    status: res.status,
    html,
    form: html.includes(FORM_MARKER),
    refused: html.includes(REFUSED_MARKER),
    missing: html.includes(MISSING_MARKER),
  }
}

async function allRows() {
  const out: { id: string; new_values: any; notes: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('audit_logs')
      .select('id, new_values, notes')
      .eq('action', 'RESIDENT_CLAIM_LINK_CHECK')
      .range(from, from + 999)
    if (error) throw new Error(`audit read: ${error.message}`)
    out.push(...((data ?? []) as any[]))
    if (!data || data.length < 1000) break
  }
  return out
}

/** The rows this gate's own call added, found by id-set difference. */
async function newRowsSince(beforeIds: Set<string>) {
  return (await allRows()).filter(r => !beforeIds.has(r.id))
}
const idsOf = (rows: { id: string }[]) => new Set(rows.map(r => r.id))

async function auditRows(rawProperty: string) {
  return (await allRows()).filter(r => (r.new_values as any)?.raw_property === rawProperty)
}

// ── source checks, comments stripped ────────────────────────────────
// Standing lesson: this change's own comments quote the refusal copy
// and the mangled strings, so an uncommented check would pass on prose.
function code(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(l => {
      const i = l.indexOf('//')
      if (i < 0) return l
      const before = l.slice(0, i)
      return (before.match(/['"`]/g) || []).length % 2 === 0 ? before : l
    })
    .join('\n')
}

async function main() {
  console.log('verify:claimlink — a flyer that names no property is refused\n')

  // ── pre-flight ────────────────────────────────────────────────────
  // 🔴 REFUSE A SERVER WE DID NOT START. A leaked `next dev` on this
  // port would serve someone else's build and report it as ours.
  if (await portBusy(PORT)) {
    console.error(`🔴 port ${PORT} is already in use. Stop it and re-run — this gate will not`)
    console.error('   measure a server it did not start.')
    process.exit(2)
  }

  // 🔴 THE FIXTURES, ASSERTED. If these are not what the gate thinks,
  // every verdict below is about something else.
  const { data: fx, error: fxErr } = await db
    .from('properties').select('name, company, is_active')
    .in('name', [OK_PROP, DEAD_PROP])
  if (fxErr) { console.error('🔴 fixture read failed:', fxErr.message); process.exit(2) }
  const good = (fx ?? []).find(r => r.name === OK_PROP)
  const dead = (fx ?? []).find(r => r.name === DEAD_PROP)
  if (!good?.is_active || good.company !== OK_CO || !dead || dead.is_active) {
    console.error('🔴 FIXTURES ARE NOT AS EXPECTED — nothing verified.')
    console.error(`   ${OK_PROP}: ${JSON.stringify(good)}`)
    console.error(`   ${DEAD_PROP}: ${JSON.stringify(dead)}`)
    process.exit(2)
  }
  console.log(`fixtures ok: "${OK_PROP}" active in ${OK_CO}; "${DEAD_PROP}" inactive\n`)

  let srv: DevServer | null = null
  try {
    console.log(`starting next dev on ${PORT}…`)
    srv = await startDevServer(PORT, { env: { NODE_ENV: 'development' } })
    if (!srv) { console.error('🔴 server did not come up — nothing verified'); process.exit(2) }
    console.log('server up\n')

    // ── A. a valid link still works ────────────────────────────────
    console.log('── A. valid links behave as today ──')
    const a1 = await load(OK_PROP, OK_CO)
    chk('A1 active property + company → 200', a1.status === 200, `HTTP ${a1.status}`)
    chk('A1 🔴 ...the EMAIL FORM is in the server-rendered html', a1.form)
    chk('A1 ...and it is not the refusal', !a1.refused)
    chk('A1 🔴 ...and the property is NAMED in the html, so the resident sees '
      + 'the community on their flyer', a1.html.includes(OK_PROP))

    const a2 = await load(OK_PROP)
    chk('A2 no company param still resolves (name is unique)', a2.form && !a2.refused)

    const a3 = await load(`  ${OK_PROP}  `)
    chk('A3 surrounding whitespace is trimmed, not fatal', a3.form && !a3.refused)

    const a4 = await load(OK_PROP.toUpperCase(), OK_CO.toLowerCase())
    chk('A4 case differences still resolve', a4.form && !a4.refused)
    // 🔴 NOT an absence check. Next serializes the request URL into the
    // RSC flight payload, so the TYPED spelling is legitimately present
    // in the document; asserting it absent failed for a reason that was
    // nothing to do with the fix. What matters is that the canonical
    // name is what the page SHOWS and what the fallback link carries.
    chk('A4 🔴 ...and the visible heading is the DATABASE spelling',
      new RegExp(`>\\s*${OK_PROP}\\s*<`).test(a4.html), 'canonical name not in a text node')
    chk('A4 🔴 ...and the Register fallback carries the canonical name',
      a4.html.includes(encodeURIComponent(OK_PROP)),
      'the fallback would send them to /register for a differently-spelled property')

    // 🔴 A valid scan must not write an audit row — otherwise every
    // resident A1 onboards this week adds one and the bad_link rows
    // become unfindable.
    const beforeOk = idsOf(await allRows())
    await load(OK_PROP, OK_CO)
    chk('A5 🔴 a resolved link writes NO audit row',
      (await newRowsSince(beforeOk)).length === 0)

    // ── B. the two real Dec 4 strings ──────────────────────────────
    console.log('\n── B. the strings that actually failed ──')
    for (const raw of ['Nantucket$20 ats20Fannins20Station', 'Nantucket520']) {
      const r = await load(raw, 'A1 Wrecker llc')
      chk(`B  ${JSON.stringify(raw)} → refused`, r.refused, `form=${r.form}`)
      chk(`B  ${JSON.stringify(raw)} → 🔴 NO email form`, !r.form)
    }

    // ── C. everything else that must not resolve ───────────────────
    console.log('\n── C. the other ways a link fails ──')
    const dead1 = await load(DEAD_PROP, OK_CO)
    chk('C1 🔴 an INACTIVE property is a bad link', dead1.refused && !dead1.form)

    const wrongCo = await load(OK_PROP, 'Demo Company')
    chk('C2 right property, WRONG company → refused', wrongCo.refused && !wrongCo.form)

    // 🔴 THE ESCAPE TEST. A PARTIAL wildcard is the dangerous one: it
    // matches exactly one real property and would hand the visitor a
    // working form for a property nobody named. A bare % matches
    // everything and merely reads as ambiguous, which is why C4/C5
    // exist and not just C3. Proven by mutation 2026-12-04: drop
    // escapeIlikeValue and C4 + C5 resolve.
    const pct = await load('%')
    chk('C3 a bare % does not resolve', !pct.form, `form=${pct.form}`)
    const pct2 = await load('%Legacy%', OK_CO)
    chk('C4 🔴 %Legacy% does NOT resolve (ilike escaped)', pct2.refused && !pct2.form,
      `form=${pct2.form}`)
    const under = await load(OK_PROP.replace(/ /g, '_'))
    chk('C5 🔴 _ as a single-char wildcard does NOT resolve', under.refused && !under.form,
      `form=${under.form}`)

    const partial = await load('Test Legacy')
    chk('C6 a partial name is not a match', partial.refused && !partial.form)

    // ── D. the no-property screen is its own thing ─────────────────
    console.log('\n── D. a link with no property at all ──')
    const none = await load(null)
    chk('D1 no param → the "incomplete" screen, not the resolver refusal',
      none.missing && !none.form, `missing=${none.missing} refused=${none.refused}`)
    const blank = await load('   ')
    chk('D2 a whitespace-only param lands there too', blank.missing && !blank.form)
    const beforeBlank = idsOf(await allRows())
    await load(null)
    chk('D3 🔴 ...and writes NO audit row (no free way to grow the table)',
      (await newRowsSince(beforeBlank)).length === 0)

    // ── E. the audit row ───────────────────────────────────────────
    console.log('\n── E. the audit row ──')
    const uniq = `${STAMP}-nosuch`
    const beforeE = idsOf(await allRows())
    const bad = await load(uniq, OK_CO)
    chk('E1 the probe link is refused', bad.refused && !bad.form)
    const rows = await newRowsSince(beforeE)
    chk('E2 🔴 EXACTLY ONE audit row was written', rows.length === 1, `${rows.length} row(s)`)
    const nv = (rows[0]?.new_values ?? {}) as any
    chk('E3 ...with outcome bad_link', nv.outcome === 'bad_link', String(nv.outcome))
    chk('E4 ...carrying the RAW param', nv.raw_property === uniq, String(nv.raw_property))
    chk('E5 ...and the raw company', nv.raw_company === OK_CO, String(nv.raw_company))
    chk('E6 ...and the counts that tell a typo from a deactivation',
      nv.active_matches === 0 && nv.inactive_matches === 0,
      `active=${nv.active_matches} inactive=${nv.inactive_matches}`)

    const beforeDead = idsOf(await allRows())
    await load(DEAD_PROP, OK_CO)
    const deadNew = await newRowsSince(beforeDead)
    const dnv = (deadNew[0]?.new_values ?? {}) as any
    chk('E7 🔴 a deactivated property is logged with inactive_matches > 0',
      deadNew.length === 1 && dnv.raw_property === DEAD_PROP
        && dnv.inactive_matches > 0 && dnv.active_matches === 0,
      `${deadNew.length} new row(s) active=${dnv.active_matches} inactive=${dnv.inactive_matches}`)

    const beforeLong = idsOf(await allRows())
    await load(`${STAMP}-${'z'.repeat(5000)}`)
    const longNew = await newRowsSince(beforeLong)
    const stored = String((longNew[0]?.new_values as any)?.raw_property ?? '')
    chk('E8 exactly one row for the oversized param', longNew.length === 1,
      `${longNew.length} new row(s)`)
    chk('E8 🔴 a 5000-char param is CLIPPED before it is stored',
      stored.startsWith(STAMP) && stored.length <= MAX_RAW_EXPECTED + 1,
      `stored ${stored.length} chars`)
  } finally {
    if (srv) { console.log('\nstopping server…'); await srv.stop() }
  }

  // ── F. source ──────────────────────────────────────────────────────
  console.log('\n── F. the page and the resolver, comments stripped ──')
  const page = code('app/claim/page.tsx')
  const lib = code('app/lib/claim-link-resolve.ts')
  const form = code('app/claim/ClaimForm.tsx')
  const rawPage = readFileSync('app/claim/page.tsx', 'utf-8')

  chk('F1 the refusal copy is the ruling, verbatim',
    /This setup link is incomplete or out of date\. Please scan the &ldquo;Set Up Your\s+Login&rdquo; QR code at your leasing office\./.test(rawPage))
  const badIdx = page.indexOf("link.kind === 'bad_link'")
  chk('F2 the page branches on a bad link', badIdx > 0)
  chk('F3 🔴 the refusal offers no Register link to carry the bad param forward',
    !/registerHref|register here/i.test(page.slice(badIdx, page.indexOf('ClaimForm'))))
  // 🔴 `unverified` appears in page.tsx only in a COMMENT, so a check
  // for the word passes on prose and fails once comments are stripped —
  // which is exactly what happened when this gate was first written.
  // The behaviour lives in the fall-through: anything that is neither
  // bad_link nor resolved renders the form with the raw param, i.e.
  // exactly what the page did before the check existed.
  chk('F4 🔴 an unverified read renders the FORM, not the refusal',
    /link\.kind === 'resolved' \? link\.property : rawProperty/.test(page)
    && /link\.kind === 'resolved' \? link\.company : rawCompany/.test(page))
  chk('F4b ...and `unverified` is a real variant of the resolver union',
    /kind: 'unverified'/.test(lib))
  chk('F5 🔴 the page is a SERVER component (no use client)',
    !/^'use client'/m.test(rawPage))
  chk('F6 ...and awaits searchParams, which is a Promise in Next 16',
    /await searchParams/.test(page))
  chk('F7 the form is a client component taking props, not reading the param',
    /^'use client'/m.test(readFileSync('app/claim/ClaimForm.tsx', 'utf-8'))
    && !/useSearchParams/.test(form))

  chk('F8 🔴 the resolver escapes the property before ilike',
    /\.ilike\('name', escapeIlikeValue\(/.test(lib))
  chk('F9 🔴 ...and the company too',
    /\.ilike\('company', escapeIlikeValue\(/.test(lib))
  chk('F10 exactly-one-ACTIVE is the resolve condition', /active\.length === 1/.test(lib))
  chk('F11 🔴 a read error yields unverified, never bad_link',
    /if \(error\)[\s\S]{0,400}kind: 'unverified'/.test(lib))
  chk('F12 the resolver is server-only (it uses the service client)',
    /createSupabaseServiceClient/.test(lib))
  chk('F13 no claim/resolve API route survives the refactor',
    !require('fs').existsSync('app/api/register/claim/resolve/route.ts'))

  console.log(`\n${'─'.repeat(60)}`)
  if (ran < EXPECTED_MIN) {
    console.log(`🔴 NOTHING WAS VERIFIED: only ${ran} of ${EXPECTED_MIN}+ assertions executed.`)
    console.log('   Setup or the server threw. Do not read this run as a result.')
    process.exit(2)
  }
  if (fails > 0) { console.log(`🔴 ${fails} FAILED of ${ran} assertions.`); process.exit(1) }
  console.log(`✅ all green — ${ran} assertions executed, 0 failed.`)
}

main().catch(e => { console.error('🔴 THREW, nothing verified:', e); process.exit(2) })
