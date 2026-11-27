// ════════════════════════════════════════════════════════════════════
// verify:accountgate — a failed READ must never read as "cancelled"
// ════════════════════════════════════════════════════════════════════
//
// Gates the 2026-11-26 fix. A1's main company admin was shown
// /account-cancelled while A1 was active and paying, because the gate's
// companies SELECT discarded its error and the fail-closed branch could
// not tell "no such company" from "could not ask".
//
// The four things Jose ruled this must prove:
//   1. genuinely cancelled / suspended companies route exactly as today
//   2. an active company still loads
//   3. a FORCED read error lands on the retry → neutral state, and
//      NEVER /account-cancelled
//   4. all four portals are covered
//
// Part A executes the real state machine against a stub client, so the
// read-error paths are exercised rather than described. Part B executes
// the real routing function. Part C is source-level, and per the
// standing lesson it strips comments FIRST — this fix's own comments
// quote both `/account-cancelled` and the old discarded-error shape, so
// an uncommented check would pass on prose.
//
// Run: npx tsx scripts/verify-account-state-gate.ts   (no DB, no server)

import { readFileSync } from 'fs'
import { readCompanyGateRow, unverifiedHref, ACCOUNT_UNVERIFIED_PATH } from '../app/lib/account-state-read'
import { gateAccountState } from '../app/lib/account-state'

let fails = 0
let ran = 0
const EXPECTED_MIN = 67 // established by RUNNING the gate, not by grepping it

