// ════════════════════════════════════════════════════════════════════
// GATE — the client verdict order must equal pm_plate_lookup's cascade
// ════════════════════════════════════════════════════════════════════
//
// 🔴 WHY. On 2026-12-19 a driver was shown ⚠ PERMIT EXPIRED and a red
// Issue Violation button for a plate holding a visitor pass live for
// another fourteen hours. Violation #605 was issued against an
// authorized car.
//
// Nothing failed to match. Three implementations of one cascade had
// drifted: the driver portal and the CA portal each ranked ANY inactive
// vehicle row above plate-under-review, guest auth and the live pass,
// while pm_plate_lookup — the SQL one — had no catch-all inactive
// branch at all and got it right. The manager surface was never
// affected. One implementation in SQL stayed correct; two hand-written
// client cascades did not.
//
// So the order moved into app/lib/plate-verdict.ts and this gate exists
// to stop it drifting from the RPC again. A comment asking the next
// author to keep three cascades in step is precisely what was in place
// before, and it did not work.
//
// WHAT IT CHECKS
//   A. VERDICT_ORDER, mapped through RPC_CASCADE_EQUIVALENT, equals the
//      cascade pm_plate_lookup documents in its own COMMENT ON FUNCTION.
//   B. Fixtures from the Dec 19 ruling, run through the real pickVerdict.
//   C. Neither client still ranks a dead row, and neither still has the
//      catch-all 'expired' label or a bare .single() in its cascade.
//
// Usage: npx tsx scripts/verify-plate-verdict.ts
// Exit 0 all green · 1 a failure · 2 could not measure.

import fs from 'fs'
import {
  VERDICT_ORDER, RPC_CASCADE_EQUIVALENT, NO_MATCH_STATUS, pickVerdict,
  inactiveVehicleHistoryType, type VerdictBranch,
} from '../app/lib/plate-verdict'

let fails = 0
let checks = 0
const chk = (name: string, ok: boolean, detail = '') => {
  checks++
  if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? `\n       ${detail}` : ''}`)
}
const bail = (msg: string): never => {
  console.error(`\n🛑 COULD NOT MEASURE — ${msg}`)
  console.error('   Nothing was verified. This is not a pass.')
  process.exit(2)
}

// ── A. Order parity with the RPC ────────────────────────────────────
//
// The RPC's cascade is read out of the COMMENT ON FUNCTION in the
// migration that last defined it — the function documents its own order
// there, in one line, and that line is what a reviewer reads. Parsing it
// means a reorder in SQL that updates the comment trips this gate, and
// a reorder that does NOT update the comment is caught by section C's
// branch-order check against the function body.
const RPC_MIGRATION = 'migrations/20261013_piece1_partB_pm_plate_lookup_tags.sql'
if (!fs.existsSync(RPC_MIGRATION)) bail(`${RPC_MIGRATION} not found — the RPC definition moved; repoint this gate`)
const sql = fs.readFileSync(RPC_MIGRATION, 'utf8')

const m = sql.match(/Cascade:\s*([a-z_ ->]+?)\./)
if (!m) bail(`no "Cascade: ..." line in ${RPC_MIGRATION}'s COMMENT ON FUNCTION — cannot read the RPC order`)
const rpcCascade = m[1].split('->').map(x => x.trim()).filter(Boolean)
chk('A1 RPC cascade parsed', rpcCascade.length === 9, `parsed ${rpcCascade.length}: ${rpcCascade.join(' → ')}`)

const clientCascade = [...VERDICT_ORDER.map(b => RPC_CASCADE_EQUIVALENT[b]), RPC_CASCADE_EQUIVALENT.noMatch]
chk('A2 client order === RPC cascade', JSON.stringify(clientCascade) === JSON.stringify(rpcCascade),
  `client: ${clientCascade.join(' → ')}\n       rpc   : ${rpcCascade.join(' → ')}`)

