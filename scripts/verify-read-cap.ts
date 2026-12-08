// ════════════════════════════════════════════════════════════════════
// verify:readcap — a read must know whether it got everything
// ════════════════════════════════════════════════════════════════════
// PostgREST answers at most 1,000 rows and RAISES NO ERROR. Truncation
// is in physical order, so what disappears is the most recently
// inserted. Between 2026-12-07 and 2026-12-08 this produced six defects
// in six files: 277 Orleans residents told "no record" at /claim, the
// existing-login check blind to 347 addresses, the admin role lookups
// and two more consoles unable to see their newest administrator, and
// the console Footprint panel showing a per-property breakdown that
// summed to exactly 1,000 against 1,312 residents on file.
//
// 🔴 THE FIRST VERSION OF THIS GATE ASKED THE WRONG QUESTION. It asked
// "does the query have a narrowing filter". The Footprint read had one
// — `.eq('company', name)` — and truncated anyway, because A1 is 95% of
// the residents table. A filter's selectivity is a fact about today's
// data; it is not a property of the code. The question is whether the
// read can CONFIRM it has the complete set, and the gate missed a live
// defect for a day by asking the easier one.
//
// So the rule here is: on a table that can exceed the ceiling, a read
// whose rows are consumed must do one of
//
//   • go through pageAll()      — pages and asserts against the count
//   • be count-only            — head:true returns no rows to truncate
//   • be .single()/.maybeSingle() — 0 or 1 row by contract
//   • be bounded by a STRUCTURAL column (one person, one row)
//   • take a window well under the ceiling, deliberately
//
// and anything else is a finding. Filters on `company`, `property`,
// `status` and the like bound nothing: they grow with the business.
//
// 🔴 IT IS A RATCHET, NOT A WALL. 50-odd sites predate the rule, and a
// gate that goes red on all of them would be switched off within a
// week. The current set is a NAMED, COUNTED baseline: the gate fails if
// a new site appears or the count rises, and passes while it only
// falls. Each fix commit shrinks the number. The baseline is an
// inventory of known debt, not permission.
//
// 🔴 THE TABLE LIST COMES FROM THE CATALOG. The previous version
// checked seven tables I had typed from memory, and `violation_photos`
// (1,303 rows) was not among them.
// (feedback_catalog_is_audit_surface_not_migrations.md)
//
// Scans app/ only. scripts/ is excluded deliberately: a gate may read
// unfiltered ON PURPOSE to prove the cap still bites.
//
// Usage: npm run verify:readcap
//        npm run verify:readcap -- --rebaseline   (after a fix commit)

import fs from 'fs'
import path from 'path'
import { createClient } from '@supabase/supabase-js'