function chk(name: string, ok: boolean, detail = '') {
  ran++
  if (ok) console.log(`✅ ${name}`)
  else { fails++; console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`) }
}

// ── the stub client ─────────────────────────────────────────────────
// Records what the helper did: how many company reads, how many
// refreshSession calls, and what it tried to write to audit_logs.
type Leg = { data: any; error: any }
function stub(legs: Leg[], opts: { auditThrows?: boolean } = {}) {
  const calls = { reads: 0, refreshes: 0, audits: [] as any[] }
  const client: any = {
    from(table: string) {
      if (table === 'audit_logs') {
        return {
          insert: async (row: any) => {
            if (opts.auditThrows) throw new Error('audit insert refused')
            calls.audits.push(row)
            return { error: null }
          },
        }
      }
      return {
        select: () => ({
          ilike: () => ({
            maybeSingle: async () => {
              const leg = legs[Math.min(calls.reads, legs.length - 1)]
              calls.reads++
              return leg
            },
          }),
        }),
      }
    },
    auth: {
      refreshSession: async () => { calls.refreshes++; return { data: {}, error: null } },
    },
  }
  return { client, calls }
}

const ROW = {
  id: 7, name: 'A1 Parking', display_name: 'A1',
  account_state: 'active', past_due_grace_until: null, bulk_onboarding_enabled: true,
}
const OK: Leg = { data: ROW, error: null }
const EMPTY: Leg = { data: null, error: null }
const ERR: Leg = { data: null, error: { code: '42501', message: 'permission denied for table companies' } }
const COLS = 'id, name, display_name, account_state, past_due_grace_until'

async function partA() {
  console.log('\n━━━ Part A — the read, executed ━━━')

  // A1. The happy path is untouched: one read, no refresh, no audit row.
  {
    const { client, calls } = stub([OK])
    const r = await readCompanyGateRow(client, 'A1 Parking', 'company_admin', COLS)
    chk('A1  row found → kind=row', r.kind === 'row', `got ${r.kind}`)
    chk('A1  the row is passed through intact',
      r.kind === 'row' && r.row.account_state === 'active' && r.row.id === 7)
    chk('A1  exactly one read, no refresh', calls.reads === 1 && calls.refreshes === 0,
      `reads=${calls.reads} refreshes=${calls.refreshes}`)
    chk('A1  a successful read writes NO failure row', calls.audits.length === 0)
  }

  // A2. No row and NO error is the genuine orphan — terminal, as ruled.
  {
    const { client, calls } = stub([EMPTY])
    const r = await readCompanyGateRow(client, 'Ghost Co', 'manager', COLS)
    chk('A2  no row + no error → kind=absent (stays terminal)', r.kind === 'absent', `got ${r.kind}`)
    chk('A2  no retry on a clean empty', calls.reads === 1 && calls.refreshes === 0)
    chk('A2  no failure row for a clean empty', calls.audits.length === 0)
  }

  // A3. 🔴 THE INCIDENT. Error, then the refreshed read succeeds. This is
  // the hard refresh the admin performed by hand, performed for them.
  {
    const { client, calls } = stub([ERR, OK])
    const r = await readCompanyGateRow(client, 'A1 Parking', 'company_admin', COLS, 'ca@example.com')
    chk('A3  error → refresh → success returns the ROW', r.kind === 'row', `got ${r.kind}`)
    chk('A3  refreshSession called exactly ONCE', calls.refreshes === 1, `got ${calls.refreshes}`)
    chk('A3  exactly two reads (one retry, not a loop)', calls.reads === 2, `got ${calls.reads}`)
    chk('A3  the recovery is counted', calls.audits.length === 1)
    const a = calls.audits[0]
    chk('A3  counted as ACCOUNT_STATE_READ_FAILED', a?.action === 'ACCOUNT_STATE_READ_FAILED', a?.action)
    chk('A3  the count carries the portal', a?.new_values?.portal === 'company_admin')
    chk('A3  the count carries the error code', a?.new_values?.code === '42501', a?.new_values?.code)
    chk('A3  the count says the retry SUCCEEDED', a?.new_values?.recovered === true)
  }

  // A4. 🔴 Both legs fail. The user must land neutral, never cancelled.
  {
    const { client, calls } = stub([ERR, ERR])
    const r = await readCompanyGateRow(client, 'A1 Parking', 'driver', COLS)
    chk('A4  error → refresh → error → kind=unverified', r.kind === 'unverified', `got ${r.kind}`)
    chk('A4  kind is NOT absent (which is what routes to cancelled)', r.kind !== 'absent')
    chk('A4  the code is preserved for the count', r.kind === 'unverified' && r.code === '42501')
    chk('A4  one refresh, two reads — it does not spin', calls.refreshes === 1 && calls.reads === 2)
    chk('A4  the unrecovered failure is counted', calls.audits.length === 1)
    chk('A4  counted with recovered=false', calls.audits[0]?.new_values?.recovered === false)
    chk('A4  counted against the asking portal', calls.audits[0]?.new_values?.portal === 'driver')
  }

  // A5. Error, then a recovered session that finds no row. Once we can
  // read, an empty result is an honest answer: orphan, terminal.
  {
    const { client } = stub([ERR, EMPTY])
    const r = await readCompanyGateRow(client, 'Ghost Co', 'resident', COLS)
    chk('A5  error → refresh → genuinely empty → absent', r.kind === 'absent', `got ${r.kind}`)
  }

  // A6. A failed COUNT must not become a failed login.
  {
    const { client } = stub([ERR, ERR], { auditThrows: true })
    let threw = false
    let r: any = null
    try { r = await readCompanyGateRow(client, 'A1 Parking', 'manager', COLS) } catch { threw = true }
    chk('A6  an audit insert that throws does not escape', !threw)
    chk('A6  and the verdict is still unverified', r?.kind === 'unverified', `got ${r?.kind}`)
  }

  // A7. An error object with no code still produces a usable count.
  {
    const { client, calls } = stub([{ data: null, error: { message: 'network' } }, { data: null, error: { message: 'network' } }])
    const r = await readCompanyGateRow(client, 'A1 Parking', 'manager', COLS)
    chk('A7  a codeless error → unverified with code "unknown"',
      r.kind === 'unverified' && r.code === 'unknown', r.kind === 'unverified' ? r.code : r.kind)
    chk('A7  and it is still counted', calls.audits.length === 1)
  }

  // A8. The neutral href is the neutral page, and carries the portal.
  for (const p of ['company_admin', 'manager', 'driver', 'resident'] as const) {
    chk(`A8  unverifiedHref('${p}') → neutral page, not cancelled`,
      unverifiedHref(p).startsWith(ACCOUNT_UNVERIFIED_PATH) &&
      unverifiedHref(p).includes(`from=${p}`) &&
      !unverifiedHref(p).includes('cancelled'),
      unverifiedHref(p))
  }
}

async function partB() {
  console.log('\n━━━ Part B — routing is unchanged, executed ━━━')
  chk('B1  cancelled still routes to /account-cancelled',
    JSON.stringify(gateAccountState('cancelled')) ===
    JSON.stringify({ kind: 'redirect', href: '/account-cancelled', reason: 'cancelled' }),
    JSON.stringify(gateAccountState('cancelled')))
  chk('B2  suspended still routes to /account-suspended',
    JSON.stringify(gateAccountState('suspended')) ===
    JSON.stringify({ kind: 'redirect', href: '/account-suspended', reason: 'suspended' }),
    JSON.stringify(gateAccountState('suspended')))
  chk('B3  active still loads the portal', gateAccountState('active').kind === 'allow')
  chk('B4  past_due still allows with the banner',
    gateAccountState('past_due').kind === 'allow_with_banner')
  chk('B5  configuring still routes to activation',
    gateAccountState('configuring').kind === 'redirect')
}

// ── Part C — the call sites ─────────────────────────────────────────
// Comments stripped FIRST: this fix's own comments quote the strings
// being asserted, so an uncommented check would pass on prose.
function code(path: string): string {
  return readFileSync(path, 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(l => {
      // Drop // comments, but not a // inside a string literal (href
      // values, import paths). Cheap and sufficient for these files.
      const i = l.indexOf('//')
      if (i < 0) return l
      const before = l.slice(0, i)
      const quotes = (before.match(/['"`]/g) || []).length
      return quotes % 2 === 0 ? before : l
    })
    .join('\n')
}