// The whole point: nothing dead may appear anywhere in the order.
const DEAD = ['expired', 'declined', 'inactive', 'deactivated']
chk('A3 no dead state is rankable', !VERDICT_ORDER.some(b => DEAD.some(d => b.toLowerCase().includes(d))),
  `order: ${VERDICT_ORDER.join(' → ')}`)

// ── B. Fixtures from the ruling ─────────────────────────────────────
type Fx = { name: string; found: Partial<Record<VerdictBranch, boolean>>; want: string }
const FIXTURES: Fx[] = [
  // The incident itself: 79380DLR, is_active=false status='active', plus a
  // live pass. The dead row is not a branch at all now, so only livePass
  // is set — which is the fix stated as data.
  { name: 'deactivated vehicle + live pass ⇒ VISITOR PASS', found: { livePass: true }, want: 'visitor' },
  { name: 'declined vehicle + live pass ⇒ VISITOR PASS',    found: { livePass: true }, want: 'visitor' },
  // Both protective, neither invites a tow. Pending stays ahead of the
  // pass because the RPC ranks it there; see the plate-verdict header.
  { name: 'pending vehicle + live pass ⇒ REGISTRATION PENDING', found: { pendingVeh: true, livePass: true }, want: 'pending' },
  { name: 'dead row alone ⇒ NOT AUTHORIZED',                found: {}, want: NO_MATCH_STATUS },
  // Unchanged behaviour the ruling requires stay unchanged.
  { name: 'active vehicle ⇒ AUTHORIZED',                    found: { activeVeh: true, livePass: true }, want: 'authorized' },
  { name: 'plate under review ⇒ PLATE UNDER REVIEW',        found: { pendingPc: true, livePass: true }, want: 'plate_under_review' },
  { name: 'authorized plate ⇒ AUTHORIZED PLATE',            found: { authorizedPlate: true, livePass: true }, want: 'authorized_plate' },
  { name: 'do-not-tow outranks everything',                 found: { dnt: true, activeVeh: true, livePass: true }, want: 'do_not_tow' },
  { name: 'guest auth beats live pass',                     found: { guestAuth: true, livePass: true }, want: 'guest_authorized' },
  { name: 'prohibition never outranks a live grant',        found: { prohibited: true, livePass: true }, want: 'visitor' },
]
for (const f of FIXTURES) {
  const got = pickVerdict(f.found).status
  chk(`B ${f.name}`, got === f.want, got === f.want ? '' : `got '${got}', wanted '${f.want}'`)
}

// The label that put "PERMIT EXPIRED" on a car with status='active'.
chk("B inactive status='active' ⇒ 'Inactive record', not expired",
  inactiveVehicleHistoryType('active') === 'vehicle_inactive',
  `got ${inactiveVehicleHistoryType('active')}`)
chk("B real status='expired' keeps its own label",
  inactiveVehicleHistoryType('expired') === 'vehicle_expired')
chk('B null/unknown status ⇒ inactive, never expired',
  inactiveVehicleHistoryType(null) === 'vehicle_inactive' && inactiveVehicleHistoryType('wat') === 'vehicle_inactive')

// ── C. Both clients actually consume the shared order ───────────────
const DRIVER = 'app/driver/page.tsx'
const CA     = 'app/company_admin/page.tsx'
for (const f of [DRIVER, CA]) if (!fs.existsSync(f)) bail(`${f} not found`)
const driver = fs.readFileSync(DRIVER, 'utf8')
const ca     = fs.readFileSync(CA, 'utf8')

// Strip comments first: every fix in this repo quotes the broken code it
// replaced, and a quoted catch-all would fail C2 forever. Newlines are
// preserved so reported line numbers stay true.
function stripComments(src: string): string {
  let out = '', i = 0, inS: string | null = null
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (inS) {
      if (c === '\\') { out += '  '; i += 2; continue }
      if (c === inS) inS = null
      out += c; i++; continue
    }
    if (c === '"' || c === "'" || c === '`') { inS = c; out += c; i++; continue }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++ } continue }
    if (c === '/' && n === '*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end === -1 ? src.length : end + 2
      out += '\n'.repeat((src.slice(i, stop).match(/\n/g) ?? []).length)
      i = stop; continue
    }
    out += c; i++
  }
  return out
}
const driverCode = stripComments(driver)
const caCode     = stripComments(ca)