let fails = 0
let checks = 0
const chk = (n: string, ok: boolean, d = '') => {
  checks++
  if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`)
}

/** The hard ceiling PostgREST answers with, measured not assumed. */
const CEILING = 1000
/** A table at or under this needs no completeness machinery. */
const SMALL_MAX = 500
/**
 * A limit this close to the ceiling is indistinguishable from the
 * ceiling. `OPTION_SCAN_LIMIT = 1000` in tow-log-writes.ts is exactly
 * the cap, feeding three `new Set()` dropdowns: it cannot fail loudly,
 * it can only go quietly stale at the tail.
 */
const NEAR_CEILING = 900

const BASELINE = 'docs/backlog/read-cap-baseline.json'
const REBASELINE = process.argv.includes('--rebaseline')

/**
 * Columns that bound a result by the SCHEMA rather than by how much
 * data a tenant has. A read filtered on one of these is complete
 * because of what the column means, and that reason is the entry.
 */
const STRUCTURAL: Record<string, string> = {
  id:                         'primary key — one row',
  email:                      'one person; user_roles/residents hold one row per address',
  resident_email:             'one resident; their vehicles and spaces',
  assigned_to_resident_email: 'one resident; the spaces assigned to them',
  plate:                      'one vehicle; duplicates across properties are bounded by property count',
  token:                      'one issued link',
  space_id:                   'one space; its occupants are bounded by unit size',
  vehicle_id:                 'one vehicle; its photos and changes',
  violation_id:               'one violation; its media',
  resident_id:                'one resident',
  property_id:                'one property — FK, not the text name',
  company_id:                 'one company — FK, not the text name',
  user_id:                    'one auth user',
  batch_id:                   'one import batch',
  removal_id:                 'one tow-log entry; its media',
}

function env(k: string): string {
  const raw = fs.readFileSync('.env.local', 'utf8')
  const m = raw.match(new RegExp('^' + k + '=(.*)$', 'm'))
  if (!m) throw new Error(`${k} missing from .env.local`)
  return m[1].trim().replace(/^["']|["']$/g, '')
}

/**
 * Comments removed, string literals respected, NEWLINES PRESERVED.
 *
 * 🔴 BOTH HALVES MATTER AND BOTH WERE LEARNED THE HARD WAY. Strip
 * comments or the fixes, which quote the broken code they replaced,
 * report as the bug. Keep the newlines or every line number after a
 * block comment is wrong — this gate once named line 94 for a read at
 * line 156.
 */
function stripComments(src: string): string {
  let out = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      let seg = c
      for (i++; i < src.length && src[i] !== q; i++) {
        seg += src[i]
        if (src[i] === '\\') { seg += src[i + 1] ?? ''; i++ }
      }
      out += seg + (src[i] ?? '')
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
      out += '\n'
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const body = src.slice(i, end === -1 ? src.length : end + 2)
      i = end === -1 ? src.length : end + 1
      out += ' ' + '\n'.repeat((body.match(/\n/g) ?? []).length)
      continue
    }
    out += c
  }
  return out
}

/**
 * The whole method chain starting at `.from(`.
 *
 * Parsed to the end of the chain, not scanned in a window: a window is
 * how verify:remountkeys stayed green over an unkeyed mount for seven
 * weeks, and a `.select()` and its filters are routinely 10 lines apart.
 */
function chainFrom(src: string, start: number): string {
  let out = ''
  let i = start
  for (;;) {
    let j = i
    while (j < src.length && /\s/.test(src[j])) j++
    if (src[j] !== '.') break
    let k = j + 1
    while (k < src.length && /[\w$]/.test(src[k])) k++
    let seg = src.slice(j, k)
    if (src[k] === '(') {
      let depth = 0
      let m = k
      for (; m < src.length; m++) {
        const c = src[m]
        if (c === '"' || c === "'" || c === '`') {
          const q = c
          for (m++; m < src.length && src[m] !== q; m++) if (src[m] === '\\') m++
          continue
        }
        if (c === '(') depth++
        else if (c === ')') { depth--; if (depth === 0) break }
      }
      seg = src.slice(j, m + 1)
      k = m + 1
    }
    out += seg
    i = k
  }
  return out
}

/**
 * A numeric limit/range argument, resolved through named constants.
 *
 * 🔴 NOT A DIGIT REGEX. `.limit(OPTION_SCAN_LIMIT)` is a limit of
 * exactly 1,000 and a digits-only matcher does not see it at all, which
 * is how three tow-log dropdowns passed the first version of this gate.
 * `null` means "could not resolve" — reported as a finding, because an
 * unverifiable bound is not a bound.
 */
function resolveNum(arg: string, src: string): number | null {
  const t = arg.trim()
  if (/^\d+$/.test(t)) return Number(t)
  if (/^[A-Za-z_$][\w$]*$/.test(t)) {
    const m = src.match(new RegExp(`\\b(?:const|let|var)\\s+${t}\\s*(?::\\s*number\\s*)?=\\s*(\\d+)`))
    if (m) return Number(m[1])
  }
  return null
}

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next' || e.name === '.git') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...tsFiles(p))
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

