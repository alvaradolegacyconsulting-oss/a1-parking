// ════════════════════════════════════════════════════════════════════
// GATE — a prop-seeded component in a subject-switching panel must be
//        mounted with a key
// ════════════════════════════════════════════════════════════════════
//
// THE BUG THIS EXISTS FOR (2026-10-15). PhysicalPassSwitches seeded its
// state with useState(props), and its mount in the CA Properties panel
// passed no key. useState reads its argument only on FIRST MOUNT, and
// `selected` changes while that panel stays mounted — so the switches
// kept the first property's values. After viewing Northgate, where both
// are on, every property read ON. The database was correct the whole
// time: 1 of 28 properties, A1 0 of 10.
//
// 🔴 THIS GATE IS STATIC, AND THAT IS A LIMITATION, NOT A CHOICE OF
// CONVENIENCE. The requested check — click property A (switch on), then
// property B (switch off), assert B renders B's own values — is a
// RE-RENDER WITH CHANGED PROPS ON A RETAINED INSTANCE. That needs a
// reconciler with state: jsdom + @testing-library, or Playwright.
// Neither is installed (no jest, no vitest, no jsdom, no
// react-test-renderer), and renderToStaticMarkup cannot help because it
// only ever does a FIRST render, which was never the broken case.
//
// Adding a render-test toolchain is worth doing and is Jose's call, not
// something to slip in beside a one-line fix. Until then this gate
// catches the regression at its cause: a prop-seeded component mounted
// without a key, in a file where the subject changes in place.
//
// 🔴 THE ALLOWLIST IS AN ARGUMENT, NOT A MUTE. Every exemption states
// why that mount is safe. An exemption with no reason is how a gate
// becomes decoration.
//
// Usage: npm run verify:remountkeys

import fs from 'fs'
import path from 'path'

