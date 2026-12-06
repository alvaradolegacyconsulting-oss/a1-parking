// ════════════════════════════════════════════════════════════════════
// verify:residentsread — the Dec 6 property-switch fix, by execution
// ════════════════════════════════════════════════════════════════════
// Part A EXECUTES the real classifyResidentsRead against a truth table.
// Part B is a source check on the manager page, because the decision
// being right is worth nothing if the page stopped consulting it, or if
// the state tag it is handed is written from the wrong place.
//
// 🔴 WHY BOTH HALVES. The bug this closes was never a wrong comparison —
// it was a comparison fed the wrong input (`residents.length`, a stale
// closure read, instead of a synchronous tag). A truth table over the
// pure function cannot see that mistake return, because the mistake is
// at the CALL SITE. Part B is therefore not belt-and-braces; it is the
// half that covers the actual defect.
//
// No database, no Supabase, no dev server. Pure + source text.
//
// Usage: npm run verify:residentsread

import fs from 'fs'
import {
  classifyResidentsRead,
  type ResidentsStateTag,
} from '../app/lib/residents-read-state'

let fails = 0
let checks = 0
const chk = (n: string, ok: boolean, d = '') => {
  checks++
  if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`)
}

const ALDEN = 'Alden Park at Kingsland'
const MCCLENDON = 'Mcclendon Park Village'

// ── Part A — the decision, executed ─────────────────────────────────
console.log('── A. classifyResidentsRead truth table ──')

type Case = {
  name: string
  tag: ResidentsStateTag
  property: string
  rows: number
  want: 'ok' | 'unexpectedly_empty'
  why: string
}

const CASES: Case[] = [
  {
    name: 'A1. THE DEC 6 BUG: populated → empty property',
    tag: { property: ALDEN, rows: 277 },
    property: MCCLENDON,
    rows: 0,
    want: 'ok',
    why: 'the 277 rows are Alden\'s; they say nothing about McClendon',
  },
  {
    name: 'A2. THE SIGNAL KEPT: same property, had rows, now zero',
    tag: { property: ALDEN, rows: 277 },
    property: ALDEN,
    rows: 0,
    want: 'unexpectedly_empty',
    why: 'RLS denial / scope drift signature — must still fire',
  },
  {
    name: 'A3. cold load on an empty property',
    tag: null,
    property: MCCLENDON,
    rows: 0,
    want: 'ok',
    why: 'nothing to compare against; empty is authoritative',
  },
  {
    name: 'A4. same property, empty before and empty now',
    tag: { property: MCCLENDON, rows: 0 },
    property: MCCLENDON,
    rows: 0,
    want: 'ok',
    why: 'still empty is not suspicious',
  },
  {
    name: 'A5. rows came back',
    tag: { property: ALDEN, rows: 277 },
    property: ALDEN,
    rows: 277,
    want: 'ok',
    why: 'nothing to infer when the read is non-empty',
  },
  {
    name: 'A6. empty → populated (the reverse switch)',
    tag: { property: MCCLENDON, rows: 0 },
    property: ALDEN,
    rows: 277,
    want: 'ok',
    why: 'McClendon → Nantucket must render Nantucket',
  },
  {
    name: 'A7. case/whitespace variant is the SAME property',
    tag: { property: ALDEN, rows: 277 },
    property: `  ${ALDEN.toUpperCase()} `,
    rows: 0,
    want: 'unexpectedly_empty',
    why: 'query matches with .ilike(); comparing raw would retire the signal',
  },
  {
    name: 'A8. a DIFFERENT property is not a case variant',
    tag: { property: ALDEN, rows: 277 },
    property: 'Alden Park at Kingsland Annex',
    rows: 0,
    want: 'ok',
    why: 'prefix-similar names must not be folded together',
  },
]

for (const c of CASES) {
  const got = classifyResidentsRead(c.tag, c.property, c.rows)
  chk(`${c.name.padEnd(54)} → ${got}`, got === c.want,
    got === c.want ? c.why : `EXPECTED ${c.want}, GOT ${got}`)
}

// ── Part B — the call site ──────────────────────────────────────────
// Comments are stripped first: this fix's own comments quote the
// identifiers being asserted, and a comment that mentions
// `residents.length` would otherwise satisfy a check meant to prove the
// code no longer reads it.
// (feedback_source_text_gates_need_word_boundaries.md)
console.log('\n── B. the manager page call site ──')

const RAW = fs.readFileSync('app/manager/page.tsx', 'utf8')
const SRC = RAW
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map(l => l.replace(/\/\/.*$/, ''))
  .join('\n')

chk('B1. page imports the shared decision', /classifyResidentsRead/.test(SRC),
  'the decision must not be re-inlined in the component')

chk('B2. the suspicious-empty branch CALLS it',
  /classifyResidentsRead\([\s\S]{0,80}?\)\s*===\s*'unexpectedly_empty'/.test(SRC),
  'branch must be driven by the shared function, not a local condition')

// 🔴 THE DEFECT ASSERTION. The bug was reading state length for
// "did rows exist". If that read comes back, this fails.
const STALE_READS = [
  /\bpendingResidents\.length\s*\+\s*residents\.length\b/,
  /\bhadRowsInState\b/,
]
for (const [i, re] of STALE_READS.entries()) {
  chk(`B3.${i + 1}. stale state-length read is gone  ${re}`, !re.test(SRC),
    'closure-snapshot read of state length is the Dec 6 root cause')
}

chk('B4. the tag is a ref', /residentsStateFor\s*=\s*useRef</.test(SRC),
  'a useState tag would reintroduce the batching problem it exists to avoid')

// The tag must be written in the same block that writes the rows, and
// must NOT be written on the preserve paths. Positional, not by count:
// find the success write and check what sits beside it.
const setRows = SRC.indexOf('setResidents(all.filter')
const setTag = SRC.indexOf('residentsStateFor.current = { property')
chk('B5. tag written beside the rows it describes',
  setRows !== -1 && setTag !== -1 && setTag > setRows && setTag - setRows < 400,
  `setResidents@${setRows} → tag@${setTag}`)

// Exactly two writes to .current: the success path and switchProperty's
// clear. A third would mean some other path is claiming to describe the
// state, which is how the tag starts lying.
const tagWrites = (SRC.match(/residentsStateFor\.current\s*=/g) ?? []).length
chk('B6. exactly 2 tag writes (success + switch clear)', tagWrites === 2,
  `found ${tagWrites}`)

// switchProperty must clear the rows BEFORE kicking off the fetch, or
// the new header sits over the old property's rows while it is in
// flight — and forever if that fetch errors.
const sp = SRC.indexOf('async function switchProperty')
const spEnd = SRC.indexOf('\n  }', sp)
const SW = sp === -1 ? '' : SRC.slice(sp, spEnd)
chk('B7. switchProperty clears residents', /setResidents\(\[\]\)/.test(SW))
chk('B8. switchProperty clears pendingResidents', /setPendingResidents\(\[\]\)/.test(SW))
chk('B9. switchProperty nulls the tag', /residentsStateFor\.current\s*=\s*null/.test(SW))
chk('B10. switchProperty resets the banner state', /setResidentsFetchState\(/.test(SW))
chk('B11. clears happen BEFORE fetchAll',
  SW.indexOf('setResidents([])') !== -1 &&
  SW.indexOf('setResidents([])') < SW.indexOf('fetchAll('),
  'clearing after the fetch starts leaves the stale-under-new-header window open')

// The CRM mount must be keyed, or selectedEmail survives the switch and
// the detail panel keeps another property's resident with live buttons.
chk('B12. PmResidentCrm mount is keyed on manager.id',
  /<PmResidentCrm\s+key=\{manager\.id\}/.test(SRC),
  'unkeyed, the component is reused and keeps selectedEmail/filter/search/subTab')

// The two empties must read differently. Asserted on the component, not
// the page.
const CRM = fs.readFileSync('app/components/PmResidentCrm.tsx', 'utf8')
chk('B13. property-level empty has its own copy',
  /No residents at this property\./.test(CRM) &&
  /crmResidents\.length === 0/.test(CRM),
  '"try a different filter" on a visitor-only property reads as "the list is hidden from you"')

// ── Count assertion ─────────────────────────────────────────────────
// Established by RUNNING the gate, not by grepping it. If a check is
// deleted or a loop stops iterating, the total moves and this fails
// even though every surviving check passed.
const EXPECTED = 22
const ran = checks
console.log('')
chk(`all ${EXPECTED} checks were reached`, ran === EXPECTED,
  `ran ${ran}`)

console.log(
  fails === 0
    ? `\n✅ all green — ${checks} checks`
    : `\n❌ ${fails} FAILED of ${checks}`,
)
process.exit(fails === 0 ? 0 : 1)