function partC() {
  console.log('\n━━━ Part C — the call sites, comments stripped ━━━')

  const ca = code('app/company_admin/page.tsx')
  const pg = code('app/lib/portal-account-gate.ts')

  // C1. Both gates go through the shared read. One copy of the logic.
  chk('C1  CA gate calls readCompanyGateRow', ca.includes('readCompanyGateRow('))
  chk('C1  evaluatePortalGate calls readCompanyGateRow', pg.includes('readCompanyGateRow('))

  // C2. 🔴 No discarded-error read is left in either gate. This is the
  // defect itself, so it is matched on shape, not on a comment.
  for (const [n, s] of [['CA page', ca], ['portal gate', pg]] as const) {
    const discarded = /const\s*\{\s*data:\s*companyRow\s*\}\s*=\s*await\s+supabase/.test(s)
    chk(`C2  ${n} has NO discarded-error companies read left`, !discarded)
  }

  // C3. In both gates the unverified branch is handled, and it routes to
  // the neutral page — asserted by POSITION, so a branch that fell
  // through to the cancelled redirect would fail.
  for (const [n, s, portal] of [
    ['CA page', ca, "unverifiedHref('company_admin')"],
    ['portal gate', pg, 'unverifiedHref(portalOf(userRole))'],
  ] as const) {
    const u = s.indexOf("read.kind === 'unverified'")
    const href = s.indexOf(portal)
    const cancelled = s.indexOf("'/account-cancelled'")
    chk(`C3  ${n} branches on kind==='unverified'`, u > 0)
    chk(`C3  ${n} sends it to the neutral page`, href > 0, portal)
    chk(`C3  ${n} handles unverified BEFORE the cancelled redirect`,
      u > 0 && cancelled > 0 && u < cancelled, `unverified@${u} cancelled@${cancelled}`)
    // The neutral redirect must be nearer the branch than the cancelled
    // one is — i.e. the branch's own body is the neutral href.
    chk(`C3  ${n} neutral href is inside the unverified branch`,
      href > u && href < cancelled, `href@${href}`)
  }

  // C4. 🔴 Never a sign-out on the unverified path. The session is what
  // the retry needs. Asserted by distance: the nearest signOut must not
  // sit between the branch and its redirect.
  for (const [n, s] of [['CA page', ca], ['portal gate', pg]] as const) {
    const u = s.indexOf("read.kind === 'unverified'")
    const seg = s.slice(u, s.indexOf("'/account-cancelled'"))
    chk(`C4  ${n} does not signOut on the unverified path`, !/signOut/.test(seg))
  }

  // C5. The cancelled path keeps its signOut — unchanged behaviour for a
  // company that genuinely IS cancelled.
  chk('C5  CA still signs out a genuinely cancelled company',
    /reason === 'cancelled'\) await supabase\.auth\.signOut\(\)/.test(ca))

  // C6. All four portals. The union, the mapping, and the three customer
  // portals actually calling the shared gate.
  const asr = code('app/lib/account-state-read.ts')
  for (const p of ['company_admin', 'manager', 'driver', 'resident']) {
    chk(`C6  GatePortal covers '${p}'`, new RegExp(`GatePortal[\\s\\S]{0,200}'${p}'`).test(asr))
  }
  chk('C6  portalOf maps driver/resident/company_admin, defaults manager',
    /userRole === 'driver'/.test(pg) && /userRole === 'resident'/.test(pg) &&
    /userRole === 'company_admin'/.test(pg) && /return 'manager'/.test(pg))
  for (const [portal, file] of [
    ['manager', 'app/manager/page.tsx'],
    ['driver', 'app/driver/page.tsx'],
    ['resident', 'app/resident/page.tsx'],
  ] as const) {
    chk(`C6  the ${portal} portal routes through evaluatePortalGate`,
      code(file).includes('evaluatePortalGate('))
  }

  // C7. The neutral page must open when auth is the shaky thing.
  const mw = code('middleware.ts')
  chk('C7  /account-unverified is in middleware publicPaths',
    new RegExp(`publicPaths[\\s\\S]{0,600}'${ACCOUNT_UNVERIFIED_PATH}'`).test(mw))
  chk('C7  robots disallows it', code('app/robots.ts').includes(ACCOUNT_UNVERIFIED_PATH))
  chk('C7  the inactivity watcher skips it',
    code('app/components/InactivityWatcher.tsx').includes(ACCOUNT_UNVERIFIED_PATH))

  // C8. The page says the honest thing and does not sign anyone out.
  const page = readFileSync('app/account-unverified/page.tsx', 'utf-8')
  chk('C8  the page never signs the user out', !/signOut/.test(code('app/account-unverified/page.tsx')))
  chk("C8  it says it couldn't verify", /couldn&apos;t verify your account/.test(page))
  chk('C8  it offers the retry button', /Try again/.test(page))
  chk('C8  it denies a subscription problem outright',
    /not a problem with your subscription/.test(page))
  chk('C8  it never uses the word cancelled', !/cancel/i.test(code('app/account-unverified/page.tsx')))
}

async function main() {
  console.log('verify:accountgate — a failed read is not a verdict')
  await partA()
  await partB()
  partC()

  console.log(`\n${'─'.repeat(60)}`)
  // 🔴 Standing lesson: a gate whose setup throws can look mostly green
  // when some of its checks read source files. Part C would pass on its
  // own. Assert the count actually REACHED.
  if (ran < EXPECTED_MIN) {
    console.log(`🔴 NOTHING WAS VERIFIED: only ${ran} of ${EXPECTED_MIN}+ assertions executed.`)
    console.log('   Part A or B threw. Do not read this run as a result.')
    process.exit(2)
  }
  if (fails > 0) {
    console.log(`🔴 ${fails} FAILED of ${ran} assertions.`)
    process.exit(1)
  }
  console.log(`✅ all green — ${ran} assertions executed, 0 failed.`)
}

main().catch(e => { console.error('🔴 THREW, nothing verified:', e); process.exit(2) })