/**
 * The block enclosing `pos`, `levels` deep — found by matching braces,
 * not by taking a window.
 *
 * 🔴 WHY NOT A WINDOW. A fixed window is how verify:remountkeys stayed
 * green over an unkeyed mount for seven weeks. Here the thing being
 * looked for is a completeness assertion that sits anywhere from 3 to
 * 20 lines after the read, so a window either misses correct code or is
 * padded until it catches unrelated code. Braces give the real
 * boundary.
 */
function enclosingBlock(src: string, pos: number, levels = 2): string {
  let start = pos
  for (let lv = 0; lv < levels; lv++) {
    let depth = 0
    // 🔴 START *BEFORE* THE BRACE FOUND LAST ROUND. Starting on it
    // counted it again, drove depth to -1, and the walk then latched
    // onto an unrelated outer brace — so level 2 never resolved and
    // `app/admin/page.tsx` fetchUsers stayed on the debt list despite
    // asserting its own completeness 10 lines below the read.
    let i = lv === 0 ? pos : start - 1
    for (; i >= 0; i--) {
      const c = src[i]
      if (c === '}') depth++
      else if (c === '{') { if (depth === 0) break; depth-- }
    }
    if (i < 0) break
    start = i
  }
  let depth = 0
  for (let j = start; j < src.length; j++) {
    const c = src[j]
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, j + 1) }
  }
  return src.slice(start)
}

/**
 * Does this block page a read AND check it got everything?
 *
 * Accepts the hand-rolled form as well as pageAll, because
 * `app/admin/page.tsx` fetchUsers and `property-active` both do this
 * correctly and by hand — they were fixed in 6a8e55d, with a count
 * assertion and a user-facing message on a short read. An earlier
 * version of this gate put both of them on the debt baseline, which is
 * worse than useless: a baseline containing correct code teaches the
 * next reader that the list is noise, and the "count did not rise"
 * check would then let a real bug in while someone "fixed" a phantom.
 *
 * Requires BOTH an exact count and something that compares against it.
 * `count: 'exact'` alone is decoration — the first draft of the claim
 * fix had the count and no comparison.
 */
