#!/usr/bin/env tsx
// ════════════════════════════════════════════════════════════════════
// verify:claimpending — the /claim pending-approval branch
// ════════════════════════════════════════════════════════════════════
// Add-on 3 of the 2026-12-20 GO.
//
// 🔴 WHY THIS IS A SOURCE GATE AND NOT AN END-TO-END ONE. /api/register/
// claim checks Turnstile BEFORE any lookup, on purpose, so a bot cannot
// probe it at all. There is no server-side bypass and adding one would
// be a worse hole than anything this gate protects. So the branch's
// BEHAVIOUR is checked by hand on a phone (see the morning hand-off) and
// its INVARIANTS are checked here, where they can be checked on every
// run. The gate says which is which rather than implying it proved more
// than it did.
//
// What it asserts, all of which are the difference between "a scoped
// message" and "an enumeration oracle":
//   A. the branch fires only where no_match fired
//   B. it sends no invite and creates no role row
//   C. it keys on status='pending' AND the property, not on is_active
//   D. a staff role still wins, and a read failure fails closed
//   E. exactly one non-identical body exists, and the server owns it
//   F. the client renders it only on the server's discriminator
//   G. every branch is still audited
//   H. live data: how large the disclosed set actually is
import fs from 'fs'
import { createClient } from '@supabase/supabase-js'

