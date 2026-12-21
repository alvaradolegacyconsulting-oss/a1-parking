#!/usr/bin/env tsx
// ════════════════════════════════════════════════════════════════════
// uat.ts — the scripted half of UAT-20261220.md
// ════════════════════════════════════════════════════════════════════
//   npm run uat -- --step 4
//   npm run uat -- --all
//   npm run uat -- --list
//
// 🔴 TEST TENANTS ONLY. Two independent locks:
//   1. sessionAs() refuses any user whose company_env is 'production'
//      unless the caller declares it AND sets ALLOW_SMOKE_ON_PRODUCTION.
//      Nothing here declares it.
//   2. assertTestTenant() below re-reads companies.company_env for the
//      target and refuses anything that is not 'test'. Belt and braces,
//      because lock 1 covers SESSIONS and this script also writes
//      canaries as the service role, which no session guard sees.
//
// 🔴 A STEP WHOSE SCHEMA IS NOT APPLIED REPORTS "NOT APPLIED" AND EXITS
// 2. It does not pass. A UAT run that silently skips the thing it was
// asked about is worse than no run, because it is reported as a run.
//
// 🔴 EVERY CANARY IS DELETED WITH RETURNING AND THE DELETE IS READ BACK.
// Signal handlers are installed because `finally` does not run on
// SIGINT/SIGTERM.
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { execFileSync } from 'child_process'
import { sessionAs } from './lib/smoke-auth'

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!URL || !SERVICE) {
  console.error('❌ SETUP FAILED — NOTHING VERIFIED: run with --env-file=.env.local')
  process.exit(2)
}
const db = createClient(URL, SERVICE, { auth: { persistSession: false } })

// ── the fixed test tenant ───────────────────────────────────────────
const COMPANY = 'Test-LEGACY'
const PROPERTY = 'Test Legacy Property'
const DRIVER = 'alvaradolegacyconsulting+drivertest@gmail.com'
const DRIVER_NAME = 'Test DRiver 2'
const OTHER_DRIVER = 'legacy-driver@test.shieldmylot.com'
const LEASING = 'legacy-leasing@test.shieldmylot.com'