function assertsCompleteness(block: string): boolean {
  if (!/count:\s*['"]exact['"]/.test(block)) return false
  // 🔴 THE COMPARISON MUST NAME A COUNT, NOT ANY TWO LENGTHS. A looser
  // version of this accepted `data.length !== propNames.length` — an
  // unrelated check 1,250 lines away in the same component — and
  // sanctioned ten real findings in app/manager/page.tsx, including the
  // resident list that is the Footprint bug's direct sibling. A false
  // green on a live defect is strictly worse than a false entry on a
  // debt list, which is visible and gets corrected.
  return /\.length\s*!==\s*(count|expected|total)\b/.test(block)
      || /\b(count|expected|total)\s*!==\s*\w+\.length\b/.test(block)
      || /\.length\s*!==\s*\w*\.?(count|expected|total)\b/.test(block)
      || /\bincomplete\b/.test(block)
}

interface Finding {
  /** Stable across unrelated edits: no line number in the key. */
  key: string
  where: string
  table: string
  cols: string[]
  kind: 'unbounded' | 'near-ceiling-limit' | 'unresolvable-limit'
  /** `.in('property', …)` — a SET of properties, i.e. company-wide in effect. */
  inProps: boolean
}


/**
 * How one `.from(table)...` chain classifies.
 *
 * 🔴 EXTRACTED SO IT CAN BE TESTED ON FIXTURES RATHER THAN ON THE REPO.
 * The pin in C2 used to name a real file that was known to be
 * misclassified; every time one got fixed the pin went red and had to
 * be moved, and once the baseline reached 0 there was no known-bad site
 * left to point at. A classifier judged only against code that is
 * actively being fixed has no fixed reference at all. It is now run
 * against literal snippets below, which do not move.
 */
type Verdict = 'write' | 'not-a-select' | 'sanctioned' | Finding['kind']

function classifyChain(
  src: string, idx: number, table: string, cappable: Set<string>,
): { verdict: Verdict; cols: string[]; inProps: boolean } {
  const ch = chainFrom(src, idx)
  const cols = [...ch.matchAll(/\.(?:eq|neq|ilike|like|in|is|gt|gte|lt|lte)\(\s*['"]([a-z_]+)['"]/g)]
    .map(x => x[1])
  const inProps = /\.in\(\s*['"]property['"]\s*,/.test(ch)
  const out = (verdict: Verdict) => ({ verdict, cols, inProps })

  // A write is not a read: `.insert(rows).select('id')` returns only
  // what was written. Testing for `.select(` alone called 8 of these
  // full-table reads.
  if (/\.(insert|update|upsert|delete)\(/.test(ch)) return out('write')
  if (!/\.select\(/.test(ch)) return out('not-a-select')

  // Limits and ranges, resolved through constants.
  let nearCeiling = false
  let unresolvable = false
  for (const lm of ch.matchAll(/\.limit\(\s*([^),]+?)\s*\)/g)) {
    const n = resolveNum(lm[1], src)
    if (n === null) unresolvable = true
    else if (n >= NEAR_CEILING) nearCeiling = true
  }
  let windowed = false
  for (const rm of ch.matchAll(/\.range\(\s*([^,]+?)\s*,\s*([^),]+?)\s*\)/g)) {
    const a = resolveNum(rm[1], src), b = resolveNum(rm[2], src)
    if (a === null || b === null) continue   // pageAll's (from,to) — handled below
    const width = b - a + 1
    if (width >= NEAR_CEILING) nearCeiling = true
    else windowed = true
  }
  const smallLimit = [...ch.matchAll(/\.limit\(\s*([^),]+?)\s*\)/g)]
    .some(x => { const n = resolveNum(x[1], src); return n !== null && n < NEAR_CEILING })

  if (nearCeiling) return out('near-ceiling-limit')
  if (unresolvable) return out('unresolvable-limit')

  if (!cappable.has(table)) return out('sanctioned')
  if (/head:\s*true/.test(ch)) return out('sanctioned')
  if (/\.(single|maybeSingle)\(\)/.test(ch)) return out('sanctioned')
  if (smallLimit || windowed) return out('sanctioned')
  // 🔴 pageAll IS THE BLESSED WAY to read a whole set: it asserts the
  // rows against the server's count. `count: 'exact'` on its own is NOT
  // accepted — the first draft of the claim fix had the count and no
  // comparison, and a count nobody checks is decoration.
  if (/\.range\(\s*from\s*,\s*to\s*\)/.test(ch) || /\.range\(\s*f\s*,\s*t\s*\)/.test(ch)) {
    return out('sanctioned')
  }
  // A read that compares itself against the server's count is acceptable
  // whether or not it pages. Paged, it gets everything. Unpaged, it
  // still cannot LIE: a short read fails the comparison and the caller
  // refuses, which is the standard. `property-active` does exactly this
  // for the 47 staff rows that drive the cascade plan.
  //
  // 🔴 THE READ MUST ITSELF ASK FOR THE COUNT OR PAGE. Without this
  // conjunct the block search alone sanctioned any read that merely
  // SHARED A SCOPE with someone else's assertion — which in a
  // 7,000-line component is most of them, and it waved through ten real
  // findings in app/manager/page.tsx at once.
  const asksForCount = /count:\s*['"]exact['"]/.test(ch) || /\.range\(/.test(ch)
  if (asksForCount && assertsCompleteness(enclosingBlock(src, idx))) return out('sanctioned')
  if (cols.some(c => STRUCTURAL[c])) return out('sanctioned')
  // 🔴 A PAIR, NEVER `unit` ALONE. Unit numbers repeat across
  // properties, so `unit` by itself bounds nothing; `unit` AND
  // `property` together bound to one apartment's occupants. Measured
  // across all 1,384 residents and 2,312 vehicles: the worst pair holds
  // 5 residents and 14 vehicles, and 0 rows have a blank unit. That is
  // a bound set by how many people and cars fit in a flat — it does not
  // grow when A1 adds a property, which is the distinction this gate
  // turns on.
  if (cols.includes('unit') && (cols.includes('property') || cols.includes('property_id'))) {
    return out('sanctioned')
  }
  // 🔴 A QUERY BUILT UP THROUGH REASSIGNMENT is still one query. `let q
  // = supabase.from('spaces').select(...)` then `q = q.eq(...)` then `q
  // = q.range(...)`: the chain parser stops at the first statement and
  // cannot see the window applied 40 lines later. app/lib/spaces.ts
  // listSpaces is exactly that, a deliberately paginated list.
  const decl = src.slice(Math.max(0, idx - 200), idx)
    .match(/(?:const|let)\s+([\w$]+)\s*(?::[^=]+)?=\s*[\w$.]*\s*$/)
  if (decl) {
    const v = decl[1]
    const staged = new RegExp(`\\b${decl[1]}\\s*=\\s*${v}\\s*[\\s\\S]{0,400}?\\.(range|limit)\\(`)
    if (staged.test(enclosingBlock(src, idx))) return out('sanctioned')
  }
  return out('unbounded')
}

async function main() {
  const url = env('NEXT_PUBLIC_SUPABASE_URL')
  const key = env('SUPABASE_SERVICE_ROLE_KEY')
  const db = createClient(url, key, { auth: { persistSession: false } })

  // ── A. the ceiling, measured ──────────────────────────────────────
  console.log('── A. the ceiling, measured ──')
  const { count: biggest } = await db.from('audit_logs').select('*', { count: 'exact', head: true })
  if ((biggest ?? 0) <= CEILING) {
    chk('A0. a table big enough to measure the ceiling exists', false,
      `audit_logs is ${biggest}; this run verifies NOTHING about the cap`)
  } else {
    const { data: unl } = await db.from('audit_logs').select('id')
    const { data: wide } = await db.from('audit_logs').select('id').limit(CEILING + 500)
    chk('A1. an unfiltered read is capped at the ceiling', (unl ?? []).length === CEILING,
      `${unl?.length} rows of ${biggest}`)
    chk(`A2. .limit(${CEILING + 500}) does NOT lift it`, (wide ?? []).length === CEILING,
      `${wide?.length} rows — a limit over the ceiling is itself a silent truncation`)
  }

  // ── B. the catalog decides which tables can truncate ──────────────
  console.log('\n── B. every exposed table, counted live ──')
  const spec = await fetch(`${url}/rest/v1/`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/openapi+json' },
  }).then(r => r.json()) as { definitions?: Record<string, unknown> }
  const tables = Object.keys(spec.definitions ?? {}).sort()
  chk('B1. the catalog answered', tables.length > 20, `${tables.length} tables/views exposed`)

  const sizes: Record<string, number> = {}
  const cappable = new Set<string>()
  let unCounted = 0
  for (const t of tables) {
    const { count, error } = await db.from(t).select('*', { count: 'exact', head: true })
    if (error) { unCounted++; cappable.add(t); continue }   // unknown ⇒ treat as cappable
    sizes[t] = count ?? 0
    if ((count ?? 0) > SMALL_MAX) cappable.add(t)
  }
  // 🔴 An uncountable table is CAPPABLE, not exempt. "I could not check"
  // must never land in the same bucket as "it is small".
  chk('B2. every exposed table was counted', unCounted === 0,
    unCounted === 0 ? `${tables.length} counted` : `${unCounted} could not be counted — treated as cappable`)

  const over = Object.entries(sizes).filter(([, n]) => n > CEILING).sort((a, b) => b[1] - a[1])
  console.log(`   past the ${CEILING} ceiling: ${over.map(([t, n]) => `${t} ${n}`).join(', ')}`)
  console.log(`   past ${SMALL_MAX} (cappable as they grow): ${[...cappable].length} table(s)`)

  // ── C. the completeness rule over app/ ────────────────────────────
  console.log('\n── C. app/ reads that cannot confirm they are complete ──')
  const files = tsFiles('app')
  const found: Finding[] = []
  let reads = 0, writes = 0, sanctioned = 0
  const seen = new Map<string, number>()

  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'))
    const re = /\.from\(\s*['"]([a-zA-Z_][\w]*)['"]\s*\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null) {
      const table = m[1]
      const { verdict, cols, inProps } = classifyChain(src, m.index, table, cappable)
      if (verdict === 'write') { writes++; continue }
      if (verdict === 'not-a-select') continue
      reads++
      if (verdict === 'sanctioned') { sanctioned++; continue }
      const line = src.slice(0, m.index).split('\n').length
      const kk = `${f}|${table}|${cols.join(',')}`
      const occ = (seen.get(kk) ?? 0)
      seen.set(kk, occ + 1)
      found.push({ key: `${kk}|${occ}`, where: `${f}:${line}`, table, cols, kind: verdict, inProps })
    }
  }


  chk('C1. the scan reached the code', reads > 200,
    `${reads} read chains, ${writes} writes skipped, ${sanctioned} sanctioned, ${files.length} files`)

  // ── C2. the gate's own calibration, by name ───────────────────────
  // 🔴 THESE THREE ARE WHY THIS SECTION EXISTS. Classifying a read as
  // complete-or-not is a judgement, and both ways of getting it wrong
  // happened while this gate was being written:
  //
  //   • too strict put two correctly-paged, count-asserted reads on the
  //     debt baseline — and a baseline holding correct code teaches the
  //     next reader that the list is noise
  //   • too loose sanctioned ten REAL findings in app/manager/page.tsx
  //     because a 2-level block climb found somebody else's assertion
  //     1,250 lines away
  //
  // So the classifier is pinned against one known-good and one
  // known-bad. If a future change to the heuristic flips either, the
  // gate fails here rather than quietly changing what it protects.
  // ── C2. the classifier, against fixtures ─────────────────────────
  // 🔴 CLASSIFYING A READ IS A JUDGEMENT, AND BOTH WAYS OF GETTING IT
  // WRONG HAPPENED WHILE THIS GATE WAS BEING WRITTEN:
  //
  //   • too strict put correctly-paged, count-asserted reads on the
  //     debt baseline — and a baseline holding correct code teaches the
  //     next reader that the list is noise, so the real entries get
  //     skimmed past with it. Seven entries were this.
  //   • too loose waved through ten REAL findings in
  //     app/manager/page.tsx at once, because a block climb found
  //     somebody else's assertion 1,250 lines away. A false green on a
  //     live defect is strictly worse than a false entry on a list.
  //
  // These were pinned against real files until the baseline reached 0
  // and there was no known-bad site left to name — and every fix in
  // between turned the pin red and moved it. Fixtures do not move.
  const FIXTURE_TABLE = 'residents'
  const FIXTURES: [string, Verdict, string][] = [
    ['const r = await db.from(\'residents\').select(\'*\').eq(\'company\', c)',
      'unbounded', 'a company filter is not a bound — this is the Footprint defect'],
    ['const r = await db.from(\'residents\').select(\'*\').eq(\'property\', p).eq(\'status\', s)',
      'unbounded', 'property plus status bounds nothing; both grow with the business'],
    ['const r = await pageAll((from, to) => db.from(\'residents\').select(\'*\', { count: \'exact\' }).eq(\'company\', c).range(from, to))',
      'sanctioned', 'pageAll pages and asserts against the server count'],
    ['const r = await db.from(\'residents\').select(\'*\', { count: \'exact\', head: true }).eq(\'company\', c)',
      'sanctioned', 'a count-only read has no rows to truncate'],
    ['const r = await db.from(\'residents\').select(\'*\').ilike(\'email\', e)',
      'sanctioned', 'email is structural — one person, one row'],
    ['const r = await db.from(\'residents\').select(\'*\').eq(\'unit\', u).eq(\'property\', p)',
      'sanctioned', 'unit AND property bound to one apartment'],
    ['const r = await db.from(\'residents\').select(\'*\').eq(\'unit\', u)',
      'unbounded', 'unit ALONE is not a bound — unit numbers repeat across properties'],
    ['const r = await db.from(\'residents\').select(\'id\').eq(\'company\', c).limit(SCAN); const SCAN = 1000',
      'near-ceiling-limit', 'a limit at the cap cannot fail loudly — the tow-log dropdowns'],
    ['const r = await db.from(\'residents\').insert(rows).select(\'id\')',
      'write', 'an insert returning ids is not a table read'],
    ['{ const n = 0; const r = await db.from(\'residents\').select(\'*\', { count: \'exact\' }).eq(\'company\', c); if (r.data.length !== count) return }',
      'sanctioned', 'asks for the count and compares against it, so it cannot lie'],
    ['{ const other = await db.from(\'x\').select(\'*\', { count: \'exact\' }); if (a.length !== count) {} const r = await db.from(\'residents\').select(\'*\').eq(\'company\', c) }',
      'unbounded', 'sharing a scope with someone else\'s assertion is not asserting'],
  ]
  const cappableFixture = new Set([FIXTURE_TABLE])
  let fixturesRun = 0
  const fixtureFails: string[] = []
  for (const [code, want, why] of FIXTURES) {
    const idx = code.indexOf(".from('" + FIXTURE_TABLE + "')")
    if (idx < 0) { fixtureFails.push(`fixture does not contain the table: ${why}`); continue }
    const got = classifyChain(code, idx, FIXTURE_TABLE, cappableFixture).verdict
    fixturesRun++
    if (got !== want) fixtureFails.push(`wanted ${want}, got ${got} — ${why}\n        ${code.slice(0, 110)}`)
  }
  chk(`C2. the classifier agrees with all ${FIXTURES.length} fixtures`, fixtureFails.length === 0,
    fixtureFails.length === 0
      ? `${fixturesRun} judged`
      : '\n     ' + fixtureFails.join('\n     '))
  chk('C3. every fixture was actually judged', fixturesRun === FIXTURES.length,
    `${fixturesRun} of ${FIXTURES.length} — a fixture that is never run verifies nothing`)

  // ── D. the ratchet ────────────────────────────────────────────────
  console.log('\n── D. the ratchet ──')
  const currentKeys = found.map(f => f.key).sort()

  if (REBASELINE) {
    fs.writeFileSync(BASELINE, JSON.stringify({
      recorded_at: new Date().toISOString(),
      note: 'Known reads that cannot confirm completeness. MUST ONLY SHRINK. Not permission — an inventory of debt.',
      count: currentKeys.length,
      sites: found.map(f => ({ key: f.key, where: f.where, table: f.table, cols: f.cols, kind: f.kind })),
    }, null, 2) + '\n')
    console.log(`📋 baseline rewritten: ${currentKeys.length} site(s) → ${BASELINE}`)
    console.log('   🔴 Commit this together with the fix that shrank it, never on its own.')
    process.exit(0)
  }

  if (!fs.existsSync(BASELINE)) {
    chk('D1. baseline exists', false, `${BASELINE} missing — run with --rebaseline to record it`)
  } else {
    const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as
      { count: number; sites: Array<{ key: string; where: string; table: string }> }
    const baseKeys = new Set(base.sites.map(s => s.key))
    const added = found.filter(f => !baseKeys.has(f.key))
    const fixed = base.sites.filter(s => !currentKeys.includes(s.key))

    chk('D1. no NEW read that cannot confirm completeness', added.length === 0,
      added.length === 0
        ? `${currentKeys.length} known, none new`
        : '\n     ' + added.map(a => `${a.where}  ${a.table}  [${a.cols.join(',')}]  ${a.kind}`).join('\n     '))

    chk(`D2. the count did not rise (baseline ${base.count})`, currentKeys.length <= base.count,
      `now ${currentKeys.length}`)

    if (fixed.length > 0) {
      console.log(`   ✨ ${fixed.length} baseline site(s) no longer match — rerun with --rebaseline in the fix commit:`)
      for (const s of fixed.slice(0, 12)) console.log(`      ${s.where}  ${s.table}`)
    }

    // Candidates for being LIVE rather than latent, so the queue orders
    // itself. Not proof — each still has to be measured. Of the three
    // this listed on 2026-12-08, one truncated and two were held small
    // by a role filter.
    //
    // 🔴 `.in('property', …)` COUNTS AS COMPANY-WIDE. Filtering by a
    // SET of properties is categorically unlike filtering by one, and
    // naming the column `property` made it look scoped: the CA
    // analytics pass read was `.in('property', propNames)` over every
    // A1 property and returned 1,000 of 4,322 — 23% — with September
    // and November showing 0 passes against 1,130 and 540. It was not
    // on this list, and that omission is why I went looking at
    // visitor_passes by measurement rather than by the gate's ranking.
    const liveCandidates = found.filter(f => {
      if (f.cols.some(c => STRUCTURAL[c])) return false
      if ((sizes[f.table] ?? 0) <= CEILING) return false
      return (f.cols.includes('company') && !f.cols.includes('property')) || f.inProps
    })
    console.log(`\n   candidates for live truncation (company-wide in effect): ${liveCandidates.length}`)
    for (const f of liveCandidates) console.log(`      ${f.where}  ${f.table}  [${f.cols.join(',')}]`)
    const byTable = new Map<string, number>()
    for (const f of found) byTable.set(f.table, (byTable.get(f.table) ?? 0) + 1)
    console.log(`   remaining by table: ${[...byTable.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(', ')}`)
  }

  // ── E. the six fixed, by name ─────────────────────────────────────
  // The rules above would also catch these. Naming them means a future
  // "simplification" fails with the consequence attached rather than as
  // an anonymous count.
  console.log('\n── E. the six fixed on 2026-12-07/08, by name ──')
  const NAMED: [string, string, RegExp, string][] = [
    ['app/api/register/claim/route.ts', 'residents',
      /\.from\(\s*['"]residents['"]\s*\)[\s\S]{0,400}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      '277 Orleans residents were told "no record"'],
    ['app/lib/import-batch-review.ts', 'user_roles (batch)',
      /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,300}?\.in\(\s*['"]email['"]/,
      'the existing-login check was blind to 347 addresses'],
    ['app/api/admin/user-active/route.ts', 'user_roles',
      /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,300}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      'the caller and target lookups refused users who exist'],
    ['app/lib/bulk-onboarding-auth.ts', 'user_roles',
      /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,300}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      'a new company_admin was told their account has no active role'],
    ['app/lib/import-batch-review.ts', 'user_roles (operator)',
      /authorizeImportOperator[\s\S]{0,900}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      'a new super-admin was refused the whole import console'],
    ['app/admin_console/page.tsx', 'residents (footprint)',
      /pageAllResidentProperties[\s\S]{0,600}?pageAll<[\s\S]{0,200}?\.range\(from,\s*to\)/,
      'the per-property breakdown summed to exactly 1,000 against 1,312'],
  ]
  for (const [file, label, re, why] of NAMED) {
    const src = stripComments(fs.readFileSync(file, 'utf8'))
    chk(`E. ${path.basename(file)} — ${label}`, re.test(src),
      re.test(src) ? 'still narrowed' : `🔴 ${why} — restored`)
  }

  // Count-asserted, derived by RUNNING this gate.
  const EXPECTED = 15
  const ran = checks
  console.log('')
  chk(`all ${EXPECTED} checks were reached`, ran === EXPECTED, `ran ${ran}`)

  console.log(fails === 0
    ? `\n✅ all green — ${checks} checks; ${currentKeys.length} known site(s) on the baseline, none new`
    : `\n❌ ${fails} FAILED of ${checks}`)
  process.exit(fails === 0 ? 0 : 1)
}

main().catch(e => { console.error('🔴 gate errored — NOTHING VERIFIED:', e); process.exit(2) })