let fails = 0
const chk = (n: string, ok: boolean, d = '') => { if (!ok) fails++; console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`) }

const ROUTE = 'app/api/register/claim/route.ts'
const FORM  = 'app/claim/ClaimForm.tsx'

function read(p: string): string {
  if (!fs.existsSync(p)) {
    console.log(`❌ SETUP FAILED — NOTHING VERIFIED: ${p} does not exist`)
    process.exit(2)
  }
  return fs.readFileSync(p, 'utf8')
}

// Line-preserving comment strip: a claim made in a comment is not a
// claim made in the code, and a block comment that collapsed would shift
// every line number this gate reports.
const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
   .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length))

const main = async () => {
  const routeSrc = read(ROUTE)
  const formSrc  = read(FORM)
  const route = strip(routeSrc)
  const form  = strip(formSrc)

  // ── the slice every section below reads, taken BEFORE anything is
  // printed ──
  //
  // 🔴 THIS RUNS FIRST ON PURPOSE. When it sat after sections A and B,
  // the negative control printed four green lines and THEN said NOTHING
  // VERIFIED — and those greens were vacuous (`invite > -1` is true for
  // any file). A run that cannot measure must not show a single tick
  // before it says so.
  const notMatch = route.indexOf('if (!match) {')
  const pendingFind = route.indexOf("norm(r.status) === 'pending'")
  const noMatchReturn = route.indexOf("return done(db, t0, 'no_match'")
  const blockEnd = noMatchReturn
  if (!(notMatch > 0 && pendingFind > 0 && blockEnd > notMatch)) {
    console.log(`❌ SETUP FAILED — NOTHING VERIFIED: could not slice the pending block ` +
      `(!match@${notMatch}, pending@${pendingFind}, no_match return@${blockEnd})`)
    process.exit(2)
  }

  console.log('── A. the branch fires only where no_match fired ──')
  // The pending lookup must live inside the `if (!match) {` block, and
  // the no_match return must still be reachable after it.
  // 🔴 ANCHORED ON THE RETURN, NOT THE LITERAL (see above). `'no_match'`
  // appears first in the ClaimOutcome union, hundreds of lines ABOVE the
  // branch. Anchoring on the bare literal made every slice empty and
  // every check in sections C and D report a failure it had not
  // measured — the gate's first run caught it.
  chk('the !match block exists', notMatch > 0)
  chk('the pending lookup is inside it', pendingFind > notMatch, `!match@${notMatch} pending@${pendingFind}`)
  chk('no_match is still returned after it', noMatchReturn > pendingFind,
    `pending@${pendingFind} no_match@${noMatchReturn}`)
  // No branch above the matcher may ACT on pending — that would change a
  // branch that used to be identical.
  //
  // 🔴 NARROWED TO THE ACTUAL CLAIM, not relaxed. The first version
  // asserted the word 'pending' was absent from everything above the
  // matcher, which is false by construction: the ClaimOutcome union and
  // PENDING_ANSWER are declarations and they belong at the top of the
  // file. A declaration is not a branch. What must be absent is a
  // pending ROW TEST and a pending RETURN.
  const prefix = route.slice(0, notMatch)
  chk('no row tests pending before the matcher',
    !/=== 'pending'/.test(prefix) && !/\.status\s*===\s*['"]pending/.test(prefix),
    'a pre-matcher branch reads a resident status')
  chk('nothing returns the pending answer before the matcher',
    !/return done\([^)]*'pending_approval'/.test(prefix) && !prefix.includes('PENDING_ANSWER)'),
    'the pending body must be reachable only from the !match path')

  console.log('\n── B. no invite, no role row ──')
  const invite = route.indexOf('inviteUserByEmail')
  const roleInsert = route.indexOf("from('user_roles').insert")
  chk('the invite call is AFTER the pending return', invite > pendingFind, `invite@${invite}`)
  chk('the role insert is AFTER the pending return', roleInsert > pendingFind, `insert@${roleInsert}`)
  // The pending block itself must contain neither.
  const block = route.slice(notMatch, blockEnd)
  chk('the pending block contains no invite', !block.includes('inviteUserByEmail'))
  chk('the pending block creates no role row', !block.includes('.insert('))

  console.log('\n── C. keyed on the status and the property ──')
  chk("it requires status === 'pending'", /norm\(r\.status\) === 'pending'/.test(block))
  chk('it requires the same property', /norm\(r\.property\) === norm\(property\)/.test(block))
  chk('it requires the same email', /norm\(r\.email\) === email/.test(block))
  // 🔴 is_active must NOT be the key: 43 rows are status='active' with
  // is_active=false (the deactivation cascade), and a departed resident
  // must not be told their registration is waiting for approval.
  chk('🔴 it does NOT key on is_active', !/r\.is_active/.test(block),
    /r\.is_active/.test(block) ? 'a departed resident would be told they are pending' : '')

  console.log('\n── D. staff still wins; a read failure fails closed ──')
  chk('the pending path checks user_roles', /from\('user_roles'\)\.select\('role'\)/.test(block))
  chk('…with the ILIKE wildcards escaped', /escapeIlikeValue/.test(block))
  chk('a staff role returns the generic answer', /'staff_role'/.test(block))
  chk("🔴 a roles read error returns generic, not pending",
    block.indexOf('roles_read_failed') > 0 &&
    block.indexOf('roles_read_failed') < block.indexOf("'pending_approval'"),
    'don\'t-know must not be read as no')

  console.log('\n── E. exactly one non-identical body, owned by the server ──')
  chk('PENDING_ANSWER is defined in the route', /const PENDING_ANSWER = \{/.test(route))
  chk("…carrying status: 'pending_approval'", /status: 'pending_approval'/.test(route))
  chk('…and the ruling copy', routeSrc.includes("Your registration is waiting for your office's approval"))
  // done()'s body parameter must DEFAULT to SAME_ANSWER, so a branch
  // written later is identical unless it opts out by name.
  chk('🔴 done() defaults its body to SAME_ANSWER', /body: object = SAME_ANSWER/.test(route))
  chk('answer() defaults to SAME_ANSWER too', /answer = async \(startedAt: number, body: object = SAME_ANSWER\)/.test(route))
  const bodies = (route.match(/NextResponse\.json\(SAME_ANSWER\)|NextResponse\.json\(PENDING_ANSWER\)/g) ?? [])
  chk('no branch returns a hand-built 200 body',
    !/NextResponse\.json\(\{\s*ok: true/.test(route), bodies.join(' '))
  // The floor still applies to the new branch: it returns through
  // done() → answer(), never directly.
  chk('🔴 the pending branch still pays the response floor',
    !/return NextResponse\.json\(PENDING_ANSWER\)/.test(route) && /PENDING_ANSWER\)/.test(route),
    'it must return through done() → answer()')

  console.log('\n── F. the client renders it only on the discriminator ──')
  chk("the form checks status === 'pending_approval'", /j\?\.status === 'pending_approval'/.test(form))
  chk('…and renders the SERVER string, not its own copy',
    /\{pendingMsg\}/.test(form) && !formSrc.replace(/\/\/[^\n]*/g, '').includes("waiting for your office's approval"),
    'the ruling copy must live on the server only')
  chk('pendingMsg starts null on every submit', /setPendingMsg\(null\)/.test(form))
  chk('🔴 a parse failure falls back to the identical screen',
    /catch\(\(\) => \(\{\} as \{ status\?: string; message\?: string \}\)\)/.test(form))
  chk('the identical screen is still the default render',
    form.indexOf("if (state === 'sent' && pendingMsg)") < form.indexOf("if (state === 'sent') {"))
  chk('the client never reads residents itself', !/from\('residents'\)/.test(form))

  console.log('\n── G. every branch is still audited ──')
  const inPost = route.slice(route.indexOf('export async function POST'))
  const bareAnswer = (inPost.match(/return answer\(/g) ?? []).length
  chk('🔴 no branch returns without an audit row', bareAnswer === 0,
    bareAnswer ? `${bareAnswer} bare "return answer(" in POST` : '')
  chk("'pending_approval' is its own outcome", /\| 'pending_approval'/.test(route))

  console.log('\n── H. live data: how large the disclosed set is ──')
  const env = fs.readFileSync('.env.local', 'utf8')
  const g = (k: string) => (env.match(new RegExp('^' + k + '=(.*)$', 'm'))?.[1] || '').trim()
  const db = createClient(g('NEXT_PUBLIC_SUPABASE_URL'), g('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
  const pend = await db.from('residents')
    .select('email, property', { count: 'exact' })
    .eq('status', 'pending')
  if (pend.error) {
    chk('pending residents readable', false, pend.error.message)
  } else {
    const rows = pend.data as Array<{ email: string; property: string }>
    chk('🔴 the pending read is complete (PostgREST caps at 1,000)',
      pend.count !== null && rows.length === pend.count, `${rows.length} of ${pend.count}`)
    console.log(`   ${rows.length} addresses can now be told they are on file, across ` +
      `${new Set(rows.map(r => r.property)).size} properties`)
    // Any of them carrying a staff role takes the generic answer, so the
    // disclosed set is smaller than the pending set. Report the gap
    // rather than implying they are equal.
    const emails = rows.map(r => String(r.email).toLowerCase())
    let staffOverlap = 0
    for (let i = 0; i < emails.length; i += 50) {
      const q = await db.from('user_roles').select('email, role').in('email', emails.slice(i, i + 50))
      if (q.error) { chk('user_roles overlap readable', false, q.error.message); staffOverlap = -1; break }
      staffOverlap += (q.data as any[]).filter(r => String(r.role) !== 'resident').length
    }
    if (staffOverlap >= 0) console.log(`   of those, ${staffOverlap} carry a staff role and still get the generic answer`)
  }

  console.log(fails ? `\n❌ ${fails} FAILURE(S).` : '\n✅ all green — invariants hold. Behaviour is the phone check.')
  process.exit(fails ? 1 : 0)
}
main().catch(e => { console.error('❌ SETUP FAILED — NOTHING VERIFIED:', e.message); process.exit(2) })
