// ════════════════════════════════════════════════════════════════════
// GATE — the observed time holds its window, and only a CA can move it
// ════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20. The behavioural half of
// docs/backlog/wip-20261220_violations_observed_at*.sql and
// wip-20261220_violation_observed_at_correction*.sql — the half the SQL
// verification cannot run, because the SQL Editor has no user JWT and
// runs as the table owner, for whom every gate in this design is
// deliberately exempt.
//
// What it proves, with real sessions:
//   1. A driver cannot set an observed time more than 24h back.
//   2. A driver cannot set one in the future.
//   3. A driver CAN set one inside the window.
//   4. After submitting, a driver is refused (already_submitted).
//   5. A direct PostgREST UPDATE of observed_at does not land.
//   6. A non-CA cannot correct.
//   7. A CA correction outside the range is rejected, both ends.
//   8. A CA correction inside the range lands AND writes an audit row
//      with old in old_values and new in new_values, flat, reason in
//      notes.
//
// 🔴 SETUP FAILURE IS NOT A PASS. If the migration is not applied, or a
// test actor is missing, this exits 2 and prints NOTHING VERIFIED. A
// source-only green on an unapplied schema is the failure mode this
// project has been bitten by.
//
// 🔴 TEST TENANT ONLY. The canary violation is written to a Test-LEGACY
// property and deleted with a read-back. It never touches an A1 row, an
// A1 property or an A1 user.
//
// Usage: npx tsx --env-file=.env.local scripts/verify-observed-time.ts

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { sessionAs } from './lib/smoke-auth'

const db = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } },
)

const COMPANY = 'Test-LEGACY'
const PROPERTY = 'Test Legacy Property'
const DRIVER = 'alvaradolegacyconsulting+drivertest@gmail.com'
const DRIVER_NAME = 'Test DRiver 2'
// 🔴 TWO "other drivers", one per refusal branch — one account cannot
// reach both. OTHER_DRIVER has drivers.name IS NULL (id 81, kept
// nameless on purpose) and lands on the blank-name guard;
// NAMED_OTHER_DRIVER (id 127, 'Test Driver 3', created 2026-12-21) is
// assigned to the SAME property as the issuer, so it passes property
// scope and reaches the issuing-driver comparison itself. Without that
// assignment the RPC refuses earlier and the branch stays unmeasured.
const OTHER_DRIVER = 'legacy-driver@test.shieldmylot.com'
const NAMED_OTHER_DRIVER = 'legacy-driver2@test.shieldmylot.com'
const PLATE = `ZZOBS${Date.now().toString().slice(-6)}`