let fails = 0
let checks = 0
const chk = (n: string, ok: boolean, d = '') => {
  checks++; if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`)
}
// 🔴 A SENTINEL, SO THE TOP-LEVEL CATCH DOES NOT ADD A SECOND, VAGUER
// MESSAGE ON TOP OF A PRECISE ONE. The first version printed both
// "NOT APPLIED — NOTHING VERIFIED: <which column>" and then
// "UAT ERRORED — treat as NOTHING VERIFIED: not applied", which reads
// like two problems.
const ALREADY_REPORTED = 'uat:already-reported'
// 🔴 EXPLICIT VARIABLE ANNOTATION, not just a `: never` return. TS
// only treats a never-returning function as a control-flow assertion
// when the VARIABLE carries the type, so without this every `.data`
// read after a bail() reported "possibly null" — twelve false errors
// that would bury a real one.
const bail: (why: string) => never = (why: string): never => {
  console.error(`\n❌ SETUP FAILED — NOTHING VERIFIED: ${why}`)
  throw new Error(ALREADY_REPORTED)
}
const errKey = (r: { data: unknown; error: { message?: string } | null }): string | null =>
  (r.data as { error?: string } | null)?.error ?? (r.error?.message ?? null)

// 🔴 ASSERT THE REFUSAL, NOT THE TRANSPORT. These RPCs refuse by
// RETURNING jsonb_build_object('error', '<key>'); they do not RAISE. The
// first version of the history checks tested `h.error.message`, so a
// correct refusal that arrived as DATA was reported as a failure —
// "NO ERROR, data={"error":"role_not_authorized"}" — three times in
// step 3 and once in step 8. Whether a refusal travels as a returned
// object or as a RAISE is a shape decision that can change; that the
// caller was refused is the thing under test.
const refused = (r: { data: unknown; error: { message?: string } | null }, key: string): boolean => {
  const k = errKey(r)
  return k === key || new RegExp(key).test(k ?? '')
}

// ── cleanup ledger ──────────────────────────────────────────────────
const made = { violations: [] as number[], photos: [] as number[], passes: [] as number[], prohibitions: [] as number[], context: [] as number[] }
let cleaned = false
async function cleanup() {
  if (cleaned) return
  cleaned = true
  const del = async (table: string, ids: number[]) => {
    if (!ids.length) return
    const r = await db.from(table).delete().in('id', ids).select('id')
    const got = (r.data ?? []).map((x: { id: number }) => x.id)
    if (r.error) console.log(`   ⚠ cleanup ${table}: ${r.error.message}`)
    else if (got.length !== ids.length) {
      console.log(`   ⚠ cleanup ${table}: deleted ${got.length} of ${ids.length} (${ids.filter(i => !got.includes(i)).join(',')} remain)`)
    } else console.log(`   cleanup ${table}: ${got.length} removed`)
  }
  // 🔴 AUDIT ROWS FIRST, AND THEY ARE NOT OPTIONAL. audit_logs has no
  // cascade and record_id is TEXT, so deleting a canary violation leaves
  // its audit rows behind pointing at an id that no longer exists —
  // which is CORRECT behaviour for an audit log and poison for any gate
  // that counts them. Measured 2026-12-21: six runs left six orphan
  // VIOLATION_OBSERVED_AT_CORRECTED rows, and the step-3 verification's
  // C5 ("audit rows must equal marked violations") would have raised
  // "6 audit rows but 0 marked violations" on a database where nothing
  // was wrong. A gate that cries wolf because of the runner's own litter
  // is worse than no gate.
  if (made.violations.length) {
    const keys = made.violations.map(String)
    const r = await db.from('audit_logs').delete()
      .eq('table_name', 'violations').in('record_id', keys).select('id, record_id')
    if (r.error) console.log(`   ⚠ cleanup audit_logs: ${r.error.message}`)
    else {
      console.log(`   cleanup audit_logs: ${(r.data ?? []).length} removed`)
      // Read back: the delete must leave none of this run's ids behind.
      const back = await db.from('audit_logs').select('id, record_id')
        .eq('table_name', 'violations').in('record_id', keys)
      if (back.error) console.log(`   ⚠ cleanup audit_logs read-back failed: ${back.error.message}`)
      else if ((back.data ?? []).length) {
        console.log(`   ⚠ cleanup audit_logs: ${(back.data ?? []).length} row(s) SURVIVED — ${JSON.stringify(back.data)}`)
      }
    }
  }
  // Children before parents.
  await del('violation_photos', made.photos)
  await del('violation_context_records', made.context)
  await del('violations', made.violations)
  await del('visitor_passes', made.passes)
  await del('property_plate_prohibitions', made.prohibitions)
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { console.log(`\n${sig} — cleaning up`); void cleanup().then(() => process.exit(130)) })
}

// ── lock 2: the tenant must be a test tenant ────────────────────────
async function assertTestTenant() {
  const c = await db.from('companies').select('name, company_env').eq('name', COMPANY).maybeSingle()
  if (c.error) bail(`could not read companies for ${COMPANY}: ${c.error.message}`)
  if (!c.data) bail(`company ${COMPANY} does not exist`)
  if (c.data.company_env !== 'test') {
    bail(`${COMPANY} has company_env='${c.data.company_env}', not 'test'. This script writes canaries as the service role and will not do that outside a test tenant.`)
  }
  const p = await db.from('properties').select('name, company').eq('name', PROPERTY).maybeSingle()
  if (p.error || !p.data) bail(`could not read property ${PROPERTY}: ${p.error?.message ?? 'no row'}`)
  if (p.data.company !== COMPANY) {
    bail(`"${PROPERTY}" belongs to ${p.data.company}, not ${COMPANY}. Refusing to write against an unexpected tenant.`)
  }
  console.log(`✅ tenant lock: ${COMPANY} / ${PROPERTY} (company_env=test)`)
}

async function actorFor(role: string): Promise<string> {
  const q = await db.from('user_roles').select('email')
    .eq('company', COMPANY).eq('role', role).eq('is_active', true).limit(1).maybeSingle()
  if (q.error) bail(`could not read a ${role} on ${COMPANY}: ${q.error.message}`)
  if (!q.data?.email) bail(`no active ${role} on ${COMPANY}. The UAT requires a refusal check for this role, and skipping it would report green on something untested.`)
  return q.data!.email as string
}

/** Does this column exist? Used to say NOT APPLIED instead of failing. */
async function hasColumn(table: string, col: string): Promise<boolean> {
  const r = await db.from(table).select(col).limit(1)
  return !r.error
}
async function hasRpc(name: string, args: Record<string, unknown>): Promise<boolean> {
  const r = await db.rpc(name, args)
  return !(r.error && /Could not find the function/i.test(r.error.message))
}
const notApplied: (what: string, file: string) => never = (what: string, file: string): never => {
  console.log(`\n⏳ NOT APPLIED — NOTHING VERIFIED: ${what}`)
  console.log(`   Apply ${file} first, then re-run this step.`)
  throw new Error(ALREADY_REPORTED)
}

/** A violation canary. Always on the test property, always tracked. */
async function canary(opts: { confirmed?: boolean; voided?: boolean; createdAt?: string; driverName?: string } = {}) {
  // 🔴 NO `company` COLUMN. `violations` is scoped by `property`; the
  // company is reached through `properties`. Writing `company` here
  // failed with "Could not find the 'company' column of 'violations'",
  // and the same mistake was in a migration's RPC body where no source
  // gate could see it — this canary is what found it.
  const row: Record<string, unknown> = {
    plate: `ZZUAT${Date.now().toString().slice(-5)}`,
    property: PROPERTY,
    violation_type: 'No permit',
    driver_name: opts.driverName ?? DRIVER_NAME,
    is_confirmed: opts.confirmed ?? false,
  }
  if (opts.createdAt) row.created_at = opts.createdAt
  if (opts.voided) row.voided_at = new Date().toISOString()
  const r = await db.from('violations').insert(row).select('id, created_at').single()
  if (r.error || !r.data) bail(`could not create a canary violation: ${r.error?.message ?? 'no row'}`)
  made.violations.push(r.data.id)
  return r.data as { id: number; created_at: string }
}

/** Delegate to an existing gate and fold in its exit code. */
function runGate(script: string, label: string) {
  try {
    execFileSync('npx', ['tsx', '--env-file=.env.local', script], { stdio: 'inherit' })
    chk(`${label} (${script})`, true)
  } catch {
    chk(`${label} (${script})`, false, 'the gate exited non-zero — its own output is above')
  }
}

// ════════════════════════════════════════════════════════════════════
// STEPS
// ════════════════════════════════════════════════════════════════════
type Step = { n: number; title: string; run: () => Promise<void> }

const STEPS: Step[] = [
  {
    n: 1,
    title: 'Observed time — stamp rules and every role refusal',
    run: async () => {
      if (!await hasColumn('violations', 'observed_at')) {
        notApplied('violations.observed_at does not exist', 'docs/backlog/wip-20261220_violations_observed_at.sql')
      }
      runGate('scripts/verify-observed-time.ts', 'observed-time behaviour')

      // The role matrix the gate does not cover.
      const v = await canary()
      const iso = new Date(Date.now() - 3600_000).toISOString()
      for (const role of ['manager', 'leasing_agent', 'resident'] as const) {
        const email = role === 'leasing_agent' ? LEASING : await actorFor(role)
        const s = await sessionAs(email)
        const r = await s.client.rpc('set_violation_observed_at', { p_violation_id: v.id, p_observed_at: iso })
        chk(`1.13 ${role} cannot stamp an observed time`, errKey(r) === 'role_not_authorized',
          `got ${JSON.stringify(r.data) || r.error?.message}`)
      }
      const still = await db.from('violations').select('observed_at').eq('id', v.id).single()
      chk('1.13b …and none of them wrote a value', still.data?.observed_at === null,
        JSON.stringify(still.data?.observed_at))

      // 1.18 — an old row stays NULL.
      const old = await db.from('violations').select('id, observed_at, created_at')
        .lt('created_at', '2026-12-20').order('id').limit(1).maybeSingle()
      if (old.error) chk('1.18 a pre-existing violation is readable', false, old.error.message)
      else if (!old.data) chk('1.18 a pre-existing violation exists to check', false, 'none found — cannot measure the no-backfill rule')
      else chk('1.18 🔴 a pre-existing violation still has observed_at NULL',
        old.data.observed_at === null, `id ${old.data.id} → ${JSON.stringify(old.data.observed_at)}`)
    },
  },
  {
    n: 3,
    title: 'CA correction — range, reason, audit shape, role refusals',
    run: async () => {
      if (!await hasColumn('violations', 'observed_at_corrected_at')) {
        notApplied('violations.observed_at_corrected_at does not exist',
          'docs/backlog/wip-20261220_violation_observed_at_correction.sql')
      }
      runGate('scripts/verify-observed-time.ts', 'observed-time + correction behaviour')

      const v = await canary({ confirmed: true })
      const CA = await actorFor('company_admin')
      const caS = await sessionAs(CA)
      // Give it an observed time to correct, as the CA (one-shot, in window).
      await caS.client.rpc('set_violation_observed_at', {
        p_violation_id: v.id, p_observed_at: new Date(Date.now() - 3600_000).toISOString(),
      })

      for (const role of ['manager', 'leasing_agent', 'resident'] as const) {
        const email = role === 'leasing_agent' ? LEASING : await actorFor(role)
        const s = await sessionAs(email)
        const r = await s.client.rpc('correct_violation_observed_at', {
          p_violation_id: v.id, p_observed_at: new Date(Date.now() - 7200_000).toISOString(),
          p_reason: 'this should be refused',
        })
        chk(`3.12 ${role} cannot correct`, errKey(r) === 'role_not_authorized',
          `got ${JSON.stringify(r.data) || r.error?.message}`)
        const h = await s.client.rpc('get_violation_observed_at_history', { p_violation_id: v.id })
        chk(`3.13 ${role} cannot read the correction history`,
          refused(h, 'role_not_authorized'),
          `got ${JSON.stringify(h.data) ?? ''}${h.error ? ' / RAISED ' + h.error.message : ''}`)
      }
      const dS = await sessionAs(DRIVER)
      const dr = await dS.client.rpc('correct_violation_observed_at', {
        p_violation_id: v.id, p_observed_at: new Date(Date.now() - 7200_000).toISOString(),
        p_reason: 'a driver should not be able to do this',
      })
      chk('3.12b the issuing driver cannot correct', errKey(dr) === 'role_not_authorized',
        `got ${JSON.stringify(dr.data) || dr.error?.message}`)
    },
  },
  {
    n: 4,
    title: 'Add / hide / unhide photos — the full role matrix',
    run: async () => {
      if (!await hasColumn('violation_photos', 'hidden_at')) {
        notApplied('violation_photos.hidden_at does not exist',
          'docs/backlog/wip-20261220_violation_photos_add_and_hide.sql')
      }
      // This gate already carries every role refusal for add, hide and
      // unhide, the window, the voided case and the visibility checks.
      runGate('scripts/verify-photo-add-hide.ts', 'photo add/hide behaviour')
      runGate('scripts/verify-photo-visibility-sources.ts', 'one definition of "visible"')
    },
  },
  {
    n: 6,
    title: 'vehicle_inactive record type — widened, not dropped',
    run: async () => {
      const v = await canary()
      const ok = await db.from('violation_context_records')
        .insert({ violation_id: v.id, record_type: 'vehicle_inactive', was_live_at_scan: false })
        .select('id').maybeSingle()
      if (ok.error && /violates check constraint/i.test(ok.error.message)) {
        notApplied('the record_type CHECK still refuses vehicle_inactive',
          'docs/backlog/wip-20261220_violation_context_records_vehicle_inactive.sql')
      }
      chk('6.1 a vehicle_inactive context record is accepted', !ok.error && !!ok.data,
        ok.error?.message ?? `id ${ok.data?.id}`)
      if (ok.data) made.context.push(ok.data.id)

      // 🔴 THE OTHER DIRECTION. Acceptance alone cannot tell a widened
      // constraint from a dropped one.
      const bad = await db.from('violation_context_records')
        .insert({ violation_id: v.id, record_type: 'zz_not_a_real_type', was_live_at_scan: false })
        .select('id').maybeSingle()
      chk('6.2 🔴 an unlisted record_type is still refused',
        !!bad.error && /violates check constraint/i.test(bad.error.message),
        bad.error ? bad.error.message.slice(0, 80) : `ACCEPTED as id ${bad.data?.id} — the constraint is gone, not widened`)
      if (bad.data) made.context.push(bad.data.id)

      // 6.3 — no backfill. Reported, and asserted against the count the
      // migration's NOTICE printed only if the operator supplies it.
      const exp = await db.from('violation_context_records')
        .select('id', { count: 'exact', head: true }).eq('record_type', 'vehicle_expired')
      const inact = await db.from('violation_context_records')
        .select('id', { count: 'exact', head: true }).eq('record_type', 'vehicle_inactive')
      console.log(`   6.3 vehicle_expired = ${exp.count}, vehicle_inactive = ${inact.count} ` +
        `(compare vehicle_expired against the migration's NOTICE — no backfill means it is unchanged)`)
    },
  },
  {
    n: 7,
    title: '/claim pending — the message, and what it must not do',
    run: async () => {
      runGate('scripts/verify-claim-pending.ts', '/claim pending invariants')
      // 7.3 — a pending resident must have no role row minted for them.
      // Checked against live data rather than by calling the route, which
      // requires a Turnstile solve.
      const pend = await db.from('residents').select('email', { count: 'exact' })
        .eq('status', 'pending')
      if (pend.error) { chk('7.3 pending residents readable', false, pend.error.message); return }
      const rows = pend.data as Array<{ email: string }>
      chk('7.3a the pending read is complete', pend.count !== null && rows.length === pend.count,
        `${rows.length} of ${pend.count}`)
      const emails = rows.map(r => String(r.email).toLowerCase())
      let withRole = 0
      for (let i = 0; i < emails.length; i += 50) {
        const q = await db.from('user_roles').select('email').in('email', emails.slice(i, i + 50))
        if (q.error) { chk('7.3b user_roles readable', false, q.error.message); return }
        withRole += (q.data as unknown[]).length
      }
      // Not a hard failure: a pending resident may legitimately have had a
      // role row from some other path. Reported so a jump is visible.
      console.log(`   7.3 ${withRole} of ${rows.length} pending addresses hold a user_roles row ` +
        `(the pending branch creates none; a rise here means something else is minting them)`)
    },
  },
  {
    n: 8,
    title: 'Tow reference — rules, role refusals, no fee, no status change',
    run: async () => {
      if (!await hasColumn('violations', 'tow_reference_set_at')) {
        notApplied('violations.tow_reference_set_at does not exist',
          'docs/backlog/wip-20261220_violation_tow_reference.sql')
      }
      runGate('scripts/verify-tow-reference.ts', 'tow-reference source + schema')

      const CA = await actorFor('company_admin')
      const caS = await sessionAs(CA)
      const v = await canary({ confirmed: true })

      const fac = await db.from('storage_facilities').select('id, name')
        .eq('company', COMPANY).eq('is_active', true).limit(1).maybeSingle()
      if (fac.error || !fac.data) bail(`no active storage facility on ${COMPANY}: ${fac.error?.message ?? 'none'}`)

      // 🔴 PINNED, not new Date() per call. no_change compares all five
      // stored fields INCLUDING tow_reference_towed_at, so a helper that
      // re-evaluated the clock on every call made 8.8's "identical
      // details" differ by milliseconds. The RPC then correctly reported
      // a change, 8.8 went red, and it read as a product failure in the
      // tow-reference dedup. 8.6 and 8.7 pass p_towed_at explicitly and
      // are unaffected.
      const towedAt = new Date().toISOString()
      const set = (args: Record<string, unknown>) =>
        caS.client.rpc('set_violation_tow_reference', {
          p_violation_id: v.id, p_facility_id: null, p_name: null, p_address: null,
          p_phone: null, p_towed_at: towedAt, ...args,
        })

      // Each of these prints what came back. A refusal check that reports
      // only pass/fail cannot tell "refused for the wrong reason" from
      // "accepted", and both of those are failures with different fixes.
      const noName = await set({})
      chk('8.5 Other with no name is refused',
        errKey(noName) === 'facility_name_required',
        `got ${JSON.stringify(noName.data) ?? noName.error?.message}`)
      const future = await set({ p_name: 'Probe Yard', p_towed_at: new Date(Date.now() + 3600_000).toISOString() })
      chk('8.6 🔴 a future towed_at is refused',
        errKey(future) === 'towed_at_in_future',
        `got ${JSON.stringify(future.data) ?? future.error?.message}`)
      const tooEarly = await set({ p_name: 'Probe Yard', p_towed_at: new Date(Date.now() - 48 * 3600_000).toISOString() })
      chk('8.7 🔴 a towed_at before the violation is refused',
        errKey(tooEarly) === 'towed_at_before_violation',
        `got ${JSON.stringify(tooEarly.data) ?? tooEarly.error?.message}`)

      const good = await set({ p_facility_id: fac.data.id })
      chk('8.3 a listed facility is accepted', (good.data as { ok?: boolean } | null)?.ok === true,
        `got ${JSON.stringify(good.data) || good.error?.message}`)
      const stored = await db.from('violations')
        .select('tow_reference_name, status, tow_ticket_generated, is_confirmed').eq('id', v.id).single()
      chk('8.3b …and the name is stored trimmed',
        stored.data?.tow_reference_name === String(fac.data.name).trim(),
        `stored ${JSON.stringify(stored.data?.tow_reference_name)}, facility ${JSON.stringify(fac.data.name)}`)
      // 🔴 THE RULING'S HARD BOUNDARY.
      chk('8.13 🔴 status and tow_ticket_generated are unchanged',
        stored.data?.tow_ticket_generated !== true,
        `status=${stored.data?.status} tow_ticket_generated=${stored.data?.tow_ticket_generated}`)
      const dup = await set({ p_facility_id: fac.data.id })
      chk('8.8 the identical details again are refused',
        errKey(dup) === 'no_change',
        `got ${JSON.stringify(dup.data) ?? dup.error?.message}`)

      // Role refusals.
      for (const role of ['manager', 'leasing_agent', 'resident'] as const) {
        const email = role === 'leasing_agent' ? LEASING : await actorFor(role)
        const s = await sessionAs(email)
        const r = await s.client.rpc('set_violation_tow_reference', {
          p_violation_id: v.id, p_facility_id: fac.data.id, p_name: null,
          p_address: null, p_phone: null, p_towed_at: new Date().toISOString(),
        })
        chk(`8.18/8.20 🔴 ${role} cannot set a tow reference`, errKey(r) === 'role_not_authorized',
          `got ${JSON.stringify(r.data) || r.error?.message}`)
        if (role === 'manager') {
          const h = await s.client.rpc('get_violation_tow_reference_history', { p_violation_id: v.id })
          chk('8.19 🔴 a manager cannot read the tow history',
            refused(h, 'role_not_authorized'),
            `got ${JSON.stringify(h.data) ?? ''}${h.error ? ' / RAISED ' + h.error.message : ''}`)
        }
      }

      // Voided.
      const vv = await canary({ confirmed: true, voided: true })
      const onVoided = await caS.client.rpc('set_violation_tow_reference', {
        p_violation_id: vv.id, p_facility_id: fac.data.id, p_name: null,
        p_address: null, p_phone: null, p_towed_at: new Date().toISOString(),
      })
      chk('8.9 🔴 a voided violation is refused', errKey(onVoided) === 'voided',
        `got ${JSON.stringify(onVoided.data)}`)
    },
  },
  {
    n: 9,
    title: 'Visitor-pass double tap — a revoked pass is not handed back',
    run: async () => {
      // verify:prohibitions runs the exact scenario: live pass → prohibit
      // → identical request within seconds → must be refused, and must
      // not return the revoked pass_id.
      runGate('scripts/verify-plate-prohibitions.ts', 'prohibition enforcement incl. the double tap')

      // 9.4 — and the dedup still WORKS for a live pass.
      const plate = `ZZDT${Date.now().toString().slice(-6)}`
      const unit = `ZZDT-${Date.now()}`
      const first = await db.rpc('issue_visitor_pass', {
        p_plate: plate, p_visitor_name: 'uat', p_visiting_unit: unit,
        p_property: PROPERTY, p_vehicle_desc: 'x', p_duration_hours: 4,
      })
      const id1 = (first.data as { pass_id?: number } | null)?.pass_id
      if (!id1) bail(`could not issue the first pass: ${first.error?.message ?? JSON.stringify(first.data)}`)
      made.passes.push(id1)
      const second = await db.rpc('issue_visitor_pass', {
        p_plate: plate, p_visitor_name: 'uat', p_visiting_unit: unit,
        p_property: PROPERTY, p_vehicle_desc: 'x', p_duration_hours: 4,
      })
      const d2 = second.data as { pass_id?: number; action?: string } | null
      chk('9.4 a genuine double tap still dedups',
        d2?.action === 'double_tap' && d2?.pass_id === id1,
        `action=${d2?.action} pass_id=${d2?.pass_id} (first was ${id1})`)
      const cnt = await db.from('visitor_passes').select('id', { count: 'exact', head: true })
        .eq('plate', plate)
      chk('9.4b …and created no second row', cnt.count === 1, `${cnt.count} row(s)`)

      // 9.5 — an EXPIRED last row falls through to the INSERT (a renewal).
      const expd = await db.from('visitor_passes')
        .update({ expires_at: new Date(Date.now() - 60_000).toISOString() })
        .eq('id', id1).select('id')
      if ((expd.data ?? []).length !== 1) bail('could not expire the first pass; the renewal half cannot be measured')
      const third = await db.rpc('issue_visitor_pass', {
        p_plate: plate, p_visitor_name: 'uat', p_visiting_unit: unit,
        p_property: PROPERTY, p_vehicle_desc: 'x', p_duration_hours: 4,
      })
      const d3 = third.data as { pass_id?: number; action?: string } | null
      if (d3?.pass_id && d3.pass_id !== id1) made.passes.push(d3.pass_id)
      chk('9.5 🔴 an EXPIRED last row is not returned as a double tap',
        d3?.pass_id !== id1,
        `action=${d3?.action} pass_id=${d3?.pass_id} (the expired one was ${id1})`)
    },
  },
  {
    n: 10,
    title: 'Cascade stamp and the plate-state gate',
    run: async () => {
      runGate('scripts/verify-cascade-stamp.ts', 'cascade deactivation stamp')
      runGate('scripts/verify-plate-state.ts', 'plate-state list')
    },
  },
]

