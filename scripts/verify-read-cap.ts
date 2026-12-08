// ════════════════════════════════════════════════════════════════════
// verify:readcap — no silent 1,000-row truncation on a live path
// ════════════════════════════════════════════════════════════════════
// THE CLASS, found three times on 2026-12-07 (186672c, 6258f14, 6a8e55d):
// a `.from(t).select(...)` with no narrowing filter, matched in Node.
// PostgREST answers at most 1,000 rows and raises NO ERROR, so the code
// reasons over part of the table and reports its conclusion as fact.
// Truncation is in PHYSICAL order, so the rows dropped are the most
// recently inserted — the newest bulk batch, the newest manager.
//
//   • /api/register/claim told 277 Orleans residents "no record" for a
//     day because residents is 1,376
//   • import-batch-review's existing-login check was blind to 347
//     addresses, so it would have cleared a file the loader then aborts
//   • the admin role lookups refused users who plainly exist, and would
//     have refused every NEW manager A1 adds
//
// 🔴 MEASURED, NOT ASSUMED. The ceiling is 1,000 and `.limit()` does not
// lift it: .limit(1500) returns 1000, .range(0,1499) returns 1000. So a
// limit or range SPAN over 1,000 is itself a silent truncation, and this
// gate fails those too.
//
// 🔴 THE ALLOWLIST IS AN ARGUMENT, NOT A MUTE, and it cannot go stale
// silently: every allowlisted table is COUNTED LIVE and the entry fails
// once the table passes SMALL_MAX. "It is small" stops being true
// without anyone editing this file, which is exactly how the three
// incidents above happened — `residents` was 423 rows when that code was
// written.
//
// Scans app/ only. scripts/ is excluded deliberately: a gate may read
// unfiltered ON PURPOSE to prove the cap still bites, which
// verify:claimread does.
//
// Usage: npm run verify:readcap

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
/** Headroom: an allowlisted table must stay well clear of the ceiling. */
const SMALL_MAX = 500

/**
 * Tables an unfiltered read may have, each with the reason it is bounded.
 * A reason is a claim about what limits the row count — not "it is small
 * today", which is what every one of these was before it wasn't.
 */
const SMALL: Record<string, string> = {
  companies:              'one row per paying tenant; A1-scale business, bounded by sales, not by tenant data',
  properties:             'one row per property across all tenants; bounded by companies × their portfolio',
  drivers:                'one row per enforcement driver per tenant',
  proposal_codes:         'one row per sales proposal issued by hand',
  storage_facilities:     'one row per tow-storage yard, entered by an operator',
  import_batches:         'one row per bulk upload, entered by a CA by hand',
  guest_auth_long_chains: 'a view of renewal chains past a threshold; bounded by the threshold',
}

