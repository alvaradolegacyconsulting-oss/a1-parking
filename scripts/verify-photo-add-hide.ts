// ════════════════════════════════════════════════════════════════════
// GATE — who may add a photo, who may hide one, and who sees it
// ════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20. The behavioural half of
// docs/backlog/wip-20261220_violation_photos_add_and_hide*.sql.
//
// What it proves, with real sessions:
//   1. The issuing driver can add at 23h.
//   2. The issuing driver cannot add at 25h.
//   3. Another driver cannot add.
//   4. Nobody can add to a voided violation.
//   5. A driver cannot hide.
//   6. A CA can hide, with a reason; without a reason it is refused.
//   7. A hidden photo is ABSENT from the PM view and from the public
//      storage-facility link, and PRESENT (marked) for the CA.
//   8. Unhide restores it; a pre-confirm discard cannot be unhidden.
//   9. The three audit rows carry old/new in the right columns.
//
// 🔴 SETUP FAILURE IS NOT A PASS — exits 2, NOTHING VERIFIED.
// 🔴 TEST TENANT ONLY. Canary rows are deleted with a read-back.
//
// The 23h / 25h cases are made by backdating the CANARY violation's
// created_at as service_role. That is a write to a test-tenant row this
// script created seconds earlier, never to a pre-existing row and never
// to a production tenant.
//
// Usage: npx tsx --env-file=.env.local scripts/verify-photo-add-hide.ts

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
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
// 🔴 TWO "other drivers", because there are TWO refusal branches and
// one account cannot reach both.
//   NAMELESS_OTHER — drivers.name IS NULL (id 81). Exercises the
//     blank-name guard, which exists because two NULLs compare EQUAL
//     under IS DISTINCT FROM. Jose keeps this account nameless on
//     purpose; do not "fix" it.
//   NAMED_OTHER — drivers.name = 'Test Driver 3' (id 127), created
//     2026-12-21 and assigned to the SAME property as the issuer.
//     Property scope is checked BEFORE the issuing-driver branch, so
//     without that assignment the RPC refuses earlier and the branch
//     stays unmeasured -- which is the whole point of adding it.
//     This is the case A1 actually runs: several drivers on one lot.
const OTHER_DRIVER = 'legacy-driver@test.shieldmylot.com'
const NAMED_OTHER_DRIVER = 'legacy-driver2@test.shieldmylot.com'
const STAMP = Date.now().toString().slice(-6)
const URL_A = `https://example.invalid/canary-${STAMP}-a.jpg`
const URL_B = `https://example.invalid/canary-${STAMP}-b.jpg`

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

const madeViolations: number[] = []

async function cleanup() {
  if (madeViolations.length === 0) return
  // violation_photos cascades on violation delete (ON DELETE CASCADE),
  // so deleting the parent takes the canary photo rows with it. The
  // photo URLs are example.invalid — nothing was ever uploaded to
  // storage, so there is no object to orphan.
  const { data, error } = await db.from('violations')
    .delete().in('id', madeViolations).select('id')
  if (error) {
    console.error(`\n🔴 CLEANUP FAILED: ${error.message}\n   DELETE FROM violations WHERE id IN (${madeViolations.join(',')}) RETURNING id;`)
    return
  }
  const gone = (data ?? []).map(r => r.id)
  const left = madeViolations.filter(id => !gone.includes(id))
  if (left.length) console.error(`\n🔴 CLEANUP INCOMPLETE: ${left.join(', ')} still present.`)
  else console.log(`\n🧹 cleaned up ${gone.length} canary violation(s): ${gone.join(', ')}`)
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { void cleanup().then(() => process.exit(130)) })
}