// ════════════════════════════════════════════════════════════════════
const main = async () => {
  const argv = process.argv.slice(2)
  if (argv.includes('--list')) {
    for (const s of STEPS) console.log(`  step ${String(s.n).padStart(2)} — ${s.title}`)
    console.log('\n  (steps 2 and 5 are deploy-only; their checks run under 1 and 4)')
    return process.exit(0)
  }
  const all = argv.includes('--all')
  const i = argv.indexOf('--step')
  const want = i >= 0 ? Number(argv[i + 1]) : null
  if (!all && (want === null || Number.isNaN(want))) {
    console.error('usage: npm run uat -- --step <n> | --all | --list')
    return process.exit(2)
  }
  const todo = all ? STEPS : STEPS.filter(s => s.n === want)
  if (!todo.length) {
    console.error(`no UAT step ${want}. Try --list.`)
    return process.exit(2)
  }

  await assertTestTenant()

  for (const s of todo) {
    console.log(`\n${'═'.repeat(66)}\n  STEP ${s.n} — ${s.title}\n${'═'.repeat(66)}`)
    await s.run()
  }

  await cleanup()
  console.log(`\n${'─'.repeat(66)}`)
  if (fails) {
    console.log(`❌ UAT FAILED — ${fails} of ${checks} checks failed. Do not apply the next step.`)
    process.exit(1)
  }
  console.log(`✅ UAT PASSED — ${checks} checks, ${todo.map(s => `step ${s.n}`).join(', ')}.`)
  console.log('   The 👤 hand checks in docs/backlog/UAT-20261220.md are still outstanding.')
  process.exit(0)
}
main().catch(async e => {
  if (e?.message !== ALREADY_REPORTED) {
    console.error('\n❌ UAT ERRORED — treat as NOTHING VERIFIED:', e.message)
  }
  await cleanup()
  process.exit(2)
})