function env(k: string): string {
  const raw = fs.readFileSync('.env.local', 'utf8')
  const m = raw.match(new RegExp('^' + k + '=(.*)$', 'm'))
  if (!m) throw new Error(`${k} missing from .env.local`)
  return m[1].trim().replace(/^["']|["']$/g, '')
}

/**
 * Comments removed, string literals respected.
 *
 * 🔴 NOT OPTIONAL, AND NOT A STYLE CHOICE. The fixes for this class
 * quote the OLD broken code in their own comments — "this was
 * `.from('user_roles').select('email, role')` with no filter" — so a
 * scanner that skips this step reports the fix as the bug. My own
 * throwaway scan did exactly that and produced two false positives on
 * code I had just corrected.
 * (feedback_source_text_gates_need_word_boundaries.md)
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
      // 🔴 ONE NEWLINE OUT FOR EVERY NEWLINE IN. Collapsing a block
      // comment to a space shifts every line number after it, and this
      // file is heavily commented: the first run of this gate reported
      // bulk-onboarding-auth.ts:94 for a read that lives at :156. A gate
      // that names the wrong line sends the next reader to innocent code
      // and gets disbelieved — which is worse than silence.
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
 * 🔴 PARSED TO THE END OF THE CHAIN, NOT A FIXED WINDOW. A window-based
 * regex is how verify:remountkeys stayed green for seven weeks over an
 * unkeyed mount (06940c4): the window ended mid-expression and the thing
 * being looked for sat outside it. A `.select()` and its `.ilike()` are
 * routinely 10 lines apart here.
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

/** Methods that bound how many rows the server can return. */
const NARROWING = /\.(eq|neq|ilike|like|in|is|gt|gte|lt|lte|contains|containedBy|overlaps|filter|match|or|not|textSearch|rangeGt|rangeLt|maybeSingle|single|csv)\(/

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

async function main() {
  const db = createClient(env('NEXT_PUBLIC_SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false },
  })

  // ── A. the ceiling is still 1,000, and limit does not lift it ──────
  // If this ever changes, every rule below is calibrated wrong and the
  // gate must be recalibrated rather than trusted.
  console.log('── A. the ceiling, measured ──')
  const { count: biggest } = await db.from('audit_logs').select('*', { count: 'exact', head: true })
  if ((biggest ?? 0) <= CEILING) {
    chk('A0. a table big enough to measure the ceiling exists', false,
      `audit_logs is ${biggest}; this gate cannot measure the cap and verifies NOTHING about it`)
  } else {
    const { data: unl } = await db.from('audit_logs').select('id')
    const { data: wide } = await db.from('audit_logs').select('id').limit(CEILING + 500)
    chk('A1. an unfiltered read is capped at the ceiling', (unl ?? []).length === CEILING,
      `${unl?.length} rows of ${biggest}`)
    chk(`A2. .limit(${CEILING + 500}) does NOT lift it`, (wide ?? []).length === CEILING,
      `${wide?.length} rows — so a limit over the ceiling is itself a silent truncation`)
  }

  // ── B. the allowlist is still true ────────────────────────────────
  console.log('\n── B. every allowlisted table is still small, counted live ──')
  const sizes: Record<string, number | null> = {}
  for (const [t, why] of Object.entries(SMALL)) {
    const { count, error } = await db.from(t).select('*', { count: 'exact', head: true })
    sizes[t] = error ? null : (count ?? 0)
    if (error) {
      chk(`B. ${t}`, false, `could not be counted (${error.code}) — an unverified bound is not a bound`)
      continue
    }
    chk(`B. ${t.padEnd(24)} ${String(count).padStart(6)} rows`, (count ?? 0) <= SMALL_MAX,
      (count ?? 0) <= SMALL_MAX ? why
        : `🔴 past ${SMALL_MAX}. The reason on file ("${why}") no longer holds. Narrow its unfiltered reads BEFORE it reaches ${CEILING}.`)
  }


  // ── C. which tables are over the ceiling, for the record ──────────
  console.log('\n── C. tables past the ceiling (an unfiltered read here is a bug) ──')
  const BIG = ['residents', 'user_roles', 'vehicles', 'visitor_passes', 'audit_logs', 'violations', 'spaces']
  const over: string[] = []
  for (const t of BIG) {
    const { count, error } = await db.from(t).select('*', { count: 'exact', head: true })
    if (error) continue
    sizes[t] = count ?? 0
    const flag = (count ?? 0) > CEILING
    if (flag) over.push(t)
    console.log(`   ${t.padEnd(18)} ${String(count).padStart(7)}${flag ? '  🔴 over' : ''}`)
  }

  // ── D. the source rule ────────────────────────────────────────────
  console.log('\n── D. app/ reads ──')
  const files = tsFiles('app')
  const offenders: string[] = []
  const wideWindows: string[] = []
  let scanned = 0
  let writes = 0

  for (const f of files) {
    const src = stripComments(fs.readFileSync(f, 'utf8'))
    const re = /\.from\(\s*['"]([a-zA-Z_][\w]*)['"]\s*\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null) {
      const table = m[1]
      const ch = chainFrom(src, m.index)

      // 🔴 A WRITE IS NOT A READ, AND `.select(` ALONE DOES NOT TELL
      // THEM APART. `.insert(rows).select('id')` ends in a select, but
      // it returns only the rows just written — bounded by the array
      // passed in, not by the table. Testing for `.select(` anywhere in
      // the chain reported 8 of these as unfiltered full-table reads on
      // the first run (6 in prospect-demo.ts, 2 violation_photos
      // inserts), which is the shape that gets a gate's real findings
      // ignored along with its noise.
      if (/\.(insert|update|upsert|delete)\(/.test(ch)) { writes++; continue }
      if (!/\.select\(/.test(ch)) continue
      scanned++
      const line = src.slice(0, m.index).split('\n').length
      const where = `${f}:${line}`

      // head:true count-only reads return no rows at all.
      const countOnly = /count:\s*['"]exact['"]/.test(ch) && /head:\s*true/.test(ch)

      // A limit or range asking for more than the ceiling is capped.
      for (const lm of ch.matchAll(/\.limit\(\s*(\d+)\s*\)/g)) {
        if (Number(lm[1]) > CEILING) wideWindows.push(`${where} .limit(${lm[1]}) on ${table}`)
      }
      for (const rm of ch.matchAll(/\.range\(\s*(\d+)\s*,\s*(\d+)\s*\)/g)) {
        if (Number(rm[2]) - Number(rm[1]) + 1 > CEILING) {
          wideWindows.push(`${where} .range(${rm[1]},${rm[2]}) spans ${Number(rm[2]) - Number(rm[1]) + 1} on ${table}`)
        }
      }

      if (countOnly) continue
      const narrowed = NARROWING.test(ch) || /\.range\(/.test(ch) || /\.limit\(/.test(ch)
      if (narrowed) continue
      if (SMALL[table]) continue
      offenders.push(`${where}  .from('${table}')  (${sizes[table] ?? '?'} rows)`)
    }
  }

  chk('D1. the scan actually looked at something', scanned > 20,
    `${scanned} read chains (+${writes} writes skipped) in ${files.length} files`)

  chk('D2. no unfiltered read on a table without a stated small bound', offenders.length === 0,
    offenders.length === 0
      ? `${scanned} chains, ${Object.keys(SMALL).length} allowlisted tables`
      : '\n     ' + offenders.join('\n     '))

  chk(`D3. no .limit()/.range() asking for more than the ${CEILING} ceiling`, wideWindows.length === 0,
    wideWindows.length === 0 ? 'none' : '\n     ' + wideWindows.join('\n     '))

  // 🔴 The three sites fixed on 2026-12-07, by name. The generic rule
  // above would also catch them, but naming them means a future
  // "simplification" fails with the reason attached rather than as an
  // anonymous count.
  console.log('\n── E. the five fixed on 2026-12-07, by name ──')
  const NAMED: [string, string, RegExp, string][] = [
    ['app/api/register/claim/route.ts', 'residents',
      /\.from\(\s*['"]residents['"]\s*\)[\s\S]{0,400}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      '277 Orleans residents were told "no record"'],
    ['app/lib/import-batch-review.ts', 'user_roles',
      /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,300}?\.in\(\s*['"]email['"]/,
      'the existing-login check was blind to 347 addresses'],
    ['app/api/admin/user-active/route.ts', 'user_roles',
      /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,300}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      'the caller and target lookups refused users who exist'],
    // Found by the generic rule above on this gate's FIRST run, after
    // commits 1–3 had been pushed as "the other user_roles sites" —
    // which is the argument for the class gate rather than a site list.
    ['app/lib/bulk-onboarding-auth.ts', 'user_roles',
      /\.from\(\s*['"]user_roles['"]\s*\)[\s\S]{0,300}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      'a new company_admin was told their account has no active role'],
    ['app/lib/import-batch-review.ts', 'user_roles-operator',
      /authorizeImportOperator[\s\S]{0,900}?\.ilike\(\s*['"]email['"]\s*,\s*escapeIlikeValue\(/,
      'a new super-admin was refused the whole import console'],
  ]
  for (const [file, table, re, why] of NAMED) {
    const src = stripComments(fs.readFileSync(file, 'utf8'))
    chk(`E. ${path.basename(file)} still narrows its ${table} read`, re.test(src),
      re.test(src) ? 'ok' : `🔴 ${why} — restored`)
  }

  // Count-asserted, derived by RUNNING this gate.
  const EXPECTED = 17
  const ran = checks
  console.log('')
  chk(`all ${EXPECTED} checks were reached`, ran === EXPECTED, `ran ${ran}`)

  console.log(fails === 0
    ? `\n✅ all green — ${checks} checks; ${over.length} table(s) past the ceiling, none read unfiltered`
    : `\n❌ ${fails} FAILED of ${checks}`)
  process.exit(fails === 0 ? 0 : 1)
}

main().catch(e => { console.error('🔴 gate errored — NOTHING VERIFIED:', e); process.exit(2) })