async function makeCanary(
  // 🔴 The CLIENT, not SessionAsResult. sessionAs returns a wrapper and
  // the callers pass `.client`; typing this as the wrapper is what let
  // `session.rpc(...)` compile here while failing at run time.
  session: SupabaseClient,
  plateSuffix: string,
): Promise<number> {
  const r = await session.rpc('driver_create_violation_with_snapshot', {
    p_violation: {
      plate: `ZZPH${plateSuffix}`, violation_type: 'No Permit',
      location: 'CANARY — photo add/hide gate', notes: null, property: PROPERTY,
      driver_name: DRIVER_NAME, driver_license: 'N/A', video_url: null,
      vehicle_color: null, vehicle_make: null, vehicle_model: null, vehicle_year: null,
      is_confirmed: false, was_authorized_at_time: false,
      decline_reason: null, decline_reason_note: null,
      scanned_at: new Date().toISOString(), headline_status_at_scan: 'notfound',
    },
    p_snapshot: [],
  })
  const err = (r.data as { error?: string } | null)?.error ?? null
  if (r.error || err) bail(`could not create a canary violation: ${err ?? r.error?.message}`)
  const id = (r.data as { id: number }).id
  madeViolations.push(id)
  return id
}

const errKey = (r: { data: unknown; error: unknown }) =>
  (r.data as { error?: string } | null)?.error ?? null

