/**
 * Part B — violation corrections: source gates.
 *
 * Needs no database. Everything here is checkable from the tree, and the
 * things that are NOT checkable from the tree are checked by
 *   npm run uat -- --step B2 | B3 | B4
 * against real sessions on Test-LEGACY.
 *
 * 🔴 THE REASON THIS FILE EXISTS AT ALL is check 1: the 17 canonical
 * reason codes are duplicated between app/lib/tow-reasons.ts and the SQL
 * body of correct_violation_fields, because SQL cannot read a TypeScript
 * file. That is the B34 config-drift shape — tier limits split across a
 * TS config and a SQL CASE, which went stale and was found months later.
 * The mitigation is to parse BOTH and assert equality, every run.
 */
import { readFileSync } from 'node:fs'

let fails = 0
function chk(label: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✅' : '❌'} ${label}${detail ? `  — ${detail}` : ''}`)
  if (!ok) fails++
}
function bail(why: string): never {
  console.error(`\n❌ SETUP FAILED — NOTHING VERIFIED\n   ${why}\n`)
  process.exit(2)
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    bail(`could not read ${path}: ${(e as Error).message}. A gate that cannot read its subject has verified nothing, so it refuses rather than reporting zero findings.`)
  }
}

/**
 * 🔴 STRIP COMMENTS BUT KEEP THE LINES. Replacing a block comment with ''
 * shifts every line number after it, and this project has already chased
 * a reported line 156 that was really 94. Each comment becomes the same
 * number of newlines.
 */
function stripComments(src: string, sql = false): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
  out = out.replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length))
  if (sql) out = out.replace(/--[^\n]*/g, m => ' '.repeat(m.length))
  return out
}

const SQL_RPC = 'docs/backlog/wip-partb_step2_correct_fields_rpc.sql'
const SQL_READER = 'docs/backlog/wip-partb_step3_corrections_reader.sql'
const LIB = 'app/lib/violation-corrections.ts'
const REASONS = 'app/lib/tow-reasons.ts'
const MODAL = 'app/components/PostConfirmationEditModal.tsx'
const PANEL = 'app/components/ViolationCorrectionPanel.tsx'

console.log('── 1. the reason vocabulary is identical in TypeScript and SQL ──')
{
  const ts = stripComments(read(REASONS))
  const sql = stripComments(read(SQL_RPC), true)

  const tsCodes = new Set(
    [...ts.matchAll(/code:\s*'([a-z_]+)'/g)].map(m => m[1]),
  )
  // The c_codes ARRAY[...] literal in the function body.
  const arr = sql.match(/c_codes\s+CONSTANT\s+TEXT\[\]\s*:=\s*ARRAY\[([\s\S]*?)\]/)
  if (!arr) {
    bail(`could not find the c_codes ARRAY[...] literal in ${SQL_RPC}. Without it this gate cannot compare the two lists, and an unparsed list must not read as an equal one.`)
  }
  const sqlCodes = new Set([...arr[1].matchAll(/'([a-z_]+)'/g)].map(m => m[1]))

  chk(`TypeScript carries 17 codes`, tsCodes.size === 17, `${tsCodes.size}`)
  chk(`SQL carries 17 codes`, sqlCodes.size === 17, `${sqlCodes.size}`)

  const onlyTs = [...tsCodes].filter(c => !sqlCodes.has(c))
  const onlySql = [...sqlCodes].filter(c => !tsCodes.has(c))
  chk(
    '🔴 the two lists are equal',
    onlyTs.length === 0 && onlySql.length === 0,
    onlyTs.length || onlySql.length
      ? `only in TypeScript: [${onlyTs.join(', ')}]; only in SQL: [${onlySql.join(', ')}]. A code in TS but not SQL is offered in the picker and then refused as invalid_violation_type; a code in SQL but not TS is accepted by the RPC and renders as a raw token.`
      : `${tsCodes.size} codes, same set`,
  )
}