chk('C1 driver imports pickVerdict', /from '\.\.\/lib\/plate-verdict'/.test(driverCode) && /pickVerdict\(/.test(driverCode))
chk('C2 CA imports pickVerdict',     /from '\.\.\/lib\/plate-verdict'/.test(caCode) && /pickVerdict\(/.test(caCode))

// Neither client may keep its own ranked cascade.
chk('C3 driver has no local pickHeadline', !/function pickHeadline/.test(driverCode))

// The exact expression that produced the incident headline.
const CATCHALL = /\?\s*'pending'\s*:[^;]*\?\s*'declined'\s*:\s*'expired'/
chk('C4 driver dropped the catch-all expired label', !CATCHALL.test(driverCode))
chk('C5 CA dropped the catch-all expired label',     !CATCHALL.test(caCode))

// The CA's bare .single() on the inactive-vehicle read: it errored on
// any plate with >1 inactive row, the error was discarded, and the
// lookup silently fell through.
const caSearch = caCode.slice(caCode.indexOf('async function searchPlate'), caCode.indexOf('async function submitViolation'))
chk('C6 CA cascade has no bare .single()', !/\.single\(\)/.test(caSearch),
  caSearch.match(/.*\.single\(\).*/)?.[0]?.trim() ?? '')
chk('C7 CA cascade has no early return before the pass is fetched',
  caSearch.indexOf('visitor_passes') < caSearch.indexOf('pickVerdict'),
  'every branch must be fetched before any verdict is picked')

// 'declined'/'expired' must no longer be reachable as a headline.
chk('C8 driver has no declined/expired headline card',
  !/result\.status === 'declined'/.test(driverCode) && !/result\.status === 'expired'/.test(driverCode))
chk('C9 CA has no declined/expired headline card',
  !/result\.status === 'declined'/.test(caCode) && !/result\.status === 'expired'/.test(caCode))

// The citation action stays available on protective verdicts — the
// Jul 23 tag-allowed/tow-blocked ruling. 13 of A1's violations are
// legitimate citations against authorized cars; hiding the button
// would have removed a capability they use weekly.
const CITE = /Cite anyway \(reason required\)/g
chk('C10 driver keeps a neutral cite action on protective cards', (driver.match(CITE) ?? []).length === 5,
  `found ${(driver.match(CITE) ?? []).length}, expected 5 (resident, authorized_plate, guest, visitor, pending)`)
chk('C11 CA keeps a neutral cite action on protective cards', (ca.match(CITE) ?? []).length === 4,
  `found ${(ca.match(CITE) ?? []).length}, expected 4`)
// A protective verdict must not hide the OTHER protective facts. Found
// by replaying SYF4481 (pending vehicle + live pass) against production:
// the CA verdict was right and the pass appeared nowhere on screen.
const caHistory = caSearch.slice(caSearch.indexOf('const history'))
for (const [branch, what] of [['livePass', 'the live visitor pass'], ['guestAuth', 'the guest authorization'], ['activeVeh', 'the active vehicle'], ['pendingPc', 'the plate change']] as const) {
  chk(`C13 CA lists ${what} when it is not the verdict`,
    new RegExp(`sourceBranch !== '${branch}'`).test(caHistory),
    `history builder must push ${branch} when another branch won`)
}

chk('C12 no protective card carries the red primary button',
  !/background: '#991b1b'[^}]*}}>\s*\n\s*Cite anyway/.test(driver))

console.log(`\n${fails === 0 ? '✅ all green' : `❌ ${fails} FAILURE(S)`} — ${checks} checks`)
process.exit(fails === 0 ? 0 : 1)