let fails = 0
const chk = (n: string, ok: boolean, d = '') => { if (!ok) fails++; console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`) }

// Files where the SUBJECT changes while the tree stays mounted:
// the CA two-panel Properties CRM (`selected`), the manager page
// (switchProperty → setManager in place), the admin console drawer.
const SUBJECT_SWITCHING = [
  'app/company_admin/page.tsx',
  'app/manager/page.tsx',
  'app/admin_console/page.tsx',
  'app/admin/page.tsx',
  'app/components/PmResidentCrm.tsx',
]

/** Mount sites that need no key, each with the reason it is safe. */
const ALLOW: Record<string, string> = {
  'CredentialsModal': 'rendered as {credentials && …}, so it unmounts when dismissed and re-seeds on the next open',
  'ReapprovalOrphansModal': 'rendered as {reapprovalOrphans && …}; the orphan set is assigned once when opening and the modal unmounts on close',
  'SpaceDetailModal': 'rendered as {targetSpaceDetail && …}; it unmounts between opens, and it re-fetches in a useEffect rather than trusting the seeded prop',
  'SupportContact': 'seeds nothing from props — adminEmails/loaded come from its own useEffect; the regex matches its props line, not an initializer',
  'CaPlateActivityTab': 'rendered as {activeTab === "plate-activity" && …}, so leaving the tab unmounts it; the seeded value is a one-property convenience default, not live state',
}

/** The balanced-paren contents of each useState(...) call. */
function useStateInits(src: string): string[] {
  const out: string[] = []
  for (let i = src.indexOf('useState'); i !== -1; i = src.indexOf('useState', i + 1)) {
    const open = src.indexOf('(', i)
    if (open === -1) continue
    // 🔴 Balanced scan, not a regex. A regex over `useState<Record<A,B>>({…})`
    // either stops at the first ')' or runs past the call into the next
    // statement, and both give a wrong answer about what was seeded.
    let depth = 0, j = open
    for (; j < src.length; j++) {
      if (src[j] === '(') depth++
      else if (src[j] === ')') { depth--; if (depth === 0) break }
    }
    out.push(src.slice(open + 1, j))
  }
  return out
}

/**
 * The opening JSX tag starting at `start` (the index of its `<`), or
 * null if it does not close.
 *
 * 🔴 WHY THIS IS NOT A REGEX (2026-12-06). It used to be
 * `<Comp\b([\s\S]{0,500}?)(?:/>|>)`, and that regex has two independent
 * faults which together hid a real defect for seven weeks:
 *
 *   1. The first `>` after the tag name is usually NOT the end of the
 *      tag. It is the `>` in an arrow function — `onClick={(id) => …}`.
 *      So the "tag body" the regex measured was a fragment ending in the
 *      middle of a prop, and `key=` could sit outside it.
 *   2. The 500-character window silently gave up. `<PmResidentCrm` in
 *      app/manager/page.tsx runs 1,200 characters before its first `>`,
 *      so the regex matched NOTHING, the loop body never ran, and the
 *      mount was reported as "not mounted here" — indistinguishable
 *      from a component that genuinely is not there. The gate printed
 *      green while an unkeyed, prop-seeded mount sat in a
 *      subject-switching file. That is the Dec 6 stale-residents bug.
 *
 * Brace depth is tracked because every JSX prop value that could
 * contain `>` is inside `{…}`. Strings are skipped at any depth so a
 * literal brace or angle bracket in copy cannot move the depth count.
 * No window: the scan ends where the tag ends.
 */
function openingTag(src: string, start: number): string | null {
  let depth = 0
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i]
    // 🔴 COMMENTS FIRST, BEFORE STRINGS. A line comment inside a tag
    // can hold an apostrophe — this very file's subject mount contains
    // "someone's laptop" — and treating that as a string literal runs
    // the scanner to the next unrelated quote hundreds of lines away.
    // That is not hypothetical: it is why the first version of this
    // scanner still could not parse <PmResidentCrm>.
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i)
      if (i === -1) return null
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      if (end === -1) return null
      i = end + 1
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++
      continue
    }
    if (c === '{') { depth++; continue }
    if (c === '}') { depth--; continue }
    // A `<` at depth 0 before any `>` means we were never in a tag
    // (e.g. a stray comparison); refuse rather than run past it.
    if (depth === 0 && c === '<') return null
    if (depth === 0 && c === '>') return src.slice(start, i + 1)
  }
  return null
}

/**
 * Block comments removed, line comments left alone.
 *
 * A mount's own explanatory comment quotes the thing being asserted —
 * this file's subject matter is literally `key={…}` — so a comment
 * sitting above a tag can satisfy a check about the tag. Line comments
 * are kept because stripping them would also eat `https://` inside
 * string literals, and no line comment in these files opens a JSX tag.
 * (feedback_source_text_gates_need_word_boundaries.md)
 */
const stripBlockComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')

/** Prop names from the component's own parameter destructuring. */
function propNames(src: string): Set<string> {
  const names = new Set<string>()
  const m = /export default function \w+\(\s*\{([\s\S]*?)\}\s*:/.exec(src)
  if (m) {
    for (const part of m[1].split(',')) {
      const n = part.trim().split(/[:=]/)[0].trim()
      if (/^[A-Za-z_]\w*$/.test(n)) names.add(n)
    }
  }
  return names
}

const main = () => {
  const comps = fs.readdirSync('app/components').filter(f => f.endsWith('.tsx'))
  const seeded: Record<string, string[]> = {}
  for (const f of comps) {
    const src = fs.readFileSync(path.join('app/components', f), 'utf8')
    const props = propNames(src)
    if (!props.size) continue
    const hits = new Set<string>()
    for (const init of useStateInits(src)) {
      for (const p of props) if (new RegExp(`\\b${p}\\b`).test(init)) hits.add(p)
    }
    if (hits.size) seeded[f.replace(/\.tsx$/, '')] = [...hits].sort()
  }

  console.log(`── components that seed useState from a prop: ${Object.keys(seeded).length} ──`)
  for (const [c, props] of Object.entries(seeded)) console.log(`   ${c.padEnd(26)} ← ${props.join(', ')}`)

  console.log('\n── their mounts in files where the subject changes in place ──')
  let checked = 0
  // Every seeded component must end up in exactly one of these, and the
  // two totals must account for all of them.
  const examined: string[] = []
  const notMounted: string[] = []
  // 🔴 The assertion that would have caught the Dec 6 miss: for each
  // file, the number of `<Comp` occurrences in the text must equal the
  // number the scanner actually resolved into an opening tag. A detector
  // that finds the string but cannot parse the tag used to report the
  // same thing as "this component is not mounted here". Now they differ.
  const unparsed: string[] = []

  for (const [comp, props] of Object.entries(seeded)) {
    let mountsForComp = 0
    for (const file of SUBJECT_SWITCHING) {
      if (!fs.existsSync(file)) continue
      const src = stripBlockComments(fs.readFileSync(file, 'utf8'))
      const re = new RegExp(`<${comp}\\b`, 'g')
      let m: RegExpExecArray | null
      let rawHits = 0
      let parsed = 0
      while ((m = re.exec(src)) !== null) {
        rawHits++
        const tag = openingTag(src, m.index)
        const line = src.slice(0, m.index).split('\n').length
        const where = `${path.basename(file)}:${line}`
        if (tag === null) {
          // Do NOT fall through to a key check — there is no tag body to
          // test, so any verdict here would be invented.
          chk(`${comp} @ ${where}`.padEnd(58) + '🔴 UNPARSED TAG', false,
            'the scanner found the mount but could not find the end of its opening tag — fix the scanner; a verdict here would be guessed')
          continue
        }
        parsed++
        mountsForComp++
        checked++
        const hasKey = /\bkey=/.test(tag)
        if (hasKey) {
          chk(`${comp} @ ${where}`.padEnd(58) + 'key present', true, `seeds ${props.join(', ')}`)
        } else if (ALLOW[comp]) {
          chk(`${comp} @ ${where}`.padEnd(58) + 'exempt', true, ALLOW[comp])
        } else {
          chk(`${comp} @ ${where}`.padEnd(58) + '🔴 NO KEY', false,
            `seeds ${props.join(', ')} from props and is mounted where the subject changes in place. Add key={<subject>.id}, or add an ALLOW entry saying why it is safe.`)
        }
      }
      if (rawHits !== parsed) unparsed.push(`${comp} @ ${path.basename(file)} (${rawHits} found, ${parsed} parsed)`)
    }
    if (mountsForComp > 0) examined.push(`${comp} (${mountsForComp})`)
    else notMounted.push(comp)
  }

  // ── Resolution, printed rather than assumed ───────────────────────
  // Replaces `checked > 0`, which was satisfied by ANY mount anywhere
  // and so stayed green while one specific mount went unexamined.
  console.log('\n── resolution: every prop-seeded component accounted for ──')
  console.log(`   examined   (${examined.length}): ${examined.join(', ') || '—'}`)
  console.log(`   not mounted in a subject-switching file (${notMounted.length}): ${notMounted.join(', ') || '—'}`)
  const seededCount = Object.keys(seeded).length
  chk('every prop-seeded component resolved to examined or not-mounted',
    examined.length + notMounted.length === seededCount,
    `${examined.length} + ${notMounted.length} = ${seededCount}`)
  chk('every textual mount was parsed into an opening tag', unparsed.length === 0,
    unparsed.length === 0
      ? `${checked} mount(s) examined across ${examined.length} component(s)`
      : `UNPARSED: ${unparsed.join('; ')}`)

  // 🔴 A component moving from `examined` to `not mounted` is how this
  // gate went blind. Name the ones that MUST be examined, so a detector
  // regression fails loudly instead of reclassifying them in silence.
  const MUST_BE_EXAMINED = ['PmResidentCrm', 'AuthorizedPlatesManager', 'PhysicalPassSwitches']
  for (const comp of MUST_BE_EXAMINED) {
    chk(`${comp} is examined, not silently unmounted`.padEnd(58),
      examined.some(e => e.startsWith(comp + ' ')),
      examined.some(e => e.startsWith(comp + ' '))
        ? 'ok'
        : '🔴 the detector no longer sees this mount — the Dec 6 blind spot, restored')
  }

  // 🔴 The three fixed on 2026-10-15, asserted by name. The generic rule
  // above would also catch them, but naming them means a future
  // "simplification" that drops one fails with the reason attached
  // rather than as an anonymous count.
  console.log('\n── the four fixed on 2026-10-15, by name ──')
  const named: [string, string, string][] = [
    ['app/company_admin/page.tsx', 'PhysicalPassSwitches', 'selected.id'],
    ['app/company_admin/page.tsx', 'AuthorizedPlatesManager', 'selected.id'],
    ['app/manager/page.tsx', 'AuthorizedPlatesManager', 'manager.id'],
    // 🔴 The fourth. MISSED by the hand sweep and caught by this gate on
    // its first run — the manager portal had the same PhysicalPassSwitches
    // defect, read-only, which makes a wrong value harder to disbelieve.
    ['app/manager/page.tsx', 'PhysicalPassSwitches', 'manager.id'],
  ]
  // Uses the same scanner as above rather than its own windowed regex.
  // The old form looked for the key within 400 characters of the tag
  // name, which is a different question from "this mount carries the
  // key" — it would answer yes to a key on a NESTED element and no to a
  // key moved below a long prop. Same fault class as the detector bug
  // fixed in this commit, so it does not survive in this file either.
  for (const [file, comp, keyExpr] of named) {
    const src = stripBlockComments(fs.readFileSync(file, 'utf8'))
    const want = `key={${keyExpr}}`
    const hits: boolean[] = []
    const re = new RegExp(`<${comp}\\b`, 'g')
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null) {
      const tag = openingTag(src, m.index)
      if (tag !== null) hits.push(tag.includes(want))
    }
    chk(`${comp} @ ${path.basename(file)} still keyed on ${keyExpr}`,
      hits.length > 0 && hits.some(Boolean),
      hits.length === 0
        ? '🔴 no parseable mount found at all — scanner or mount removed'
        : hits.some(Boolean) ? `ok (${hits.filter(Boolean).length}/${hits.length} mount(s))`
        : '🔴 the key is gone — this is the Northgate bug, restored')
  }

  console.log(`\n${fails === 0 ? '✅ all green (static — see the header for what this cannot prove)' : `❌ ${fails} failed`}`)
  process.exit(fails === 0 ? 0 : 1)
}

main()