console.log('\n── 2. every refusal the RPCs can return has user-facing copy ──')
{
  const lib = read(LIB)
  const sqlAll = stripComments(read(SQL_RPC), true) + '\n' + stripComments(read(SQL_READER), true)
  const keys = new Set(
    [...sqlAll.matchAll(/jsonb_build_object\(\s*'error'\s*,\s*'([a-z_]+)'\s*\)/g)].map(m => m[1]),
  )
  if (keys.size === 0) {
    bail('parsed zero refusal keys out of the two SQL files. Zero keys would make the coverage check below pass trivially, which is the failure mode this guard exists for.')
  }
  const mapped = new Set(
    [...lib.matchAll(/^\s{2}([a-z_]+):\s*$|^\s{2}([a-z_]+):\s*[`'"]/gm)]
      .map(m => m[1] ?? m[2])
      .filter(Boolean) as string[],
  )
  const missing = [...keys].filter(k => !mapped.has(k))
  chk(
    `all ${keys.size} RPC refusal keys have copy`,
    missing.length === 0,
    missing.length
      ? `no copy for: ${missing.join(', ')} — these would reach a company admin as a raw token`
      : [...keys].sort().join(', '),
  )

  // And the fallback must name an unmapped token rather than swallow it.
  chk(
    'the fallback names an unmapped token',
    /\(\$\{key\}\)/.test(lib),
    'correctionErrorCopy must interpolate the key, so a refusal added to SQL later is visible rather than generic',
  )
}

console.log('\n── 3. the tow-ticket block is keyed on the flag, never on status ──')
{
  // 🔴 5 of the 35 towed violations have advanced past status='tow_ticket'.
  // A surface that gates on status would offer a correction on them.
  const files = [LIB, MODAL]
  for (const f of files) {
    const code = stripComments(read(f))
    const statusGated = [...code.matchAll(/status\s*===?\s*['"]tow_ticket['"]/g)].length
    chk(
      `${f}: does not gate corrections on status === 'tow_ticket'`,
      statusGated === 0,
      statusGated ? `${statusGated} site(s) — must read tow_ticket_generated instead` : 'none',
    )
  }
  const lib = stripComments(read(LIB))
  chk(
    'canCorrectViolation reads tow_ticket_generated',
    /tow_ticket_generated\s*===\s*true/.test(lib),
    'the flag is the superset; status advances past it',
  )
}

console.log('\n── 4. the CA gate is inside the component, not on the call site ──')
{
  // Jose's Dec 21 ruling: "CA gate inside PostConfirmationEditModal, plus
  // in the DEFINER function." The modal's own prop type admits manager and
  // admin, and app/manager/page.tsx carries a B182 comment explaining PMs
  // were deliberately denied media authority — so a future manager mount
  // must not inherit field editing.
  const modal = stripComments(read(MODAL))
  // 🔴 A BARE SEARCH FOR userRole === 'company_admin' PASSES FOR THE WRONG
  // REASON. The modal already contained that comparison for media removal
  // long before Part B, so the first version of this check went green
  // against code that has nothing to do with corrections. The gate must
  // name the thing it is measuring: a single `canCorrect` guard, derived
  // from the role, that the correction UI is rendered behind.
  const guard = modal.match(/const\s+canCorrect\s*=\s*([^\n]+)/)
  chk(
    `${MODAL}: declares a canCorrect guard`,
    !!guard,
    guard ? guard[1].trim().slice(0, 80) : 'no `const canCorrect = …` found',
  )
  chk(
    `${MODAL}: the guard is derived from userRole === 'company_admin'`,
    !!guard && /userRole\s*===\s*'company_admin'/.test(guard[1]),
    guard
      ? 'the ruling puts the CA gate INSIDE the component, because its prop type admits manager and admin'
      : 'no guard to check',
  )
  chk(
    `${MODAL}: the correction UI is rendered behind that guard`,
    (modal.match(/canCorrect\s*&&/g) ?? []).length > 0,
    'declaring the guard and not using it is the same as not having it',
  )
  // The RPC call lives in the panel, so the check follows it there
  // rather than asserting a string in a file that no longer holds it.
  const panel = stripComments(read(PANEL))
  chk(
    `${PANEL}: calls correct_violation_fields`,
    /correct_violation_fields/.test(panel),
    'the panel is the correction surface',
  )
  chk(
    `${MODAL}: renders the panel`,
    /<ViolationCorrectionPanel/.test(modal),
    'the guard has to be guarding something',
  )

  // 🔴 AND NOTHING ELSE MAY MOUNT IT. The guard is only worth anything
  // while the modal is the single mount point: a manager surface that
  // rendered the panel directly would get correction authority with no
  // gate at all. Counted, so a second mount cannot hide behind the first.
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
  let mounts: string[] = []
  try {
    const out = execFileSync('grep', ['-rln', '<ViolationCorrectionPanel',
      'app', '--include=*.tsx'], { encoding: 'utf8' })
    mounts = out.split('\n').filter(Boolean)
  } catch { /* no matches */ }
  chk(
    'the panel is mounted in exactly one place',
    mounts.length === 1 && mounts[0] === MODAL,
    mounts.length === 0
      ? 'nothing mounts it'
      : `${mounts.join(', ')} — any mount outside ${MODAL} bypasses the canCorrect guard`,
  )
}

console.log('\n── 5. B178 posture: nothing writes violations from the client ──')
{
  // Part B's premise is that confirmed violations change only through the
  // DEFINER function. A direct .update() anywhere reopens that.
  const roots = ['app']
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
  let hits: string[] = []
  try {
    const out = execFileSync('grep', ['-rn', "from('violations')", ...roots,
      '--include=*.ts', '--include=*.tsx'], { encoding: 'utf8' })
    hits = out.split('\n').filter(l => /\.update\(|\.upsert\(/.test(l))
  } catch {
    // grep exits 1 when it matches nothing, which here is the good case.
  }
  chk(
    'no client-side .update()/.upsert() on violations',
    hits.length === 0,
    hits.length ? hits.slice(0, 3).join(' | ') : 'none — every write goes through an RPC',
  )
}

console.log('\n── 6. the Other rule is resolved in one place ──')
{
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
  let offenders: string[] = []
  try {
    const out = execFileSync('grep', ['-rln', 'notes_is_original_other_description',
      'app', '--include=*.ts', '--include=*.tsx'], { encoding: 'utf8' })
    offenders = out.split('\n').filter(Boolean).filter(f => f !== LIB)
  } catch { /* no matches */ }
  chk(
    'only the lib reads notes_is_original_other_description',
    offenders.length === 0,
    offenders.length
      ? `${offenders.join(', ')} — call notesAreStrandedOtherDescription() instead, or the two-condition rule gets re-derived and got wrong once already`
      : `resolved only in ${LIB}`,
  )
}

console.log('\n── 7. the ticket surfaces read corrections_view, not corrected_at ──')
{
  // 🔴 FOUND BY UAT B4, NOT BY READING. Both ticket readers project an
  // EXPLICIT key list and NEITHER includes corrected_at, so a marker
  // written as `v.corrected_at ? …` on those pages compiles, type-checks
  // and renders nothing — it reads undefined on every ticket, forever.
  // That is precisely how observed_at went missing from the motorist
  // ticket for a day. The ticket pages must use hasCorrectionsOnTicket().
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
  const TICKETS = 'app/ticket'
  let bad: string[] = []
  try {
    const out = execFileSync('grep', ['-rn', 'corrected_at', TICKETS,
      '--include=*.tsx', '--include=*.ts'], { encoding: 'utf8' })
    bad = out.split('\n').filter(Boolean)
      // observed_at_corrected_at is a DIFFERENT column, projected by
      // these readers since Dec 20, and a word-boundary match is what
      // keeps this check from flagging it. A substring match here would
      // have made the gate unpassable.
      .filter(l => /(^|[^_a-zA-Z])corrected_at\b/.test(l.replace(/observed_at_corrected_at/g, 'OBSERVED_MARKER')))
      // Comments explaining the absence are the point, not a violation.
      .filter(l => !/^\S+:\d+:\s*(\/\/|\*|\/\*)/.test(l))
  } catch { /* no matches is the good case */ }
  chk(
    'no ticket page reads violations.corrected_at (the readers do not project it)',
    bad.length === 0,
    bad.length
      ? `${bad.slice(0, 3).join(' | ')} — use hasCorrectionsOnTicket(), which reads the key the reader DOES send`
      : 'none — ticket markers derive from corrections_view',
  )
  // And the helper must actually be reached from both ticket pages,
  // or the check above passes because nothing shows a marker at all.
  for (const f of ['app/ticket/pm/[id]/page.tsx', 'app/ticket/view/[token]/page.tsx']) {
    const src = readFileSync(f, 'utf8')
    chk(
      `${f} shows the marker via hasCorrectionsOnTicket()`,
      /hasCorrectionsOnTicket\(v\)/.test(src) && src.includes('CORRECTED_MARKER'),
      /hasCorrectionsOnTicket\(v\)/.test(src) ? 'called' : 'NOT called — the marker never renders on this ticket',
    )
  }
}

console.log('\n── 8. the printed tow ticket labels a stranded Other description ──')
{
  // 🔴 THE PRINTED TICKET IS THE ONE HANDED TO THE MOTORIST. A reason
  // corrected away from Other leaves its description in notes, which are
  // add-only -- unlabelled on the print it reads as a note about the
  // CURRENT reason, which it is not. Step 5 put the flag on the row so
  // these four client-side template strings can reach it; this asserts
  // they do, and that none of them still hardcodes the bare label.
  const PRINTS: Array<[string, number]> = [
    ['app/driver/page.tsx', 2],
    ['app/company_admin/page.tsx', 2],
  ]
  for (const [f, want] of PRINTS) {
    const src = readFileSync(f, 'utf8')
    const got = (src.match(/correctionNotesLabel\(v\)/g) ?? []).length
    chk(
      `${f} labels both print sites via correctionNotesLabel()`,
      got === want,
      `${got} call(s), expected ${want}`,
    )
    // 🔴 KEYED ON `${v.notes`, NOT ON THE WORD "Notes". The first
    // version of this check matched >Notes</label> anywhere in the file
    // and flagged six innocent sites: four property authorization_notes
    // forms and the two violation CREATE textareas, which edit a draft
    // where nothing can be stranded yet. Relaxing a validator globally
    // to let a legitimate case through is how a gate stops gating, so
    // this narrows to the boundary that actually matters instead -- the
    // print builders are the only places that render a VIOLATION ROW's
    // notes as `${v.notes`, and every one of them must label.
    const lines = src.split('\n')
    const unlabelled = lines
      .map((l, i) => [l, i + 1] as const)
      .filter(([l]) => l.includes('${v.notes'))
      .filter(([l]) => !l.includes('correctionNotesLabel(v)'))
      .map(([, n]) => `${f}:${n}`)
    chk(
      `${f} renders no violation row's notes without the label`,
      unlabelled.length === 0,
      unlabelled.length ? `unlabelled at ${unlabelled.join(', ')}` : 'every ${v.notes} site labels',
    )
    // And the row must actually CARRY the flag when the print path
    // reads it: the column rides in the same selects as corrected_at,
    // and a print built from a row that never selected it would label
    // nothing while every check above stayed green.
    const selects = (src.match(/notes_are_original_other_description/g) ?? []).length
    chk(
      `${f} selects notes_are_original_other_description`,
      selects > 0,
      selects ? `${selects} occurrence(s)` : 'ABSENT — the print reads undefined and never labels',
    )
  }
  chk(
    'correctionNotesLabel is defined only in the lib',
    (() => {
      const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
      try {
        const out = execFileSync('grep', ['-rln', 'export function correctionNotesLabel',
          'app', '--include=*.ts', '--include=*.tsx'], { encoding: 'utf8' })
        return out.split('\n').filter(Boolean).length === 1
      } catch { return false }
    })(),
    `defined in ${LIB}`,
  )
}

console.log('\n── 9. the four Dec-21-night UI fixes stay fixed ──')
{
  const PANEL = 'app/components/ViolationCorrectionPanel.tsx'
  const MODAL = 'app/components/PostConfirmationEditModal.tsx'
  const LISTS = ['app/company_admin/page.tsx', 'app/driver/page.tsx', 'app/manager/page.tsx']

  // (1) the card reaches the panel directly, not only via Manage Media.
  const ca = readFileSync('app/company_admin/page.tsx', 'utf8')
  chk(
    'the CA card has a "Correct violation" button that opens the panel',
    ca.includes('Correct violation') && /setCorrectOnOpen\(true\)/.test(ca)
      && /openCorrectionPanel=\{correctOnOpen\}/.test(ca),
    ca.includes('Correct violation') ? 'present and wired to openCorrectionPanel' : 'MISSING',
  )
  // Reset on close, or the next Manage Media click opens the form too.
  chk(
    '…and the flag resets when the modal closes',
    /setCorrectOnOpen\(false\)/.test(ca),
    /setCorrectOnOpen\(false\)/.test(ca) ? 'reset on close' : 'NOT reset — Manage Media would open the form',
  )

  // (2) 🔴 "corrected · Corrected" must not come back. The two markers
  // are two different facts and the list cards name each; importing the
  // ticket-wording constant into a list is how the stutter returns.
  for (const f of LISTS) {
    const src = readFileSync(f, 'utf8')
    chk(
      `${f} names both markers instead of stuttering`,
      !/\bCORRECTED_MARKER\b/.test(src)
        && src.includes('TIME_CORRECTED_LABEL') && src.includes('DETAILS_CORRECTED_LABEL'),
      /\bCORRECTED_MARKER\b/.test(src)
        ? 'uses CORRECTED_MARKER — that is the TICKET wording and sits next to "· corrected"'
        : 'TIME_CORRECTED_LABEL + DETAILS_CORRECTED_LABEL',
    )
  }

  // (3) the marker is off the Recorded line, where it claimed the
  // recorded time had changed.
  const modal = readFileSync(MODAL, 'utf8')
  const recorded = modal.slice(modal.indexOf('>Recorded<'), modal.indexOf('>Observed<'))
  chk(
    'the modal no longer marks the RECORDED time as corrected',
    recorded.length > 0 && !/CORRECTED_MARKER|isCorrected/.test(recorded),
    recorded.length === 0 ? 'could not locate the Recorded block — check by hand' : 'Recorded shows the time only',
  )
  chk(
    '…and the panel header carries the fact instead',
    readFileSync(PANEL, 'utf8').includes('DETAILS_CORRECTED_LABEL'),
    'panel header names it',
  )

  // (4) a refused gate shows the message once, with no form behind it.
  const panel = readFileSync(PANEL, 'utf8')
  const whys = (panel.match(/\{gate\.why\}/g) ?? []).length
  chk(
    'a blocked violation shows the refusal exactly once',
    whys === 1,
    `${whys} render(s) of gate.why`,
  )
  chk(
    '…and the form cannot render at all when the gate refuses',
    /\{open && gate\.ok && \(/.test(panel),
    /\{open && gate\.ok && \(/.test(panel)
      ? 'the form is gated on gate.ok, not just styled as disabled'
      : 'the form renders regardless of the gate — a CA can fill in a form that can never be submitted',
  )
}

console.log(
  fails
    ? `\n❌ ${fails} FAILURE(S).`
    : '\n✅ all green — vocabulary in step, every refusal in words, the flag not the status, and one place for the Other rule.',
)
process.exit(fails ? 1 : 0)