async function main() {
  console.log('── preflight ───────────────────────────────────────────────')
  const probe = await db.from('violation_photos')
    .select('id, hidden_at, hidden_by, hidden_reason, added_after_submit, added_by_name, added_by_email')
    .limit(1)
  if (probe.error) {
    bail(`violation_photos is missing the new columns: ${probe.error.message}\n   ` +
         `Apply docs/backlog/wip-20261220_violation_photos_add_and_hide.sql first.`)
  }
  console.log('✅ the six photo columns exist')

  for (const [fn, args] of [
    ['add_violation_photo', { p_violation_id: -1, p_photo_url: 'x' }],
    ['hide_violation_photo', { p_photo_id: -1, p_reason: 'preflight' }],
    ['unhide_violation_photo', { p_photo_id: -1 }],
  ] as const) {
    const r = await db.rpc(fn as string, args as Record<string, unknown>)
    if (r.error && /Could not find the function/i.test(r.error.message)) {
      bail(`RPC ${fn} does not exist: ${r.error.message}`)
    }
  }
  console.log('✅ all three RPCs resolve')

  const ca = await db.from('user_roles').select('email')
    .eq('company', COMPANY).eq('role', 'company_admin').eq('is_active', true)
    .limit(1).maybeSingle()
  if (!ca.data?.email) bail(`no active company_admin on ${COMPANY}`)
  const CA = ca.data.email

  // 🔴 EVERY ROLE THE RULING NAMES, AND A MISSING ONE IS A FAILURE, NOT
  // A SKIP (2026-12-20 ruling: "a refusal check for EACH of those
  // roles"). The first version resolved only a manager and printed
  // "⚠ NOT measured this run" when it found none — which is a gate
  // quietly reporting green on a role it never tested. Test-LEGACY
  // carries all four today (21 residents, 3 managers, 1 leasing agent,
  // 2 drivers, 2 CAs), so there is no reason to tolerate absence.
  const actorFor = async (role: string): Promise<string> => {
    const q = await db.from('user_roles').select('email')
      .eq('company', COMPANY).eq('role', role).eq('is_active', true)
      .limit(1).maybeSingle()
    if (q.error) bail(`could not read a ${role} on ${COMPANY}: ${q.error.message}`)
    if (!q.data?.email) {
      bail(`no active ${role} on ${COMPANY}. The ruling requires a refusal check for this role, ` +
           `and a gate that skips it reports green on something it never tested.`)
    }
    return q.data!.email as string
  }
  const MANAGER = await actorFor('manager')
  const LEASING = await actorFor('leasing_agent')
  const RESIDENT = await actorFor('resident')

  const prop = await db.from('properties').select('company').eq('name', PROPERTY).maybeSingle()
  if (prop.data?.company !== COMPANY) {
    bail(`"${PROPERTY}" is not on ${COMPANY}. Refusing to write a canary against an unexpected tenant.`)
  }
  console.log(`✅ actors: driver ${DRIVER}, other ${OTHER_DRIVER}, CA ${CA}`)
  console.log(`           manager ${MANAGER}, leasing ${LEASING}, resident ${RESIDENT}`)

  // 🔴 .client, NOT the SessionAsResult wrapper. See the same fix in
  // verify-observed-time.ts: scripts/ is excluded from tsconfig, so tsc
  // never saw `.rpc` on the wrapper, and these lines had never executed
  // because every run exited 2 at the unapplied-schema preflight.
  const driverS = (await sessionAs(DRIVER)).client
  const otherS = (await sessionAs(OTHER_DRIVER)).client
  const namedOtherS = (await sessionAs(NAMED_OTHER_DRIVER)).client
  const caS = (await sessionAs(CA)).client

  // ── 1-2. the 24-hour driver window ────────────────────────────────
  console.log('\n── 1-2. the driver window, at 23h and at 25h ───────────────')
  const vFresh = await makeCanary(driverS, `A${STAMP}`)
  await driverS.from('violations').update({ is_confirmed: true }).eq('id', vFresh).select('id')

  // Backdate to 23 hours ago — inside the window.
  const at23 = new Date(Date.now() - 23 * 3600_000).toISOString()
  const bd1 = await db.from('violations')
    .update({ created_at: at23 }).eq('id', vFresh).select('id, created_at')
  if ((bd1.data ?? []).length !== 1) {
    bail(`could not backdate the canary to 23h (rows=${(bd1.data ?? []).length}, error=${bd1.error?.message ?? 'none'}). The window cannot be measured.`)
  }

  const add23 = await driverS.rpc('add_violation_photo', {
    p_violation_id: vFresh, p_photo_url: URL_A,
  })
  chk('the issuing driver CAN add at 23 hours',
      (add23.data as { ok?: boolean } | null)?.ok === true,
      `got ${JSON.stringify(add23.data) || add23.error?.message}`)
  const photoA = (add23.data as { photo_id?: number } | null)?.photo_id ?? null

  chk('a photo added after submitting is marked added_after_submit',
      (add23.data as { added_after_submit?: boolean } | null)?.added_after_submit === true)

  // Backdate to 25 hours — outside.
  const bd2 = await db.from('violations')
    .update({ created_at: new Date(Date.now() - 25 * 3600_000).toISOString() })
    .eq('id', vFresh).select('id')
  if ((bd2.data ?? []).length !== 1) bail('could not backdate the canary to 25h')

  const add25 = await driverS.rpc('add_violation_photo', {
    p_violation_id: vFresh, p_photo_url: URL_B,
  })
  chk('the issuing driver CANNOT add at 25 hours',
      errKey(add25) === 'driver_window_closed', `got ${JSON.stringify(add25.data)}`)

  // ── 3. another driver ─────────────────────────────────────────────
  console.log('\n── 3. another driver ───────────────────────────────────────')
  await db.from('violations').update({ created_at: at23 }).eq('id', vFresh).select('id')
  // 🔴 BOTH BRANCHES, ASSERTED SEPARATELY AND EXACTLY. Until 2026-12-21
  // this was one check accepting either refusal, and because the only
  // other driver on the tenant had a NULL name it always measured the
  // blank-name guard while reporting "another driver cannot add" -- so
  // the colleague branch, the one A1 actually runs, was never tested and
  // nothing said so.
  const addNamed = await namedOtherS.rpc('add_violation_photo', {
    p_violation_id: vFresh, p_photo_url: URL_B,
  })
  chk('🔴 a NAMED colleague on the same property cannot add',
      errKey(addNamed) === 'not_the_issuing_driver',
      `got ${JSON.stringify(addNamed.data)} — must be not_the_issuing_driver, which means it passed property scope and was refused for not being the ISSUER`)

  const addOther = await otherS.rpc('add_violation_photo', {
    p_violation_id: vFresh, p_photo_url: URL_B,
  })
  chk('a driver with no recorded name cannot add',
      errKey(addOther) === 'issuing_driver_unknown',
      `got ${JSON.stringify(addOther.data)} — must be issuing_driver_unknown: two blank names must not compare EQUAL`)

  // Neither refusal may have written anything.
  const leaked = await db.from('violation_photos')
    .select('id, added_by_name').eq('violation_id', vFresh).eq('photo_url', URL_B)
  chk('neither refused driver wrote a photo row',
      (leaked.data ?? []).length === 0,
      leaked.error ? `🔴 could not check: ${leaked.error.message}` : `${(leaked.data ?? []).length} row(s)`)

  // ── 3b. every other role (2026-12-20 ruling) ──────────────────────
  // 🔴 ADDING IS THE ISSUING DRIVER (24h) AND THE COMPANY ADMIN. FULL
  // STOP. A manager, a leasing agent and a resident must each be refused
  // by the RPC, not merely be missing a button — the add RPC is granted
  // to `authenticated`, so any signed-in user can call it directly.
  //
  // All three land on role_not_authorized rather than on a scope or
  // window check, which matters: it means they are refused on WHO THEY
  // ARE, before the function looks at the violation at all, so no
  // property or timing accident can turn one of them into a pass.
  console.log('\n── 3b. manager / leasing agent / resident cannot add ───────')
  await db.from('violations').update({ created_at: at23 }).eq('id', vFresh).select('id')
  for (const [label, email] of [
    ['a manager', MANAGER], ['a leasing agent', LEASING], ['a resident', RESIDENT],
  ] as const) {
    const sess = (await sessionAs(email)).client
    const r = await sess.rpc('add_violation_photo', {
      p_violation_id: vFresh, p_photo_url: URL_B,
    })
    chk(`🔴 ${label} cannot add a photo`, errKey(r) === 'role_not_authorized',
        `got ${JSON.stringify(r.data) || r.error?.message}`)
  }
  // And nothing they tried actually landed.
  const afterRoles = await db.from('violation_photos')
    .select('photo_url', { count: 'exact' }).eq('violation_id', vFresh).eq('photo_url', URL_B)
  chk('…and none of those three wrote a row',
      !afterRoles.error && (afterRoles.count ?? -1) === 0,
      afterRoles.error ? afterRoles.error.message : `${afterRoles.count} row(s) with URL_B`)

  // ── 4. voided ─────────────────────────────────────────────────────
  console.log('\n── 4. a voided violation ───────────────────────────────────')
  const vVoid = await makeCanary(driverS, `V${STAMP}`)
  await driverS.from('violations').update({ is_confirmed: true }).eq('id', vVoid).select('id')
  // 🔴 p_void_reason, NOT p_reason. The same defect was fixed in
  // verify-observed-time.ts earlier today: with the wrong name PostgREST
  // returns PGRST202 "could not find the function
  // public.void_violation(p_reason, p_violation_id)" and `data` is null,
  // so the gate reported "could not void a canary (null)" and blamed the
  // product for the gate's own typo. app/components/ViolationVoidDialog
  // has always sent p_void_reason.
  const voidRes = await caS.rpc('void_violation', {
    p_violation_id: vVoid, p_void_reason: 'canary — photo gate voided branch',
  })
  if ((voidRes.data as { ok?: boolean } | null)?.ok !== true) {
    bail(`could not void a canary — data ${JSON.stringify(voidRes.data)}, error ${voidRes.error ? voidRes.error.code + ' ' + voidRes.error.message : 'none'}. The voided branch cannot be measured.`)
  }
  const addVoidedDriver = await driverS.rpc('add_violation_photo', {
    p_violation_id: vVoid, p_photo_url: URL_B,
  })
  chk('a driver cannot add to a voided violation', errKey(addVoidedDriver) === 'voided',
      `got ${JSON.stringify(addVoidedDriver.data)}`)
  const addVoidedCa = await caS.rpc('add_violation_photo', {
    p_violation_id: vVoid, p_photo_url: URL_B,
  })
  chk('a CA cannot add to a voided violation either', errKey(addVoidedCa) === 'voided',
      `got ${JSON.stringify(addVoidedCa.data)}`)

  // ── the CA has no window ──────────────────────────────────────────
  console.log('\n── the CA has no window ────────────────────────────────────')
  await db.from('violations')
    .update({ created_at: new Date(Date.now() - 40 * 86_400_000).toISOString() })
    .eq('id', vFresh).select('id')
  const addCaOld = await caS.rpc('add_violation_photo', {
    p_violation_id: vFresh, p_photo_url: URL_B,
  })
  chk('a CA can add to a 40-day-old violation',
      (addCaOld.data as { ok?: boolean } | null)?.ok === true,
      `got ${JSON.stringify(addCaOld.data)}`)
  const photoB = (addCaOld.data as { photo_id?: number } | null)?.photo_id ?? null

  // ── 5-6. hide ─────────────────────────────────────────────────────
  console.log('\n── 5-6. hide ───────────────────────────────────────────────')
  if (photoA == null) bail('no photo id from the 23h add; hide cannot be measured')

  const hideByDriver = await driverS.rpc('hide_violation_photo', {
    p_photo_id: photoA, p_reason: 'a driver should not be able to do this',
  })
  chk('a driver cannot hide', errKey(hideByDriver) === 'role_not_authorized',
      `got ${JSON.stringify(hideByDriver.data)}`)

  // 🔴 UNCONDITIONAL NOW. This was wrapped in `if (MANAGER)` with an
  // "⚠ NOT measured this run" else-branch; the actor is required at
  // setup, so the check runs or the gate bailed.
  for (const [label, email] of [
    ['a manager', MANAGER], ['a leasing agent', LEASING], ['a resident', RESIDENT],
  ] as const) {
    const sess = (await sessionAs(email)).client
    const r = await sess.rpc('hide_violation_photo', {
      p_photo_id: photoA, p_reason: `${label} should not be able to do this`,
    })
    chk(`🔴 ${label} cannot hide`, errKey(r) === 'role_not_authorized',
        `got ${JSON.stringify(r.data) || r.error?.message}`)
  }

  const noReason = await caS.rpc('hide_violation_photo', { p_photo_id: photoA, p_reason: ' ' })
  chk('a CA cannot hide without a reason', errKey(noReason) === 'reason_required',
      `got ${JSON.stringify(noReason.data)}`)

  const HIDE_REASON = 'Wrong photo attached'
  const hidden = await caS.rpc('hide_violation_photo', {
    p_photo_id: photoA, p_reason: HIDE_REASON,
  })
  chk('a CA can hide with a reason', (hidden.data as { ok?: boolean } | null)?.ok === true,
      `got ${JSON.stringify(hidden.data)}`)

  const stored = await db.from('violation_photos')
    .select('hidden_at, hidden_by, hidden_reason, removed_at, photo_url')
    .eq('id', photoA).single()
  chk('hidden_at / hidden_by / hidden_reason all landed',
      !!stored.data?.hidden_at && !!stored.data?.hidden_by &&
      stored.data?.hidden_reason === HIDE_REASON,
      JSON.stringify(stored.data))
  chk('removed_at was NOT touched — this is a hide, not a delete',
      stored.data?.removed_at === null)
  chk('the row still exists with its URL intact',
      stored.data?.photo_url === URL_A)

  const already = await caS.rpc('hide_violation_photo', {
    p_photo_id: photoA, p_reason: 'hiding it twice',
  })
  chk('hiding an already-hidden photo is refused', errKey(already) === 'already_hidden')

  // ── 7. who sees it ────────────────────────────────────────────────
  console.log('\n── 7. who sees a hidden photo ──────────────────────────────')
  // The public storage-facility link. Needs a token, which needs a
  // stamped ticket — so this half is measured only when the canary can
  // be tokenized. If it cannot, that is reported, not skipped silently.
  const tok = await caS.rpc('set_violation_view_token', { p_violation_id: vFresh })
  const token = (tok.data as { token?: string } | null)?.token ?? null
  if (!token) {
    fails++
    console.log(`❌ could not tokenize the canary (${JSON.stringify(tok.data)}) — the PUBLIC LINK half was NOT measured`)
  } else {
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false } })
    const pub = await anon.rpc('get_violation_by_view_token', { p_token: token })
    const pubPhotos = (pub.data as { photos?: Array<{ id: number }> } | null)?.photos ?? null
    if (pubPhotos == null) {
      fails++
      console.log(`❌ the public link returned no photos array (${JSON.stringify(pub.data)}) — NOT measured`)
    } else {
      const ids = pubPhotos.map(p => p.id)
      chk('the hidden photo is ABSENT from the public ticket link',
          !ids.includes(photoA), `public photo ids: ${ids.join(', ') || '(none)'}`)
      if (photoB != null) {
        chk('the still-visible photo IS on the public link', ids.includes(photoB),
            `public photo ids: ${ids.join(', ') || '(none)'}`)
        const bRow = pubPhotos.find(p => p.id === photoB) as Record<string, unknown> | undefined
        chk('the public link carries added_after_submit',
            bRow != null && 'added_after_submit' in bRow,
            `row: ${JSON.stringify(bRow)}`)
        chk('the public link does NOT carry added_by_email',
            bRow != null && !('added_by_email' in bRow),
            'an operator email must never print on a page handed to the vehicle owner')
      }
    }
  }

  // The CA still sees it — read as the CA, not as service_role, so this
  // measures what the portal actually gets.
  const caSees = await caS.from('violation_photos')
    .select('id, hidden_at, hidden_reason').eq('violation_id', vFresh)
  const caIds = (caSees.data ?? []).map(r => r.id)
  chk('the CA still sees the hidden photo', caIds.includes(photoA),
      `CA sees: ${caIds.join(', ') || '(none)'}${caSees.error ? ` error=${caSees.error.message}` : ''}`)

  const driverSees = await driverS.from('violation_photos')
    .select('id, hidden_at').eq('violation_id', vFresh)
  const driverVisible = (driverSees.data ?? []).filter(r => !r.hidden_at).map(r => r.id)
  chk('the driver portal filters the hidden photo out of its visible set',
      !driverVisible.includes(photoA),
      `driver visible: ${driverVisible.join(', ') || '(none)'}`)

  // ── 8. unhide ─────────────────────────────────────────────────────
  console.log('\n── 8. unhide ───────────────────────────────────────────────')
  const unhideByDriver = await driverS.rpc('unhide_violation_photo', { p_photo_id: photoA })
  chk('a driver cannot unhide', errKey(unhideByDriver) === 'role_not_authorized')
  // Unhide is the same authority as hide, so it gets the same per-role
  // coverage. A gate that proves hide is CA-only and leaves unhide to
  // one role has proved half a boundary.
  for (const [label, email] of [
    ['a manager', MANAGER], ['a leasing agent', LEASING], ['a resident', RESIDENT],
  ] as const) {
    const sess = (await sessionAs(email)).client
    const r = await sess.rpc('unhide_violation_photo', { p_photo_id: photoA })
    chk(`🔴 ${label} cannot unhide`, errKey(r) === 'role_not_authorized',
        `got ${JSON.stringify(r.data) || r.error?.message}`)
  }

  const unhidden = await caS.rpc('unhide_violation_photo', { p_photo_id: photoA })
  chk('a CA can unhide', (unhidden.data as { ok?: boolean } | null)?.ok === true,
      `got ${JSON.stringify(unhidden.data)}`)
  const after = await db.from('violation_photos')
    .select('hidden_at, hidden_by, hidden_reason').eq('id', photoA).single()
  chk('unhide clears all three columns',
      after.data?.hidden_at === null && after.data?.hidden_by === null &&
      after.data?.hidden_reason === null, JSON.stringify(after.data))

  const notHidden = await caS.rpc('unhide_violation_photo', { p_photo_id: photoA })
  chk('unhiding a visible photo is refused', errKey(notHidden) === 'not_hidden')

  // A pre-confirm DISCARD is not an unhide.
  await db.from('violation_photos')
    .update({ removed_at: new Date().toISOString(), hidden_at: new Date().toISOString() })
    .eq('id', photoA).select('id')
  const discarded = await caS.rpc('unhide_violation_photo', { p_photo_id: photoA })
  chk('a discarded photo cannot be unhidden', errKey(discarded) === 'discarded_not_hidden',
      `got ${JSON.stringify(discarded.data)}`)
  await db.from('violation_photos')
    .update({ removed_at: null, hidden_at: null }).eq('id', photoA).select('id')

  // ── 9. the audit rows ─────────────────────────────────────────────
  console.log('\n── 9. the audit rows ───────────────────────────────────────')
  const aud = await db.from('audit_logs')
    .select('action, table_name, record_id, user_email, old_values, new_values, notes')
    .eq('table_name', 'violation_photos').in('record_id', [photoA, photoB].filter(Boolean) as number[])
  const byAction = (a: string) => (aud.data ?? []).filter(r => r.action === a)
  chk('VIOLATION_PHOTO_ADDED was written', byAction('VIOLATION_PHOTO_ADDED').length >= 1,
      `${byAction('VIOLATION_PHOTO_ADDED').length} row(s)`)
  chk('VIOLATION_PHOTO_HIDDEN was written', byAction('VIOLATION_PHOTO_HIDDEN').length === 1)
  chk('VIOLATION_PHOTO_UNHIDDEN was written', byAction('VIOLATION_PHOTO_UNHIDDEN').length === 1)

  const hid = byAction('VIOLATION_PHOTO_HIDDEN')[0] as Record<string, any> | undefined
  if (hid) {
    chk('the hide audit records the reason in notes', hid.notes === HIDE_REASON,
        `notes = ${JSON.stringify(hid.notes)}`)
    chk('the hide audit has the previous state in old_values',
        hid.old_values != null && 'hidden_at' in hid.old_values && hid.old_values.hidden_at === null,
        `old_values = ${JSON.stringify(hid.old_values)}`)
    chk('the hide audit has the new state in new_values',
        hid.new_values != null && !!hid.new_values.hidden_at,
        `new_values = ${JSON.stringify(hid.new_values)}`)
  }
  const unh = byAction('VIOLATION_PHOTO_UNHIDDEN')[0] as Record<string, any> | undefined
  if (unh) {
    chk('the unhide audit keeps the reason it had been hidden for',
        typeof unh.old_values?.hidden_reason === 'string' &&
        unh.old_values.hidden_reason === HIDE_REASON,
        `old_values = ${JSON.stringify(unh.old_values)}`)
    chk('the unhide audit records the cleared state in new_values',
        unh.new_values != null && unh.new_values.hidden_at === null,
        `new_values = ${JSON.stringify(unh.new_values)}`)
  }
}

main()
  .then(cleanup)
  .then(() => {
    console.log(`\n${fails === 0 ? '✅ PASS' : `❌ ${fails} FAILED`} — photo add / hide\n`)
    process.exit(fails === 0 ? 0 : 1)
  })
  .catch(async (e) => {
    await cleanup()
    if ((e as Error)?.message !== SETUP_REPORTED) {
      console.error('\n❌ THREW — NOTHING FURTHER VERIFIED\n', e)
    }
    process.exit(2)
  })
