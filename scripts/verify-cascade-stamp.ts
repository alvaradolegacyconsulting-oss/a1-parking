#!/usr/bin/env tsx
// ════════════════════════════════════════════════════════════════════
// verify:cascadestamp — a cascade deactivation writes the full stamp
// ════════════════════════════════════════════════════════════════════
// 2026-12-20 ruling, after the add-on 2 report.
//
// Three sites flip `vehicles.is_active` as a consequence of a resident
// leaving. For months they wrote `is_active: false` and NOTHING ELSE,
// which produced 68 rows reading `status = 'active'` while being
// inactive for enforcement — one surface saying one thing and
// enforcement doing another, with no deactivation stamp to say which of
// the three paths had done it.
//
// 🔴 NO BACKFILL, BY RULING. The existing rows stay as they are: the
// enforcement decision on each was made against what the screen said at
// the time. So this gate asserts the CODE, and reports the existing
// count as a baseline that must not GROW.
import fs from 'fs'
import { createClient } from '@supabase/supabase-js'

let fails = 0
const chk = (n: string, ok: boolean, d = '') => { if (!ok) fails++; console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`) }

// Every site that deactivates a vehicle as a CONSEQUENCE of a resident
// leaving. Keyed by file + the function it lives in.
// 🔴 FOUR, NOT THREE. The add-on 2 report named three and missed the
// CA portal's copy of the admin portal's unit cascade — identical in
// shape, same defect, same file pattern. The ruling said "the three
// cascade sites" because the report said three.
const SITES: Array<{ file: string; actor: string }> = [
  { file: 'app/lib/manager-crm-writes.ts', actor: 'actorEmail' },
  { file: 'app/manager/page.tsx',          actor: 'managerEmail' },
  { file: 'app/admin/page.tsx',            actor: 'adminEmail' },
  { file: 'app/company_admin/page.tsx',    actor: 'role?.email' },
]

// 🔴 ONE DOCUMENTED EXCEPTION, BY NAME. /api/admin/property-active
// deactivates an entire PROPERTY's vehicles, not a departed resident's.
// 'resident_removed' would be the wrong reason there and the right one
// has not been ruled, so it stays bare — deliberately, and visibly,
// rather than being quietly swept into the class check.
const KNOWN_BARE = 'app/api/admin/property-active/route.ts'

// 🔴 NOT A CASCADE, EXCLUDED BY NAME. manager/page.tsx's removeVehicle()
// is a direct Remove button, not a consequence of a resident leaving. It
// already writes status alongside is_active, so it is not the bare-flip
// defect — but it writes no reason, no actor and no timestamp. The
// reason is the blocker: that button has no reason UI at all (the code
// says so, and calls route consolidation a separate UX pass), and
// inventing 'other' for it would stamp a meaningless reason on real
// rows. Filed rather than guessed:
// docs/backlog/direct-remove-vehicle-has-no-deactivation-stamp-2026-12-20.md
const NOT_A_CASCADE = ['removeVehicle']

/**
 * The object literal passed to the `.update({...})` that follows a
 * `from('vehicles')`, parsed by brace matching.
 *
 * 🔴 NOT A CHARACTER WINDOW. The first version of this gate sliced a
 * fixed number of characters after the function name and asked whether
 * the keys appeared in it. That reported `status` present and the other
 * three absent on a site where all four were present — the window
 * simply ended mid-object — and reported "no vehicles update found" on
 * two sites where the name it anchored on was a CALL, not the
 * definition. A gate that measures a window instead of the construct
 * reports on where its window fell.
 */
function vehicleUpdateBlocks(src: string): Array<{ line: number; body: string }> {
  const out: Array<{ line: number; body: string }> = []
  const re = /from\(['"]vehicles['"]\)\s*\n?\s*\.update\(\{/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    let depth = 1
    let i = m.index + m[0].length
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') depth--
      i++
    }
    out.push({
      line: src.slice(0, m.index).split('\n').length,
      body: src.slice(m.index + m[0].length, i - 1),
    })
  }
  return out
}

function read(p: string): string {
  if (!fs.existsSync(p)) {
    console.log(`❌ SETUP FAILED — NOTHING VERIFIED: ${p} does not exist`)
    process.exit(2)
  }
  return fs.readFileSync(p, 'utf8')
}
const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
   .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length))

const main = async () => {
  console.log('── A. no bare is_active flip survives on vehicles ──')
  // 🔴 THE CLASS CHECK, not a per-site one. Any `.update({ is_active:
  // false })` with no other key is the defect, wherever it appears.
  // Parsed per occurrence and COUNTED, so a site added later cannot hide
  // by being outside the list above.
  let bare = 0
  let parsed = 0
  for (const f of [...SITES.map(s => s.file), KNOWN_BARE]) {
    const src = strip(read(f))
    for (const b of vehicleUpdateBlocks(src)) {
      parsed++
      // Bare = is_active and nothing else that matters.
      if (!/is_active:\s*false/.test(b.body)) continue
      if (/status:/.test(b.body)) continue
      if (f === KNOWN_BARE) {
        console.log(`   ⚠ ${f}:${b.line} — bare, and deliberately so (whole-property deactivation; the reason has not been ruled)`)
        continue
      }
      bare++
      console.log(`   ❌ ${f}:${b.line} — a bare is_active flip on vehicles`)
    }
  }
  // 🔴 ASSERT THE COUNT. Without it, a regex that stops matching makes
  // this section pass by measuring nothing at all.
  chk('🔴 every vehicles update was parsed', parsed >= 5,
    `${parsed} block(s) parsed across ${SITES.length + 1} files — expected at least 5`)
  chk('🔴 no cascade site writes is_active alone', bare === 0, `${bare} site(s)`)

  console.log('\n── B. each cascade site writes the full stamp ──')
  for (const site of SITES) {
    const src = strip(read(site.file))
    // The stamped block in this file — the one that deactivates. A file
    // may hold other vehicles updates (approve, decline); those are not
    // this gate's business, so the deactivating one is picked by what it
    // writes rather than by where it sits.
    const lines = src.split('\n')
    // Which function a block sits in — the nearest `function <name>` or
    // `const <name> = async` ABOVE it. Used only to exclude the
    // non-cascade sites by name, so a block whose owner cannot be
    // identified is still checked rather than skipped.
    const ownerOf = (line: number): string => {
      for (let i = line - 1; i >= 0; i--) {
        const m = lines[i].match(/(?:async\s+)?function\s+([A-Za-z0-9_]+)|const\s+([A-Za-z0-9_]+)\s*=\s*async/)
        if (m) return m[1] ?? m[2] ?? ''
      }
      return ''
    }
    const blocks = vehicleUpdateBlocks(src)
      .filter(b => /is_active:\s*false/.test(b.body) && !/status:\s*'declined'/.test(b.body)
                   && !/status:\s*'pending'/.test(b.body))
      .filter(b => {
        const owner = ownerOf(b.line)
        if (NOT_A_CASCADE.includes(owner)) {
          console.log(`   ⚠ ${site.file.split('/').pop()}:${b.line} in ${owner}() — not a cascade, excluded by name (see NOT_A_CASCADE)`)
          return false
        }
        return true
      })
    if (blocks.length === 0) {
      chk(`${site.file} has a deactivating vehicles update`, false,
        `${vehicleUpdateBlocks(src).length} vehicles update(s) found, none deactivating — renamed, removed, or this gate no longer measures it`)
      continue
    }
    for (const b of blocks) {
      const where = `${site.file.split('/').pop()}:${b.line}`
      chk(`${where} → status: 'deactivated'`, /status:\s*'deactivated'/.test(b.body),
        b.body.match(/status:[^,\n]*/)?.[0] ?? 'no status key')
      chk(`${where} → deactivation_reason: 'resident_removed'`,
        /deactivation_reason:\s*'resident_removed'/.test(b.body),
        b.body.match(/deactivation_reason:[^,\n]*/)?.[0] ?? 'absent')
      chk(`${where} → deactivated_at`, /deactivated_at:/.test(b.body))
      // 🔴 AN ACTOR, NOT A HARDCODED STRING. `deactivated_by: 'system'`
      // would satisfy a presence check and tell nobody who did it.
      // 🔴 THE ACTOR MUST APPEAR IN THE VALUE, not necessarily at the
      // start of it. The first version anchored the identifier straight
      // after the colon and failed on
      // `deactivated_by: (role?.email || user?.email || '')...` — a
      // correct value with a fallback chain. What matters is that a real
      // actor is referenced at all: `deactivated_by: 'system'` would
      // satisfy a presence check and tell nobody who did it.
      const byValue = b.body.match(/deactivated_by:([^,\n]*)/)?.[1] ?? ''
      chk(`${where} → deactivated_by carries ${site.actor}`,
        byValue.includes(site.actor),
        byValue.trim() || 'absent')
    }
  }

  console.log('\n── C. baseline: the existing rows must not grow ──')
  const env = fs.readFileSync('.env.local', 'utf8')
  const g = (k: string) => (env.match(new RegExp('^' + k + '=(.*)$', 'm'))?.[1] || '').trim()
  const db = createClient(g('NEXT_PUBLIC_SUPABASE_URL'), g('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })

  // 🔴 THE BASELINE IS 68, MEASURED 2026-12-20, AND IS NOT A TARGET OF
  // ZERO. The ruling is no backfill, so these rows stay.
  //
  // 🔴 BUT A RAW COUNT CANNOT BE THE FAILURE (corrected 2026-12-21).
  // The first version failed whenever the count exceeded 68. It went to
  // 70 the next morning — two A1 vehicles at Alden Park, deactivated in
  // production by the code that is STILL DEPLOYED, because this fix sits
  // on an unpushed branch. The gate was red for the one reason that is
  // not a defect: the fix is not live yet. A gate that goes red on its
  // own subject matter working as expected gets ignored, and then it is
  // not a gate.
  //
  // So the count is REPORTED, and the hard failure is reserved for the
  // shape only the NEW code can produce: is_active = false with
  // status = 'active' AND a deactivated_at stamp. The old code writes no
  // stamp at all, so it cannot make that row. A row with a stamp and the
  // wrong status means the new cascade ran and still got it wrong, which
  // is the actual regression this gate exists to catch — and it is
  // detected on day one, deployed or not.
  //
  // RE-ARMED 2026-12-21, after the cascade fix was deployed in 42842e3.
  //
  // 🔴 RE-BASELINED 68 -> 70 AT THE SAME TIME, and the two extra rows are
  // not a regression: they are two A1 vehicles at Alden Park that the
  // still-deployed pre-fix cascade deactivated between the Dec 20 ruling
  // and the Dec 21 deploy. The ruling is "going forward only, no
  // backfill", so they stay as they are and the baseline moves to meet
  // them. Enforcing against 68 would have failed on rows the ruling
  // deliberately left alone, which is a gate failing on its own
  // subject's history rather than on the code under test.
  //
  // Enforcement is now the DEFAULT rather than an env var someone has to
  // remember: uat.ts spawns this gate as a child process, so a flag set
  // only in the npm script would be absent whenever the file is run
  // directly. CASCADE_BASELINE_ENFORCE=0 still turns it off for a
  // deliberate re-baseline run.
  const BASELINE = 70
  const q = await db.from('vehicles').select('id', { count: 'exact', head: true })
    .eq('is_active', false).eq('status', 'active')
  const stamped = await db.from('vehicles')
    .select('id, property, deactivated_at, deactivated_by')
    .eq('is_active', false).eq('status', 'active').not('deactivated_at', 'is', null)

  if (q.error) {
    chk('the baseline count is readable', false, q.error.message)
  } else if (stamped.error) {
    // 🔴 A read error is not "none". Fail-closed needs a third outcome.
    chk('the stamped-but-wrong-status read succeeded', false,
      `${stamped.error.message} — cannot tell a new-code regression from an old-code row, so NOTHING is verified here`)
  } else {
    const n = q.count ?? -1
    const bad = stamped.data ?? []
    const enforce = process.env.CASCADE_BASELINE_ENFORCE !== '0'

    // The real regression test, live from day one.
    chk("🔴 no row carries a deactivated_at stamp with status='active'",
      bad.length === 0,
      bad.length
        ? `${bad.length} row(s) — ${bad.slice(0, 5).map(r => `id ${r.id} @ ${r.property} by ${r.deactivated_by ?? 'NULL'}`).join('; ')}. Only the NEW cascade writes deactivated_at, so this is the new code setting the stamp and leaving status wrong.`
        : 'the old code wrote no stamp at all, so any such row would be the new cascade misbehaving')

    if (n > BASELINE && !enforce) {
      console.log(`   ⚠ ${n} rows — ${n - BASELINE} more than the baseline of ${BASELINE}.`)
      console.log('      Enforcement is OFF for this run (CASCADE_BASELINE_ENFORCE=0), so growth is not')
      console.log('      counted as a failure. Re-baseline the constant, then drop the flag to re-arm.')
      console.log("      SELECT id, property, created_at FROM vehicles WHERE is_active = false AND status = 'active' ORDER BY created_at DESC;")
    } else {
      chk(`🔴 no NEW status='active' + is_active=false rows (baseline ${BASELINE}, enforced)`, n <= BASELINE,
        n > BASELINE
          ? `${n} rows — ${n - BASELINE} more than the baseline, and CASCADE_BASELINE_ENFORCE is set. A cascade site is writing is_active alone again.`
          : `${n} rows${n < BASELINE ? ` (${BASELINE - n} fewer — someone cleaned up, which the ruling did not ask for)` : ' — unchanged'}`)
    }
  }

  console.log(fails ? `\n❌ ${fails} FAILURE(S).` : '\n✅ all green — the stamp is written at every cascade site.')
  process.exit(fails ? 1 : 0)
}
main().catch(e => { console.error('❌ SETUP FAILED — NOTHING VERIFIED:', e.message); process.exit(2) })