let fails = 0
const chk = (n: string, ok: boolean, d = '') => {
  if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${n}${d ? '\n       ' + d : ''}`)
}

// 🔴 THROWS, it does not process.exit(). exit() terminates the process
// immediately: the .catch(cleanup) at the bottom never runs, and every
// canary created before the bail is LEFT IN THE DATABASE. That happened
// on 2026-12-21 — the run that bailed on the void_violation argument
// name left violations 685 and 686 behind, and 686 was CONFIRMED WITH A
// LIVE VIEW TOKEN, i.e. a reachable public ticket. uat.ts already threw
// a sentinel for exactly this reason; these two gates did not.
//
// The message is printed here so the banner reads the same as before,
// and the sentinel tells the catch not to print it twice.
const SETUP_REPORTED = '__setup_failure_already_reported__'
function bail(why: string): never {
  console.error(`\n❌ SETUP FAILED — NOTHING VERIFIED\n   ${why}\n`)
  throw new Error(SETUP_REPORTED)
}

const made: number[] = []

async function cleanup() {
  if (made.length === 0) return

  // 🔴 AUDIT ROWS FIRST. This gate CORRECTS a canary, which writes a
  // VIOLATION_OBSERVED_AT_CORRECTED row, and audit_logs has no cascade —
  // so deleting the violation strands an audit row pointing at an id
  // that is gone. Correct for an audit log, poison for the step-3 C5
  // parity gate, which counts them. Three runs on 2026-12-21 left three
  // orphans after the runner's own ledger was already fixed; this is the
  // gate that actually performs the correction.
  const keys = made.map(String)
  const au = await db.from('audit_logs').delete()
    .eq('table_name', 'violations').in('record_id', keys).select('id, record_id')
  if (au.error) {
    console.error(`\n🔴 CLEANUP: could not remove audit rows: ${au.error.message}`)
    console.error(`   Delete by hand: DELETE FROM audit_logs WHERE table_name = 'violations' AND record_id IN (${keys.map(k => `'${k}'`).join(',')}) RETURNING id;`)
  } else {
    const back = await db.from('audit_logs').select('id')
      .eq('table_name', 'violations').in('record_id', keys)
    if (back.error) console.error(`\n🔴 CLEANUP: audit read-back failed: ${back.error.message}`)
    else if ((back.data ?? []).length) {
      console.error(`\n🔴 CLEANUP INCOMPLETE: ${(back.data ?? []).length} audit row(s) survived. Delete by hand.`)
    } else if ((au.data ?? []).length) {
      console.log(`🧹 cleaned up ${(au.data ?? []).length} canary audit row(s)`)
    }
  }

  // RETURNING, so a silent RLS/permission refusal cannot look like a
  // successful delete.
  const { data, error } = await db.from('violations').delete().in('id', made).select('id')
  if (error) {
    console.error(`\n🔴 CLEANUP FAILED: ${error.message}\n   Delete by hand: DELETE FROM violations WHERE id IN (${made.join(',')}) RETURNING id;`)
    return
  }
  const gone = (data ?? []).map(r => r.id)
  const left = made.filter(id => !gone.includes(id))
  if (left.length) {
    console.error(`\n🔴 CLEANUP INCOMPLETE: ${left.join(', ')} still present. Delete by hand.`)
  } else {
    console.log(`\n🧹 cleaned up ${gone.length} canary violation(s): ${gone.join(', ')}`)
  }
}

// Signals too: `finally` does not run on SIGINT, and a canary left in a
// shared database is the thing that outlives the run.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { void cleanup().then(() => process.exit(130)) })
}

async function main() {
  // ── SOURCE — every refusal the RPCs can return has user-facing copy ──
  // 🔴 Needs no database, so it runs before the preflight can exit. On
  // 2026-12-21 six reachable keys had no entry in OBSERVED_ERROR_COPY
  // (already_set, stamp_window_closed, driver_record_not_found,
  // issuing_driver_unknown, not_the_issuing_driver, no_change) and every
  // one of them printed the generic fallback. A driver hit
  // issuing_driver_unknown in production and was told only that the
  // observed time could not be saved -- true of all six, useful for
  // none. A key with no copy is a dead end, so the COUNT is asserted
  // rather than a sample: one unmapped key is one message nobody can act
  // on.
  console.log('── source: refusal copy coverage ───────────────────────────')
  {
    const sqlFiles = [
      'docs/backlog/wip-20261220_violations_observed_at.sql',
      'docs/backlog/wip-20261220_violation_observed_at_correction.sql',
    ]
    let sql = ''
    for (const f of sqlFiles) {
      try { sql += readFileSync(f, 'utf8') } catch {
        bail(`cannot read ${f}, so refusal-copy coverage is UNMEASURED — not clean`)
      }
    }
    const keys = new Set(
      [...sql.matchAll(/jsonb_build_object\(\s*'error'\s*,\s*'([a-z_]+)'/g)].map(m => m[1])
    )
    if (keys.size === 0) {
      bail('found ZERO error keys in the migration sources. The pattern no longer matches, so this gate measured nothing.')
    }
    let copySrc: string
    try { copySrc = readFileSync('app/lib/observed-time.ts', 'utf8') } catch {
      bail('cannot read app/lib/observed-time.ts — refusal-copy coverage is UNMEASURED')
    }
    const after = copySrc.split('OBSERVED_ERROR_COPY')[1] ?? ''
    if (!after) bail('OBSERVED_ERROR_COPY not found in app/lib/observed-time.ts')
    const mapped = new Set([...after.matchAll(/^ {2}([a-z_]+):/gm)].map(m => m[1]))
    const missing = [...keys].filter(k => !mapped.has(k)).sort()
    chk(`all ${keys.size} RPC refusal keys have user-facing copy`,
        missing.length === 0,
        missing.length ? `🔴 no copy for: ${missing.join(', ')} — each prints the generic fallback` : `${mapped.size} mapped`)
  }

  // ── SOURCE — the operator lists show observed time on EVERY card ──
  // 🔴 Jose 2026-12-21: the manager's Violations list showed the recorded
  // DATE alone, and the dashboard widget showed an observed line only
  // when the two timestamps differed by a minute or more. On the
  // ordinary same-breath violation that renders nothing, so a manager
  // cannot tell a captured stamp from one that silently failed -- which
  // is the exact state the issuing-driver bug produced that morning.
  //
  // Scoped to the three surfaces the rulings name. The driver's own list
  // was added 2026-12-21 on Jose's decision: it is the only place a
  // driver can check that their own stamp landed, and while the collapse
  // was in place a silent failure looked identical to a success.
  // resident / history still use the compact collapse deliberately;
  // widening this gate to them would assert a decision Jose has not made.
  console.log('── source: operator lists render observed unconditionally ───')
  for (const f of ['app/manager/page.tsx', 'app/company_admin/page.tsx', 'app/driver/page.tsx']) {
    let src: string
    try { src = readFileSync(f, 'utf8') } catch {
      bail(`cannot read ${f}, so the list-card rendering is UNMEASURED — not clean`)
      continue
    }
    // Strip // and /* */ comments, keeping newlines, so a comment that
    // names the helper cannot satisfy or break the assertion.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '')
    const gated = [...code.matchAll(/hasDistinctObservedTime/g)].length
    chk(`${f}: no card gates the observed line on the two times differing`,
        gated === 0,
        gated === 0 ? 'none' : `🔴 ${gated} call(s) left — those cards render nothing on a same-breath violation`)
    const renders = [...code.matchAll(/observedRecordedFull|Observed not captured/g)].length
    chk(`${f}: renders the observed/recorded line`,
        renders > 0,
        `${renders} render site(s)`)
  }

  // ── PREFLIGHT ─────────────────────────────────────────────────────
  console.log('── preflight ───────────────────────────────────────────────')

  const schemaProbe = await db.from('violations')
    .select('id, observed_at, observed_at_corrected_at').limit(1)
  if (schemaProbe.error) {
    bail(`violations.observed_at / observed_at_corrected_at not readable: ${schemaProbe.error.message}\n   ` +
         `Apply docs/backlog/wip-20261220_violations_observed_at.sql and ` +
         `wip-20261220_violation_observed_at_correction.sql first.`)
  }
  console.log('✅ observed_at + observed_at_corrected_at exist')

  // The RPCs must exist. A missing one returns PGRST202 from PostgREST.
  for (const [fn, args] of [
    ['set_violation_observed_at', { p_violation_id: -1, p_observed_at: new Date().toISOString() }],
    ['correct_violation_observed_at', { p_violation_id: -1, p_observed_at: new Date().toISOString(), p_reason: 'preflight' }],
    ['get_violation_observed_at_history', { p_violation_id: -1 }],
  ] as const) {
    const r = await db.rpc(fn as string, args as Record<string, unknown>)
    if (r.error && /Could not find the function/i.test(r.error.message)) {
      bail(`RPC ${fn} does not exist: ${r.error.message}`)
    }
  }
  console.log('✅ all three RPCs resolve')

  const ca = await db.from('user_roles')
    .select('email').eq('company', COMPANY).eq('role', 'company_admin')
    .eq('is_active', true).limit(1).maybeSingle()
  if (ca.error) bail(`could not read user_roles: ${ca.error.message}`)
  if (!ca.data?.email) bail(`no active company_admin on ${COMPANY}. The CA half cannot be measured.`)
  const CA = ca.data.email
  console.log(`✅ actors: driver ${DRIVER}, other driver ${OTHER_DRIVER}, CA ${CA}`)

  const prop = await db.from('properties')
    .select('name, company').eq('name', PROPERTY).maybeSingle()
  if (!prop.data) bail(`property "${PROPERTY}" not found`)
  if (prop.data.company !== COMPANY) {
    bail(`"${PROPERTY}" belongs to ${prop.data.company}, not ${COMPANY}. Refusing to write a canary against an unexpected tenant.`)
  }
  console.log(`✅ canary target: ${PROPERTY} @ ${COMPANY}, plate ${PLATE}`)

  // 🔴 .client, NOT the result object. sessionAs returns
  // SessionAsResult { client, ... }; calling .rpc on the wrapper threw
  // "driverSession.rpc is not a function" on the FIRST run that got
  // this far — every earlier run exited 2 at the unapplied-schema
  // preflight above, so 20 call sites below had never executed once.
  // scripts/ is outside the tsconfig include, so tsc did not see it.
  const driverSession = (await sessionAs(DRIVER)).client
  const caSession = (await sessionAs(CA)).client
  // Hoisted here from the correction section: the issuing-driver check
  // below needs it too, and a second sessionAs for the same address
  // would be a second login for no reason.
  const otherSession = (await sessionAs(OTHER_DRIVER)).client
  const namedOtherSession = (await sessionAs(NAMED_OTHER_DRIVER)).client

  // ── A DRAFT, WRITTEN AS THE DRIVER'S OWN ──────────────────────────
  console.log('\n── 1-3. the driver window ──────────────────────────────────')
  const create = await driverSession.rpc('driver_create_violation_with_snapshot', {
    p_violation: {
      plate: PLATE, violation_type: 'No Permit', location: 'CANARY — observed-time gate',
      notes: null, property: PROPERTY, driver_name: DRIVER_NAME, driver_license: 'N/A',
      video_url: null, vehicle_color: null, vehicle_make: null, vehicle_model: null,
      vehicle_year: null, is_confirmed: false, was_authorized_at_time: false,
      decline_reason: null, decline_reason_note: null,
      scanned_at: new Date().toISOString(), headline_status_at_scan: 'notfound',
    },
    p_snapshot: [],
  })
  const createErr = (create.data as { error?: string } | null)?.error ?? null
  if (create.error || createErr) {
    bail(`could not create the canary violation: ${createErr ?? create.error?.message}`)
  }
  const vid = (create.data as { id: number }).id
  made.push(vid)
  console.log(`   canary violation id ${vid}`)

  const row0 = await db.from('violations')
    .select('observed_at, created_at').eq('id', vid).single()
  // 🔴 INVERTED on the second pass. The column has NO default: a default
  // and a one-shot stamp that requires observed_at IS NULL cannot both
  // be true. A new row starts NULL and the stamp is what fills it, which
  // is also what makes "not captured" mean "nobody stated a time".
  chk('a new violation starts with observed_at NULL',
      row0.data?.observed_at === null,
      `observed_at=${JSON.stringify(row0.data?.observed_at)} created_at=${row0.data?.created_at}`)

  const setObs = async (iso: string) => {
    const r = await driverSession.rpc('set_violation_observed_at', {
      p_violation_id: vid, p_observed_at: iso,
    })
    return { key: (r.data as { error?: string } | null)?.error ?? null, raw: r }
  }

  const tooOld = await setObs(new Date(Date.now() - 25 * 3600_000).toISOString())
  chk('25 hours back is refused', tooOld.key === 'observed_at_too_old',
      `got ${tooOld.key ?? JSON.stringify(tooOld.raw.data)}`)

  const future = await setObs(new Date(Date.now() + 30 * 60_000).toISOString())
  chk('30 minutes into the future is refused', future.key === 'observed_at_in_future',
      `got ${future.key ?? JSON.stringify(future.raw.data)}`)

  const inWindowIso = new Date(Date.now() - 3 * 3600_000).toISOString()
  const ok = await setObs(inWindowIso)
  chk('3 hours back is accepted', ok.key === null && (ok.raw.data as { ok?: boolean })?.ok === true,
      `got ${ok.key ?? JSON.stringify(ok.raw.data)}`)

  const row1 = await db.from('violations').select('observed_at').eq('id', vid).single()
  chk('the accepted value actually landed',
      !!row1.data?.observed_at &&
      Math.abs(new Date(row1.data.observed_at).getTime() - new Date(inWindowIso).getTime()) < 2000,
      `stored ${row1.data?.observed_at}, sent ${inWindowIso}`)

  // ── 4b. ONE SHOT (2026-12-20 ruling) ──────────────────────────────
  // 🔴 ORDER MATTERS AND IS NOT INCIDENTAL. The three refusals above all
  // return BEFORE the UPDATE, so none of them consumes the shot — which
  // is why the accepted call could come last. This second accepted-shaped
  // call is the first one that should hit already_set.
  console.log('\n── 4b. the stamp is one-shot ───────────────────────────────')
  const second = await setObs(new Date(Date.now() - 2 * 3600_000).toISOString())
  chk('🔴 a second stamp by the same driver is refused', second.key === 'already_set',
      `got ${second.key ?? JSON.stringify(second.raw.data)}`)
  const row1b = await db.from('violations').select('observed_at').eq('id', vid).single()
  // Assert the VALUE did not move, not just that a token came back — a
  // refusal that still wrote would report the same token.
  chk('…and the stored value did not move',
      !!row1b.data?.observed_at &&
      Math.abs(new Date(row1b.data.observed_at).getTime() - new Date(inWindowIso).getTime()) < 2000,
      `stored ${row1b.data?.observed_at}, first value ${inWindowIso}`)

  // ── 4c. THE ISSUING DRIVER ONLY ───────────────────────────────────
  // Property scope alone let any driver assigned to the property stamp a
  // colleague's draft, and A1 runs several drivers per property.
  console.log('\n── 4c. another driver cannot stamp this draft ──────────────')
  const v2 = await db.from('violations').insert({
    // 🔴 NO `company` COLUMN on violations — it is scoped by `property`.
    plate: `ZZOT${Date.now().toString().slice(-6)}`, property: PROPERTY,
    violation_type: 'No permit', driver_name: DRIVER_NAME, is_confirmed: false,
  }).select('id').single()
  if (v2.error || !v2.data) {
    bail(`could not create the second canary (${v2.error?.message ?? 'no row'}). The issuing-driver half cannot be measured.`)
  }
  made.push(v2.data.id)
  // 🔴 BOTH BRANCHES, ASSERTED EXACTLY. This was one check accepting
  // either refusal, and since the only other driver on the tenant had a
  // NULL name it always measured the blank-name guard while reporting
  // "another driver cannot stamp" — so the colleague branch, the one A1
  // actually runs with several drivers on a lot, was never tested.
  const byNamedStamp = await namedOtherSession.rpc('set_violation_observed_at', {
    p_violation_id: v2.data.id, p_observed_at: new Date(Date.now() - 3600_000).toISOString(),
  })
  chk('🔴 a NAMED colleague on the same property cannot stamp this draft',
      (byNamedStamp.data as { error?: string } | null)?.error === 'not_the_issuing_driver',
      `got ${JSON.stringify(byNamedStamp.data)} — must be not_the_issuing_driver: property scope passed and the ISSUER check refused it`)

  const byOtherStamp = await otherSession.rpc('set_violation_observed_at', {
    p_violation_id: v2.data.id, p_observed_at: new Date(Date.now() - 3600_000).toISOString(),
  })
  chk('a driver with no recorded name cannot stamp it either',
      (byOtherStamp.data as { error?: string } | null)?.error === 'issuing_driver_unknown',
      `got ${JSON.stringify(byOtherStamp.data)} — must be issuing_driver_unknown: two blank names must not compare EQUAL`)

  const v2row = await db.from('violations').select('observed_at').eq('id', v2.data.id).single()
  chk('…and neither of them wrote anything', v2row.data?.observed_at === null,
      `stored ${JSON.stringify(v2row.data?.observed_at)}`)

  // ── 4d. THE STAMP WINDOW ──────────────────────────────────────────
  // A draft that sat for an hour and then got a stamp is not the
  // follow-up call to the create, whatever its range check says. Proved
  // by back-dating created_at as the service role, which is the only way
  // to age a row inside a gate run.
  console.log('\n── 4d. the stamp window closes ─────────────────────────────')
  const aged = await db.from('violations')
    .update({ created_at: new Date(Date.now() - 45 * 60_000).toISOString() })
    .eq('id', v2.data.id).select('id')
  if ((aged.data ?? []).length !== 1) {
    bail(`could not age the second canary (rows=${(aged.data ?? []).length}, error=${aged.error?.message ?? 'none'}). The stamp-window half cannot be measured.`)
  }
  const late = await driverSession.rpc('set_violation_observed_at', {
    p_violation_id: v2.data.id, p_observed_at: new Date(Date.now() - 1800_000).toISOString(),
  })
  chk('🔴 a stamp 45 minutes after creation is refused',
      (late.data as { error?: string } | null)?.error === 'stamp_window_closed',
      `got ${(late.data as { error?: string } | null)?.error ?? JSON.stringify(late.data)}`)

  // ── 5. DIRECT WRITE ───────────────────────────────────────────────
  console.log('\n── 5. a direct UPDATE does not land ────────────────────────')
  const sneakIso = new Date(Date.now() - 20 * 3600_000).toISOString()
  const direct = await driverSession.from('violations')
    .update({ observed_at: sneakIso }).eq('id', vid).select('id')
  const rowsTouched = (direct.data ?? []).length
  const row2 = await db.from('violations').select('observed_at').eq('id', vid).single()
  const unchanged = Math.abs(
    new Date(row2.data!.observed_at as string).getTime() - new Date(inWindowIso).getTime()) < 2000
  // 🔴 Assert the VALUE, not just the error. The column has no grant, so
  // this is expected to fail with 42501 — but an RLS refusal returns
  // {data: [], error: null}, which is not an error at all. The only
  // reliable question is whether the stored value moved.
  chk('observed_at is unchanged after a direct PostgREST UPDATE', unchanged,
      `stored ${row2.data?.observed_at}, attempted ${sneakIso}, rows returned ${rowsTouched}, error ${direct.error?.code ?? 'none'}`)
  chk('the direct UPDATE was refused rather than silently ignored',
      rowsTouched === 0,
      direct.error ? `refused with ${direct.error.code}: ${direct.error.message}` : 'no error AND no rows — an RLS filter, which still refuses the write')

  // ── 4. AFTER SUBMITTING ───────────────────────────────────────────
  console.log('\n── 4. locked for drivers after submitting ──────────────────')
  const confirm = await driverSession.from('violations')
    .update({ is_confirmed: true }).eq('id', vid).select('id')
  if ((confirm.data ?? []).length !== 1) {
    bail(`could not confirm the canary (rows=${(confirm.data ?? []).length}, error=${confirm.error?.message ?? 'none'}). The post-submit half cannot be measured.`)
  }
  const afterSubmit = await setObs(new Date(Date.now() - 2 * 3600_000).toISOString())
  chk('a driver is refused once the violation is submitted',
      afterSubmit.key === 'already_submitted',
      `got ${afterSubmit.key ?? JSON.stringify(afterSubmit.raw.data)}`)

  // ── 6. A NON-CA CANNOT CORRECT ────────────────────────────────────
  console.log('\n── 6-8. the CA correction ──────────────────────────────────')
  const byDriver = await driverSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid,
    p_observed_at: new Date(Date.now() - 4 * 3600_000).toISOString(),
    p_reason: 'driver should not be able to do this',
  })
  chk('a driver cannot correct',
      (byDriver.data as { error?: string } | null)?.error === 'role_not_authorized',
      `got ${JSON.stringify(byDriver.data) ?? byDriver.error?.message}`)

  const byOther = await otherSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid,
    p_observed_at: new Date(Date.now() - 4 * 3600_000).toISOString(),
    p_reason: 'another driver should not be able to do this either',
  })
  chk('another driver cannot correct',
      (byOther.data as { error?: string } | null)?.error === 'role_not_authorized')

  const recorded = new Date(row0.data!.created_at as string)

  const afterRec = await caSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid,
    p_observed_at: new Date(recorded.getTime() + 60 * 60_000).toISOString(),
    p_reason: 'an hour after the record was written',
  })
  chk('a CA cannot set it AFTER the recorded time',
      (afterRec.data as { error?: string } | null)?.error === 'observed_at_after_recorded',
      `got ${JSON.stringify(afterRec.data)}`)

  const tooFar = await caSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid,
    p_observed_at: new Date(recorded.getTime() - 8 * 86_400_000).toISOString(),
    p_reason: 'eight days before the record was written',
  })
  chk('a CA cannot reach back further than 7 days',
      (tooFar.data as { error?: string } | null)?.error === 'observed_at_before_window',
      `got ${JSON.stringify(tooFar.data)}`)

  const noReason = await caSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid,
    p_observed_at: new Date(recorded.getTime() - 2 * 86_400_000).toISOString(),
    p_reason: '  ',
  })
  chk('a correction without a reason is refused',
      (noReason.data as { error?: string } | null)?.error === 'reason_required',
      `got ${JSON.stringify(noReason.data)}`)

  const correctedIso = new Date(recorded.getTime() - 2 * 86_400_000).toISOString()
  const REASON = 'Lot camera shows the vehicle was there two days earlier.'
  const good = await caSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid, p_observed_at: correctedIso, p_reason: REASON,
  })
  chk('a CA correction inside the range is accepted',
      (good.data as { ok?: boolean } | null)?.ok === true,
      `got ${JSON.stringify(good.data)}`)

  const noChange = await caSession.rpc('correct_violation_observed_at', {
    p_violation_id: vid, p_observed_at: correctedIso, p_reason: 'same value again',
  })
  chk('a no-op correction is refused',
      (noChange.data as { error?: string } | null)?.error === 'no_change',
      `got ${JSON.stringify(noChange.data)}`)

  const row3 = await db.from('violations')
    .select('observed_at, observed_at_corrected_at').eq('id', vid).single()
  chk('the corrected value landed',
      Math.abs(new Date(row3.data!.observed_at as string).getTime() - new Date(correctedIso).getTime()) < 2000,
      `stored ${row3.data?.observed_at}`)
  chk('the Corrected marker is set', !!row3.data?.observed_at_corrected_at)

  // ── THE AUDIT ROW ─────────────────────────────────────────────────
  console.log('\n── the audit row ───────────────────────────────────────────')
  const audit = await db.from('audit_logs')
    .select('user_email, action, table_name, record_id, old_values, new_values, notes')
    .eq('table_name', 'violations').eq('record_id', vid)
    .eq('action', 'VIOLATION_OBSERVED_AT_CORRECTED')
  if (audit.error) bail(`could not read audit_logs: ${audit.error.message}`)
  const rows = audit.data ?? []
  chk('exactly one correction audit row', rows.length === 1, `found ${rows.length}`)
  if (rows.length === 1) {
    const a = rows[0] as Record<string, any>
    chk('who: user_email is the CA', (a.user_email ?? '').toLowerCase() === CA.toLowerCase(),
        `got ${a.user_email}`)
    chk('old_values carries observed_at FLAT (not nested)',
        a.old_values != null && 'observed_at' in a.old_values &&
        typeof a.old_values.observed_at !== 'object',
        `old_values = ${JSON.stringify(a.old_values)}`)
    chk('new_values carries observed_at FLAT (not nested)',
        a.new_values != null && 'observed_at' in a.new_values &&
        typeof a.new_values.observed_at !== 'object',
        `new_values = ${JSON.stringify(a.new_values)}`)
    chk('old_values.observed_at is the value BEFORE the correction',
        !!a.old_values?.observed_at &&
        Math.abs(new Date(a.old_values.observed_at).getTime() - new Date(inWindowIso).getTime()) < 2000,
        `old=${a.old_values?.observed_at} expected≈${inWindowIso}`)
    chk('new_values.observed_at is the value AFTER',
        !!a.new_values?.observed_at &&
        Math.abs(new Date(a.new_values.observed_at).getTime() - new Date(correctedIso).getTime()) < 2000,
        `new=${a.new_values?.observed_at} expected≈${correctedIso}`)
    chk('why: the reason is in notes, verbatim', a.notes === REASON, `notes = ${JSON.stringify(a.notes)}`)
  }

  // ── THE HISTORY READER ────────────────────────────────────────────
  console.log('\n── the history reader ──────────────────────────────────────')
  const hist = await caSession.rpc('get_violation_observed_at_history', { p_violation_id: vid })
  const histRows = (hist.data as { history?: unknown[] } | null)?.history ?? null
  // 🔴 PRINT THE ERROR, NOT JUST THE DATA. A RAISE inside the function
  // comes back as hist.error with hist.data null, so the first version
  // of this line reported the whole failure as the single word "null"
  // — true, useless, and it cost a round trip to find out that the real
  // answer was 42883 operator does not exist: text = bigint.
  const histErr = hist.error ? `${hist.error.code} ${hist.error.message}` : null
  chk('a CA can read the correction history',
      Array.isArray(histRows) && histRows.length === 1,
      histErr ? `RAISED ${histErr}` : `got ${JSON.stringify(hist.data)}`)
  if (hist.error?.code === '42883' && /text = bigint/.test(hist.error.message)) {
    console.log('   🔴 THIS IS THE KNOWN DEFECT: audit_logs.record_id is TEXT and the reader')
    console.log('      compares it to a BIGINT. Apply the hotfix and re-run:')
    console.log('      docs/backlog/wip-20261221_observed_at_history_record_id_cast.sql')
  }
  const histAsDriver = await driverSession.rpc('get_violation_observed_at_history', { p_violation_id: vid })
  chk('a driver cannot read the correction history',
      (histAsDriver.data as { error?: string } | null)?.error === 'role_not_authorized')

  // ── VOIDED ────────────────────────────────────────────────────────
  console.log('\n── a voided violation ──────────────────────────────────────')
  // 🔴 p_void_reason, NOT p_reason. The first version guessed p_reason by
  // analogy with correct_violation_observed_at and got PGRST202 "could
  // not find the function public.void_violation(p_reason,
  // p_violation_id)" — which arrives as voided.error with data null, so
  // the gate reported "could not void the canary (null)" and blamed the
  // product for a mistake in the gate's own argument list.
  const voided = await caSession.rpc('void_violation', {
    p_violation_id: vid, p_void_reason: 'canary cleanup — observed-time gate',
  })
  if ((voided.data as { ok?: boolean; error?: string } | null)?.ok !== true) {
    const vErr = voided.error ? `RAISED ${voided.error.code} ${voided.error.message}` : JSON.stringify(voided.data)
    console.log(`   ⚠ could not void the canary (${vErr}); the voided branch is NOT measured this run`)
    fails++
    console.log('❌ the voided branch could not be measured — treat this run as incomplete')
  } else {
    const onVoided = await caSession.rpc('correct_violation_observed_at', {
      p_violation_id: vid,
      p_observed_at: new Date(recorded.getTime() - 3 * 86_400_000).toISOString(),
      p_reason: 'should be refused on a voided violation',
    })
    chk('a voided violation cannot be corrected',
        (onVoided.data as { error?: string } | null)?.error === 'voided',
        `got ${JSON.stringify(onVoided.data)}`)
  }
}

main()
  .then(cleanup)
  .then(() => {
    console.log(`\n${fails === 0 ? '✅ PASS' : `❌ ${fails} FAILED`} — observed time\n`)
    process.exit(fails === 0 ? 0 : 1)
  })
  .catch(async (e) => {
    await cleanup()
    if ((e as Error)?.message !== SETUP_REPORTED) {
      console.error('\n❌ THREW — NOTHING FURTHER VERIFIED\n', e)
    }
    process.exit(2)
  })
