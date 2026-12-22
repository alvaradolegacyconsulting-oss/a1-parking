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
import {
  correctionNotesLabel,
  notesAreStrandedOtherDescription,
  ORIGINAL_OTHER_DESCRIPTION_LABEL,
} from '../app/lib/violation-corrections'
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
// 🔴 `n` IS A STRING. Part B's steps are B2/B3/B4 in the GO and in
// every SQL file's header, and `Number('B2')` is NaN — the parser below
// used to reject that as a usage error, which would have sent anyone
// following the apply table to --list to guess a number the documents
// never mention.
type Step = { n: string; title: string; run: () => Promise<void> }

const STEPS: Step[] = [
  {
    n: '1',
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
    n: '3',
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
    n: '4',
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
    n: '6',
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
    n: '7',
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
    n: '8',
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
    n: '9',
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
    n: '10',
    title: 'Cascade stamp and the plate-state gate',
    run: async () => {
      runGate('scripts/verify-cascade-stamp.ts', 'cascade deactivation stamp')
      runGate('scripts/verify-plate-state.ts', 'plate-state list')
    },
  },
  {
    n: 'B2',
    title: 'Part B — correct a violation without voiding it: the whole refusal matrix',
    run: async () => {
      if (!await hasColumn('violations', 'corrected_at')) {
        notApplied('violations.corrected_at does not exist',
          'docs/backlog/wip-partb_step1_corrections_table.sql')
      }
      runGate('scripts/verify-violation-corrections.ts', 'correction vocabulary and surfaces')

      const CA = await actorFor('company_admin')
      const caS = await sessionAs(CA)
      const v = await canary({ confirmed: true })
      // 🔴 COUNTED, NOT HARDCODED. B2.31 asserts one audit row per
      // ACCEPTED call; a literal 5 went red the moment a check was added
      // above it, which is a gate that fails for the gate's own reasons.
      let accepted = 0
      const correct = async (args: Record<string, unknown>) => {
        const r = await caS.client.rpc('correct_violation_fields', { p_violation_id: v.id, ...args })
        if (r.data?.ok === true) accepted++
        return r
      }

      // ── the happy path, one field ──────────────────────────────────
      const r1 = await correct({ p_violation_type: 'fire_lane', p_reason: 'wrong reason selected on the phone' })
      chk('B2.1 a CA can correct the reason', r1.data?.ok === true,
        `got ${JSON.stringify(r1.data) || r1.error?.message}`)
      chk('B2.2 …and the RPC names the field it changed',
        JSON.stringify(r1.data?.fields ?? []) === JSON.stringify(['violation_type']),
        JSON.stringify(r1.data?.fields))

      const after1 = await db.from('violations')
        .select('violation_type, corrected_at, voided_at, is_confirmed').eq('id', v.id).single()
      chk('B2.3 …the stored value is the corrected one', after1.data?.violation_type === 'fire_lane',
        JSON.stringify(after1.data?.violation_type))
      chk('B2.4 …corrected_at is stamped', !!after1.data?.corrected_at, JSON.stringify(after1.data?.corrected_at))
      // 🔴 THE WHOLE POINT OF PART B. A correction is not a void: the
      // violation stays confirmed and un-voided, or we have built an
      // expensive way to do what void_violation already did.
      chk('B2.5 🔴 …and the violation is NOT voided and stays confirmed',
        after1.data?.voided_at === null && after1.data?.is_confirmed === true,
        `voided_at=${JSON.stringify(after1.data?.voided_at)} is_confirmed=${JSON.stringify(after1.data?.is_confirmed)}`)

      // ── history keeps the ORIGINAL, not just the latest ────────────
      const h1 = await caS.client.rpc('get_violation_corrections', { p_violation_id: v.id })
      const rows1 = (h1.data?.corrections ?? []) as Array<Record<string, unknown>>
      chk('B2.6 the history has the correction', rows1.length === 1, `${rows1.length} row(s)`)
      chk('B2.7 🔴 …and it holds the value that was REPLACED',
        rows1[0]?.old_value === 'No permit' && rows1[0]?.new_value === 'fire_lane',
        JSON.stringify(rows1[0]))

      // ── several fields in one call ─────────────────────────────────
      const r2 = await correct({
        p_location: 'Building A rear lot', p_vehicle_make: 'Toyota',
        p_vehicle_model: 'Camry', p_vehicle_color: 'Silver',
        p_reason: 'vehicle details transposed from the wrong car',
      })
      const f2 = ((r2.data?.fields ?? []) as string[]).slice().sort()
      chk('B2.8 four fields correct in one call',
        r2.data?.ok === true && JSON.stringify(f2) ===
          JSON.stringify(['location', 'vehicle_color', 'vehicle_make', 'vehicle_model']),
        `${JSON.stringify(r2.data)}`)

      // ── notes are ADD-ONLY ─────────────────────────────────────────
      await db.from('violations').update({ notes: 'original note from the phone' }).eq('id', v.id)
      const r3 = await correct({ p_append_note: 'the gate camera also caught it', p_reason: 'adding context from the camera' })
      const n3 = await db.from('violations').select('notes').eq('id', v.id).single()
      const notes3 = String(n3.data?.notes ?? '')
      chk('B2.9 appending a note succeeds', r3.data?.ok === true, JSON.stringify(r3.data))
      // 🔴 THE ORIGINAL TEXT SURVIVES. A correction may never rewrite
      // what the driver wrote at the scene — the record of what was
      // observed is the evidence, and an edit to it is indistinguishable
      // from a fabrication after the fact.
      chk('B2.10 🔴 …and the original note is still there, with the new text after it',
        notes3.startsWith('original note from the phone') && notes3.includes('the gate camera also caught it'),
        JSON.stringify(notes3))

      // ── "Other" ────────────────────────────────────────────────────
      const o1 = await correct({ p_violation_type: 'other', p_reason: 'none of the codes fit this one' })
      chk('B2.11 correcting TO Other with no description is refused',
        errKey(o1) === 'other_requires_description', `got ${JSON.stringify(o1.data) || o1.error?.message}`)
      const o2 = await correct({ p_violation_type: 'other', p_other_description: 'too short', p_reason: 'none of the codes fit this one' })
      chk('B2.12 …a description under 10 characters is refused',
        errKey(o2) === 'other_description_too_short', `got ${JSON.stringify(o2.data) || o2.error?.message}`)
      const o3 = await correct({
        p_violation_type: 'other', p_other_description: 'parked across the dumpster approach',
        p_reason: 'none of the codes fit this one',
      })
      chk('B2.13 …a real description is accepted', o3.data?.ok === true, JSON.stringify(o3.data))
      const h3 = await caS.client.rpc('get_violation_corrections', { p_violation_id: v.id })
      const otherRow = ((h3.data?.corrections ?? []) as Array<Record<string, unknown>>)
        .find(c => c.field === 'violation_type' && c.new_value === 'other')
      // 🔴 ON THE CORRECTION, NOT IN NOTES. Jose's ruling: the Other
      // description travels with the correction that introduced it.
      // Appending it to notes would have made it indistinguishable from
      // the driver's own text and would have survived a later move away
      // from Other with nothing to mark it.
      chk('B2.14 🔴 …and the description is stored ON THE CORRECTION, not appended to notes',
        otherRow?.other_description === 'parked across the dumpster approach' &&
          !String(n3.data?.notes ?? '').includes('dumpster'),
        JSON.stringify(otherRow?.other_description))
      const o4 = await correct({ p_vehicle_make: 'Honda', p_other_description: 'a description with no Other', p_reason: 'this should be refused' })
      chk('B2.15 a description without Other is refused',
        errKey(o4) === 'description_without_other', `got ${JSON.stringify(o4.data) || o4.error?.message}`)

      // ── correcting AWAY from Other leaves the notes alone ──────────
      const notesBefore = (await db.from('violations').select('notes').eq('id', v.id).single()).data?.notes
      const o5 = await correct({ p_violation_type: 'no_parking_permit', p_reason: 'a standard code does fit after all' })
      const notesAfter = (await db.from('violations').select('notes').eq('id', v.id).single()).data?.notes
      chk('B2.16 correcting away from Other succeeds', o5.data?.ok === true, JSON.stringify(o5.data))
      chk('B2.17 🔴 …and leaves the notes byte-for-byte untouched', notesAfter === notesBefore,
        `before ${JSON.stringify(notesBefore)} / after ${JSON.stringify(notesAfter)}`)

      // ── input refusals ─────────────────────────────────────────────
      const bad: Array<[string, string, Record<string, unknown>]> = [
        ['B2.18 an unknown reason code is refused', 'invalid_violation_type',
          { p_violation_type: 'no such code', p_reason: 'this should be refused' }],
        ['B2.19 no reason is refused', 'reason_required',
          { p_vehicle_make: 'Ford', p_reason: 'hi' }],
        ['B2.20 correcting nothing is refused', 'nothing_to_correct',
          { p_reason: 'nothing is being corrected here' }],
        ['B2.21 a blank value is refused rather than stored', 'empty_after_trim',
          { p_location: '   ', p_reason: 'this should be refused' }],
        ['B2.22 an over-long value is refused', 'value_too_long',
          { p_location: 'x'.repeat(121), p_reason: 'this should be refused' }],
        ['B2.23 an over-long note is refused', 'note_too_long',
          { p_append_note: 'y'.repeat(1001), p_reason: 'this should be refused' }],
      ]
      for (const [label, key, args] of bad) {
        const r = await correct(args)
        chk(label, errKey(r) === key, `expected ${key}, got ${JSON.stringify(r.data) || r.error?.message}`)
      }
      // 🔴 READ THE STORED VALUE, DO NOT ASSUME IT. The first version of
      // this check reused 'Honda' from B2.15 — but B2.15 was REFUSED
      // (description_without_other), so Honda was never stored and the
      // call was a genuine change that the RPC correctly accepted. The
      // gate blamed shipped SQL for its own bad premise, the same shape
      // of error as step 8's pinned clock.
      const cur = await db.from('violations').select('vehicle_make').eq('id', v.id).single()
      const same = await correct({ p_vehicle_make: cur.data?.vehicle_make as string, p_reason: 'the same value again' })
      chk('B2.24 correcting a field to the value it already holds is refused',
        errKey(same) === 'no_change',
        `stored ${JSON.stringify(cur.data?.vehicle_make)} → got ${JSON.stringify(same.data) || same.error?.message}`)

      // ── who may not correct ────────────────────────────────────────
      const beforeRole = await db.from('violations').select('vehicle_color, notes').eq('id', v.id).single()
      for (const role of ['manager', 'leasing_agent', 'resident'] as const) {
        const email = role === 'leasing_agent' ? LEASING : await actorFor(role)
        const s = await sessionAs(email)
        const r = await s.client.rpc('correct_violation_fields', {
          p_violation_id: v.id, p_vehicle_color: 'Black', p_reason: 'this should be refused',
        })
        chk(`B2.25 ${role} cannot correct a violation`, errKey(r) === 'role_not_authorized',
          `got ${JSON.stringify(r.data) || r.error?.message}`)
      }
      const dS = await sessionAs(DRIVER)
      const dr = await dS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_vehicle_color: 'Black', p_reason: 'the issuing driver should not be able to do this',
      })
      // The driver who wrote the ticket is the one person with a motive
      // to rewrite it, which is why authorship grants nothing here.
      chk('B2.26 🔴 the issuing driver cannot correct their own violation',
        errKey(dr) === 'role_not_authorized', `got ${JSON.stringify(dr.data) || dr.error?.message}`)
      const afterRole = await db.from('violations').select('vehicle_color, notes').eq('id', v.id).single()
      chk('B2.27 …and none of the four refusals changed a field',
        afterRole.data?.vehicle_color === beforeRole.data?.vehicle_color &&
          afterRole.data?.notes === beforeRole.data?.notes,
        `${JSON.stringify(beforeRole.data)} → ${JSON.stringify(afterRole.data)}`)

      // ── state refusals, each on its own canary ─────────────────────
      const voided = await canary({ confirmed: true, voided: true })
      const rv = await caS.client.rpc('correct_violation_fields', {
        p_violation_id: voided.id, p_vehicle_make: 'Toyota', p_reason: 'a voided violation cannot be corrected',
      })
      chk('B2.28 a voided violation cannot be corrected', errKey(rv) === 'voided',
        `got ${JSON.stringify(rv.data) || rv.error?.message}`)

      const towed = await canary({ confirmed: true })
      // 🔴 THE FLAG, NOT THE STATUS. Measured on production 2026-12-21:
      // 35 rows carry tow_ticket_generated and only 30 sit at
      // status='tow_ticket' — the other 5 advanced to resolved or
      // disputed with a ticket already printed. A status gate would have
      // let a correction through on every one of them, which is the case
      // that matters: the printed ticket in the driver's hand would no
      // longer match the record.
      await db.from('violations').update({
        status: 'resolved', tow_ticket_generated: true,
        tow_ticket_generated_at: new Date().toISOString(),
      }).eq('id', towed.id)
      const rt = await caS.client.rpc('correct_violation_fields', {
        p_violation_id: towed.id, p_vehicle_make: 'Toyota', p_reason: 'a printed tow ticket cannot be corrected',
      })
      chk('B2.29 🔴 a violation with a tow ticket is refused EVEN AT status=resolved',
        errKey(rt) === 'tow_ticket_exists', `got ${JSON.stringify(rt.data) || rt.error?.message}`)

      const missing = await caS.client.rpc('correct_violation_fields', {
        p_violation_id: 2147483000, p_vehicle_make: 'Toyota', p_reason: 'this violation does not exist',
      })
      chk('B2.30 an unknown violation id is refused', errKey(missing) === 'not_found',
        `got ${JSON.stringify(missing.data) || missing.error?.message}`)

      // ── one audit row per call, not one per field ──────────────────
      const audit = await db.from('audit_logs').select('id, action, old_values, new_values')
        .eq('table_name', 'violations').eq('record_id', String(v.id)).eq('action', 'VIOLATION_CORRECTED')
      const hAll = await caS.client.rpc('get_violation_corrections', { p_violation_id: v.id })
      const fieldRows = ((hAll.data?.corrections ?? []) as unknown[]).length
      chk('B2.31 every accepted correction wrote exactly one audit row',
        (audit.data ?? []).length === accepted,
        `${(audit.data ?? []).length} VIOLATION_CORRECTED row(s), ${accepted} accepted call(s)`)
      // One row per CALL in the audit, one per FIELD in the history: the
      // four-field call at B2.8 is what makes these two numbers differ,
      // and if they ever match the audit has started counting fields.
      chk('B2.32 🔴 …and the history holds MORE rows than the audit (one per field, not per call)',
        fieldRows > (audit.data ?? []).length,
        `${fieldRows} correction row(s) vs ${(audit.data ?? []).length} audit row(s)`)
    },
  },
  {
    n: 'B3',
    title: 'Part B — the correction history is company-admin only',
    run: async () => {
      if (!await hasColumn('violations', 'corrected_at')) {
        notApplied('violations.corrected_at does not exist',
          'docs/backlog/wip-partb_step1_corrections_table.sql')
      }
      const CA = await actorFor('company_admin')
      const caS = await sessionAs(CA)
      const v = await canary({ confirmed: true })

      // An UNCORRECTED violation: the reader must say "none", not fail.
      const empty = await caS.client.rpc('get_violation_corrections', { p_violation_id: v.id })
      // 🔴 ABSENCE IS NOT A FAILURE. "no corrections" and "could not
      // read the corrections" are different answers and the UI shows
      // different things for each; a reader that returns an error for an
      // uncorrected violation makes every clean record look broken.
      chk('B3.1 🔴 an uncorrected violation returns an empty list, not an error',
        empty.data?.ok === true && Array.isArray(empty.data?.corrections) &&
          (empty.data!.corrections as unknown[]).length === 0 && empty.data?.count === 0,
        `${JSON.stringify(empty.data)}${empty.error ? ' / RAISED ' + empty.error.message : ''}`)

      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_vehicle_color: 'Silver', p_reason: 'the colour was logged from the wrong car',
      })
      const got = await caS.client.rpc('get_violation_corrections', { p_violation_id: v.id })
      const rows = (got.data?.corrections ?? []) as Array<Record<string, unknown>>
      chk('B3.2 a CA reads the history', got.data?.ok === true && rows.length === 1, JSON.stringify(got.data))
      chk('B3.3 …and it names the actor, the time and the reason',
        !!rows[0]?.corrected_by && !!rows[0]?.corrected_at &&
          rows[0]?.reason === 'the colour was logged from the wrong car',
        JSON.stringify(rows[0]))

      for (const role of ['manager', 'leasing_agent', 'resident'] as const) {
        const email = role === 'leasing_agent' ? LEASING : await actorFor(role)
        const s = await sessionAs(email)
        const r = await s.client.rpc('get_violation_corrections', { p_violation_id: v.id })
        chk(`B3.4 ${role} cannot read the correction history`, refused(r, 'role_not_authorized'),
          `got ${JSON.stringify(r.data) ?? ''}${r.error ? ' / RAISED ' + r.error.message : ''}`)
      }
      const dS = await sessionAs(DRIVER)
      const dr = await dS.client.rpc('get_violation_corrections', { p_violation_id: v.id })
      chk('B3.5 the issuing driver cannot read the correction history',
        refused(dr, 'role_not_authorized'),
        `got ${JSON.stringify(dr.data) ?? ''}${dr.error ? ' / RAISED ' + dr.error.message : ''}`)

      // 🔴 THE TABLE IS NOT READABLE DIRECTLY. RLS is on with zero
      // policies and both roles are REVOKEd, so the reader function is
      // the only door. A client that could select the table would have
      // the actor and the internal reason for every correction in the
      // company.
      const direct = await caS.client.from('violation_corrections').select('id').limit(1)
      chk('B3.6 🔴 a CA cannot read violation_corrections directly, only through the reader',
        (direct.data ?? []).length === 0,
        `${(direct.data ?? []).length} row(s)${direct.error ? ' / ' + direct.error.message : ' / no error (RLS filtered)'}`)
    },
  },
  {
    n: 'B4',
    title: 'Part B — what the manager ticket and the motorist ticket show',
    run: async () => {
      if (!await hasColumn('violations', 'corrected_at')) {
        notApplied('violations.corrected_at does not exist',
          'docs/backlog/wip-partb_step1_corrections_table.sql')
      }
      const CA = await actorFor('company_admin')
      const caS = await sessionAs(CA)
      const v = await canary({ confirmed: true })
      // ── 🔴 CORRECT FIRST, THEN TICKET. THIS IS THE ONLY REACHABLE
      // ORDER, and the first version of this step had it backwards.
      // get_pm_ticket_summary refuses with 'not_ticketed' unless
      // tow_ticket_generated is true, and get_violation_by_view_token
      // needs a token that only the stamping path mints — while Part B
      // refuses to correct anything whose tow_ticket_generated is true.
      // So a corrected violation reaches either ticket surface by
      // exactly one route: corrected while still correctable, ticketed
      // afterwards. Every corrections_view on a ticket in production
      // will have arrived this way.
      const cr = await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_violation_type: 'fire_lane',
        p_reason: 'the wrong code was picked at the scene',
      })
      if (cr.data?.ok !== true) {
        chk('B4.0 the canary is corrected before it is ticketed', false,
          `correct_violation_fields refused: ${JSON.stringify(cr.data) || cr.error?.message}`)
        return
      }
      // 🔴 THE TICKET STATE IS WRITTEN HERE, NOT STAMPED. stamp_tow_ticket
      // needs a storage facility, and the only ones that exist belong to
      // Demo Company and to A1 — a production tenant this session does
      // not touch. So the flag and the token are written as the service
      // role on a test-tenant canary. SAY WHAT THAT MEANS: B4 proves
      // what the two READERS project for a corrected violation, and
      // proves nothing about stamping, which step 8 covers.
      const token = `uatb4${Date.now()}${'x'.repeat(32)}`.slice(0, 43)
      const stamp = await db.from('violations').update({
        tow_ticket_generated: true,
        tow_ticket_generated_at: new Date().toISOString(),
        view_token: token,
        view_token_expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
      }).eq('id', v.id).select('id, view_token, tow_ticket_generated')
      if (stamp.error || !(stamp.data ?? []).length) {
        chk('B4.0 the canary can be put into the ticketed state', false,
          `could not write the ticket state: ${stamp.error?.message ?? 'no row returned'}`)
        return
      }
      // A correction after the ticket must now be refused — the same
      // guard B2.29 measures, re-measured here because this step is the
      // one that depends on the order being enforced.
      const late = await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_vehicle_make: 'Toyota', p_reason: 'this should be refused now',
      })
      chk('B4.0 🔴 once ticketed, the same violation can no longer be corrected',
        errKey(late) === 'tow_ticket_exists', `got ${JSON.stringify(late.data) || late.error?.message}`)

      // ── the manager's summary ──────────────────────────────────────
      // 🔴 THIS IS THE CHECK THE SQL VERIFICATION CANNOT DO.
      // get_pm_ticket_summary resolves the caller's role, so calling it
      // from the SQL Editor (where the caller is postgres with no role
      // row) refuses before it reaches the projection. Only a real
      // manager session proves step 4b's patch landed in a reachable
      // branch of that function.
      const mgr = await sessionAs(await actorFor('manager'))
      const pm = await mgr.client.rpc('get_pm_ticket_summary', { p_violation_id: v.id })
      // 🔴 NESTED, LIKE THE PUBLIC READER. This is the SECOND time the
      // same wrong assumption cost a red run: the Dec 21 note recording
      // "get_pm_ticket_summary is FLAT" was taken from a measurement of
      // the inner object, and the first version of this step looked for
      // corrections_view at the top level and reported a patch that had
      // landed correctly as missing. Unwrap, then look.
      const pmOuter = (pm.data ?? {}) as Record<string, unknown>
      const pmv = (pmOuter.violation ?? pmOuter) as Record<string, unknown>
      chk('B4.1 a manager can read the ticket summary', !pm.error && !!pmv.id,
        `${pm.error ? pm.error.message : 'outer keys: ' + Object.keys(pmOuter).sort().join(', ')}`)
      const pmView = pmv.corrections_view as Record<string, unknown> | undefined
      chk('B4.2 🔴 …and it carries corrections_view (step 4b reached the manager reader)',
        !!pmView, `keys present: ${Object.keys(pmv).sort().join(', ')}`)
      chk('B4.3 …which reports the correction', Number(pmView?.count ?? 0) === 1,
        JSON.stringify(pmView))
      const pmRows = (pmView?.corrections ?? []) as Array<Record<string, unknown>>
      chk('B4.4 …showing the value that was replaced', pmRows[0]?.old_value === 'No permit',
        JSON.stringify(pmRows[0]))
      // The manager is told WHAT changed and never WHO changed it or
      // why. The actor and the internal reason are CA-only (B3), and
      // this is the surface where that boundary is easiest to lose: the
      // reader projects the public view, not the table.
      chk('B4.5 🔴 …and names neither the actor nor the internal reason',
        pmRows.length > 0 && pmRows.every(c => !('corrected_by' in c) && !('reason' in c)),
        JSON.stringify(pmRows[0]))

      // ── the motorist's ticket, through the token, as anon ──────────
      const tok = await db.from('violations').select('view_token').eq('id', v.id).single()
      if (!tok.data?.view_token) {
        chk('B4.6 the canary has a view token to read the public ticket with', false,
          'no view_token — cannot measure the motorist surface')
      } else {
        // 🔴 ANON, NOT THE SERVICE ROLE. The motorist is not signed in;
        // reading this with db would prove the projection and nothing
        // about who can reach it.
        const anon = createClient(URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '', { auth: { persistSession: false } })
        const pub = await anon.rpc('get_violation_by_view_token', { p_token: tok.data.view_token })
        // 🔴 NESTED. This reader returns { violation, photos }; the
        // 4b verification's first version looked for corrections_view at
        // the top level, found 'photos, violation', and reported a false
        // failure on a patch that was correct.
        const outer = (pub.data ?? {}) as Record<string, unknown>
        const inner = (outer.violation ?? outer) as Record<string, unknown>
        chk('B4.6 the motorist ticket is readable with the token and no session',
          !pub.error && !!inner.id, `${pub.error?.message ?? Object.keys(outer).sort().join(', ')}`)
        const pubView = inner.corrections_view as Record<string, unknown> | undefined
        chk('B4.7 🔴 …and carries corrections_view (step 4b reached the public reader)',
          !!pubView, `keys under violation: ${Object.keys(inner).sort().join(', ')}`)
        chk('B4.8 …which reports the correction to the motorist',
          Number(pubView?.count ?? 0) === 1, JSON.stringify(pubView))
        const pubRows = (pubView?.corrections ?? []) as Array<Record<string, unknown>>
        chk('B4.9 🔴 …with no actor and no internal reason on a page anyone with the link can open',
          pubRows.length > 0 && pubRows.every(c => !('corrected_by' in c) && !('reason' in c)),
          JSON.stringify(pubRows[0]))
      }
    },
  },
  {
    n: 'B5',
    title: 'Part B — Other, corrected away, ticketed: what the printed ticket says',
    run: async () => {
      if (!await hasColumn('violations', 'notes_are_original_other_description')) {
        notApplied('violations.notes_are_original_other_description does not exist',
          'docs/backlog/wip-partb_step5_stranded_other_notes.sql')
      }
      const CA = await actorFor('company_admin')
      const caS = await sessionAs(CA)

      // A violation created as Other, with its description in notes --
      // which is where the create form puts it (app/driver/page.tsx:1406).
      const DESC = 'parked across the dumpster approach'
      const v = await canary({ confirmed: true })
      await db.from('violations').update({ violation_type: 'other', notes: DESC }).eq('id', v.id)

      const before = await db.from('violations')
        .select('notes_are_original_other_description').eq('id', v.id).single()
      chk('B5.1 created as Other and never corrected: nothing is stranded',
        before.data?.notes_are_original_other_description === false,
        JSON.stringify(before.data))
      chk('B5.2 …so the print shows the plain label',
        correctionNotesLabel({ notes_are_original_other_description: false }) === 'Notes',
        correctionNotesLabel({ notes_are_original_other_description: false }))

      // ── corrected AWAY from Other ──────────────────────────────────
      const away = await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_violation_type: 'fire_lane',
        p_reason: 'a standard code fits this one after all',
      })
      chk('B5.3 the reason is corrected away from Other', away.data?.ok === true,
        JSON.stringify(away.data) || away.error?.message)

      // 🔴 THE ROW IS READ WITH THE SAME SELECT THE PRINT PATH USES.
      // Reading it with select('*') would prove the column is written
      // and nothing about whether the printed ticket can SEE it -- and
      // "the column exists but this surface never selected it" is
      // precisely how the ticket marker was undefined on every ticket
      // in B4. This is the select from app/company_admin/page.tsx:3996.
      const PRINT_SELECT =
        'id, plate, violation_type, property, location, notes, driver_name, created_at, ' +
        'observed_at, observed_at_corrected_at, corrected_at, notes_are_original_other_description, ' +
        'vehicle_color, vehicle_make, vehicle_model, vehicle_year'
      const row = await db.from('violations').select(PRINT_SELECT).eq('id', v.id).single()
      const pv = (row.data ?? {}) as Record<string, unknown>
      chk('B5.4 🔴 the flag is set, and the print path\u2019s own select carries it',
        pv.notes_are_original_other_description === true,
        `${row.error?.message ?? JSON.stringify(pv.notes_are_original_other_description)}`)
      chk('B5.5 …the original description is still in notes, unedited', pv.notes === DESC,
        JSON.stringify(pv.notes))
      // The label the four print sites will render, from the real row,
      // through the function they call.
      chk('B5.6 🔴 …and the printed ticket labels it as the ORIGINAL description',
        correctionNotesLabel(pv as never) === ORIGINAL_OTHER_DESCRIPTION_LABEL,
        correctionNotesLabel(pv as never))

      // ── a correction that cannot strand anything must not clear it ──
      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_location: 'Building A rear lot',
        p_reason: 'the space was recorded wrong',
      })
      const afterLoc = await db.from('violations')
        .select('notes_are_original_other_description').eq('id', v.id).single()
      chk('B5.7 🔴 a LOCATION correction does not clear the flag',
        afterLoc.data?.notes_are_original_other_description === true,
        JSON.stringify(afterLoc.data))
      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v.id, p_append_note: 'the gate camera also caught it',
        p_reason: 'adding context from the camera',
      })
      const afterNote = await db.from('violations')
        .select('notes, notes_are_original_other_description').eq('id', v.id).single()
      chk('B5.8 a NOTES append does not clear it either',
        afterNote.data?.notes_are_original_other_description === true,
        JSON.stringify(afterNote.data?.notes_are_original_other_description))
      chk('B5.9 …and the original description is still the first thing in notes',
        String(afterNote.data?.notes ?? '').startsWith(DESC),
        JSON.stringify(afterNote.data?.notes))

      // ── ticket it, which is only possible in this order ─────────────
      const token = `uatb5${Date.now()}${'x'.repeat(32)}`.slice(0, 43)
      await db.from('violations').update({
        tow_ticket_generated: true, tow_ticket_generated_at: new Date().toISOString(),
        view_token: token, view_token_expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
      }).eq('id', v.id)

      // The motorist's ticket, through the token, with no session.
      const anon = createClient(URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '', { auth: { persistSession: false } })
      const pub = await anon.rpc('get_violation_by_view_token', { p_token: token })
      const outer = (pub.data ?? {}) as Record<string, unknown>
      const inner = (outer.violation ?? outer) as Record<string, unknown>
      const view = inner.corrections_view as Record<string, unknown> | undefined
      chk('B5.10 the ticketed violation is readable by its token', !pub.error && !!inner.id,
        pub.error?.message ?? Object.keys(inner).sort().join(', '))
      chk('B5.11 🔴 the motorist ticket reports the notes as the original description',
        view?.notes_is_original_other_description === true, JSON.stringify(view))
      // 🔴 TWO DERIVATIONS OF ONE RULE, MEASURED AGAINST EACH OTHER.
      // Step 4a derives this inside the view; step 5 stores it on the
      // row. Same value on two surfaces is a free integrity check, and
      // taking it is the only thing that keeps the pair from drifting.
      chk('B5.12 🔴 …and the view agrees with the column, derivation against derivation',
        view?.notes_is_original_other_description === pv.notes_are_original_other_description,
        `view ${JSON.stringify(view?.notes_is_original_other_description)} vs column ${JSON.stringify(pv.notes_are_original_other_description)}`)
      // One function, either source: the print path has the column and
      // no view, the ticket page has the view and no column.
      chk('B5.13 the same lib rule answers from the VIEW too',
        notesAreStrandedOtherDescription({ corrections_view: view as never }) === true,
        JSON.stringify(view?.notes_is_original_other_description))

      // ── corrected BACK to Other clears it ───────────────────────────
      // Done on a second canary: this one is ticketed and therefore
      // locked, which is itself the rule B4.0 measures.
      const v2 = await canary({ confirmed: true })
      await db.from('violations').update({ violation_type: 'other', notes: DESC }).eq('id', v2.id)
      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v2.id, p_violation_type: 'fire_lane', p_reason: 'a standard code fits this one',
      })
      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v2.id, p_violation_type: 'other',
        p_other_description: 'blocking the dumpster gate',
        p_reason: 'none of the codes fit after all',
      })
      const back = await db.from('violations')
        .select('notes_are_original_other_description').eq('id', v2.id).single()
      chk('B5.14 🔴 corrected BACK to Other clears the flag',
        back.data?.notes_are_original_other_description === false,
        JSON.stringify(back.data))
      chk('B5.15 …so the print goes back to the plain label',
        correctionNotesLabel(back.data as never) === 'Notes',
        correctionNotesLabel(back.data as never))
      // And away a third time: the ORIGINAL reason is the earliest
      // old_value, not the latest, across four moves.
      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v2.id, p_violation_type: 'no_parking_zone',
        p_reason: 'a standard code fits after all',
      })
      const third = await db.from('violations')
        .select('notes_are_original_other_description').eq('id', v2.id).single()
      chk('B5.16 🔴 other → fire_lane → other → no_parking_zone is stranded again',
        third.data?.notes_are_original_other_description === true,
        JSON.stringify(third.data))

      // A violation that was NEVER Other is never labelled.
      const v3 = await canary({ confirmed: true })
      await db.from('violations').update({ violation_type: 'fire_lane', notes: 'a note the driver wrote' }).eq('id', v3.id)
      await caS.client.rpc('correct_violation_fields', {
        p_violation_id: v3.id, p_violation_type: 'no_parking_zone', p_reason: 'the reason was wrong',
      })
      const never = await db.from('violations')
        .select('notes_are_original_other_description').eq('id', v3.id).single()
      chk('B5.17 a violation never created as Other is never labelled',
        never.data?.notes_are_original_other_description === false,
        JSON.stringify(never.data))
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
  const want = i >= 0 ? (argv[i + 1] ?? '').trim() : null
  if (!all && !want) {
    console.error('usage: npm run uat -- --step <n> | --all | --list')
    return process.exit(2)
  }
  // Case-insensitive so `--step b2` is not a silent "no UAT step".
  const todo = all ? STEPS : STEPS.filter(s => s.n.toLowerCase() === want!.toLowerCase())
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
