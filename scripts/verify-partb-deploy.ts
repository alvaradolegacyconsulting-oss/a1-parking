/**
 * Part B deploy proof — does the DEPLOYED site render a correction?
 *
 * 🔴 WHY THIS EXISTS AT ALL. Three source-text gates and a green build
 * say what the repo contains, not what Vercel serves. The Dec 20 batch
 * spent three scans looking for a new string in /claim's chunks and came
 * back empty every time -- because /claim with no ?property= renders a
 * different screen and the form's chunk is never referenced. The same
 * thing happened again tonight: /company_admin 307s to the login, so its
 * HTML references no chunks, and "string not found" meant nothing.
 *
 * So this proves the deploy BEHAVIOURALLY instead, on the one Part B
 * surface that serves without a session: the motorist's ticket. It
 * creates a violation whose reason has been corrected, puts it in the
 * ticketed state, fetches the public page over HTTPS, and asserts the
 * page shows a string THE OLD CODE CANNOT PRODUCE for that row -- the
 * reason followed by the Corrected marker. That single string carries
 * step 4b's projection, step 4a's view, hasCorrectionsOnTicket and the
 * deployed render, all at once.
 *
 * 🔴 IT CREATES A PUBLICLY REACHABLE TICKET. On 2026-12-20 two canaries
 * were left in production, one of them confirmed with a live view token,
 * because bail() called process.exit() and skipped cleanup. Here: the
 * token expires in five minutes, cleanup runs in a finally, every delete
 * is read back, and a surviving row is reported as a FAILURE rather than
 * a warning.
 *
 *   npx tsx --env-file=.env.local scripts/verify-partb-deploy.ts
 */
import { createClient } from '@supabase/supabase-js'
import { sessionAs } from './lib/smoke-auth'
import {
  CORRECTED_MARKER,
  ORIGINAL_OTHER_DESCRIPTION_LABEL,
} from '../app/lib/violation-corrections'
import { displayTowReason } from '../app/lib/tow-reasons'

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY
const SITE = process.env.PARTB_DEPLOY_SITE ?? 'https://shieldmylot.com'
if (!URL || !SERVICE) {
  console.error('❌ SETUP FAILED — NOTHING VERIFIED: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing')
  process.exit(2)
}
const db = createClient(URL, SERVICE, { auth: { persistSession: false } })

const COMPANY = 'Test-LEGACY'
const PROPERTY = 'Test Legacy Property'
const DESC = 'parked across the dumpster approach'

let fails = 0
function chk(label: string, pass: boolean, detail = '') {
  if (!pass) fails++
  console.log(`${pass ? '✅' : '❌'} ${label}${detail ? `  — ${detail}` : ''}`)
}

const SETUP = '__setup_reported__'
function bail(why: string): never {
  console.error(`\n❌ SETUP FAILED — NOTHING VERIFIED\n   ${why}\n`)
  // 🔴 THROW, NEVER process.exit(). exit() skips the finally below, and
  // the finally is the only thing that removes a live public ticket.
  throw new Error(SETUP)
}

async function main() {
  // Tenant lock: this inserts rows, so it refuses anywhere but a test tenant.
  const c = await db.from('companies').select('name, company_env').eq('name', COMPANY).maybeSingle()
  if (c.error) bail(`could not read companies: ${c.error.message}`)
  if (c.data?.company_env !== 'test') bail(`${COMPANY} is company_env='${c.data?.company_env}', not 'test'`)
  console.log(`✅ tenant lock: ${COMPANY} (company_env=test)`)

  const ca = await db.from('user_roles').select('email')
    .eq('company', COMPANY).eq('role', 'company_admin').eq('is_active', true).limit(1).maybeSingle()
  if (!ca.data?.email) bail(`no active company_admin on ${COMPANY}`)
  const caS = await sessionAs(ca.data.email as string)

  let vid: number | null = null
  let vid2: number | null = null
  try {
    // ── a violation created as Other, description in notes ───────────
    const ins = await db.from('violations').insert({
      plate: `ZZDEP${Date.now().toString().slice(-5)}`,
      property: PROPERTY,
      violation_type: 'other',
      notes: DESC,
      driver_name: 'part b deploy proof',
      is_confirmed: true,
    }).select('id').single()
    if (ins.error || !ins.data) bail(`could not create the probe violation: ${ins.error?.message}`)
    vid = ins.data.id as number
    console.log(`   probe violation ${vid}`)

    // ── corrected away from Other, by a real company admin ───────────
    const r = await caS.client.rpc('correct_violation_fields', {
      p_violation_id: vid,
      p_violation_type: 'fire_lane',
      p_reason: 'deploy proof: a standard code fits this one',
    })
    if (r.data?.ok !== true) bail(`the correction was refused: ${JSON.stringify(r.data) || r.error?.message}`)

    // ── ticketed, which is the only order that reaches this page ─────
    // 🔴 FIVE MINUTES. The page is reachable by anyone holding the token
    // for exactly as long as this script runs, and no longer.
    const token = `partbdeploy${Date.now()}${'x'.repeat(32)}`.slice(0, 43)
    const up = await db.from('violations').update({
      tow_ticket_generated: true,
      tow_ticket_generated_at: new Date().toISOString(),
      view_token: token,
      view_token_expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
    }).eq('id', vid).select('id').single()
    if (up.error) bail(`could not put the probe into the ticketed state: ${up.error.message}`)

    // ── fetch the DEPLOYED page ──────────────────────────────────────
    const url = `${SITE}/ticket/view/${token}`
    const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } })
    const html = await res.text()
    chk(`the deployed motorist ticket responds 200 (${SITE})`, res.status === 200,
      `HTTP ${res.status}, ${html.length} bytes`)
    if (res.status !== 200) bail(`the page did not render, so nothing about the deploy was measured (HTTP ${res.status})`)

    // 🔴 THE ONE STRING THE OLD BUILD CANNOT PRODUCE FOR THIS ROW.
    // Before this deploy the page rendered the reason alone; the marker
    // needs corrections_view (step 4b) and hasCorrectionsOnTicket (this
    // branch). Asserting the reason ALONE would pass on the old build.
    const expect = `${displayTowReason('fire_lane')} · ${CORRECTED_MARKER}`
    chk('🔴 …and shows the reason followed by the Corrected marker — new code only',
      html.includes(expect), html.includes(expect) ? `found "${expect}"` : `"${expect}" NOT in the page`)
    chk('…the corrected reason itself is on the page',
      html.includes(displayTowReason('fire_lane')), displayTowReason('fire_lane'))
    // The motorist page deliberately renders no notes field, so the
    // Other label must NOT appear here. Stating it keeps a later change
    // to that page from silently publishing internal text.
    chk('🔴 …and the motorist page still shows no notes, so no internal text leaks',
      !html.includes(DESC) && !html.includes(ORIGINAL_OTHER_DESCRIPTION_LABEL),
      html.includes(DESC) ? 'THE NOTES TEXT IS ON THE PUBLIC PAGE' : 'no notes field, as designed')
    // Neither the actor nor the internal reason may ever reach it.
    chk('🔴 …and names neither the actor nor the correction reason',
      !html.includes(ca.data.email as string) && !html.includes('a standard code fits this one'),
      'no actor, no internal reason')

    // ── the negative, on the SAME deployed page ──────────────────────
    // 🔴 WITHOUT THIS, "the marker always renders" explains the pass
    // just as well as "the marker tracks the correction". An
    // UNCORRECTED ticket on the same build must not carry it.
    const ins2 = await db.from('violations').insert({
      plate: `ZZDEN${Date.now().toString().slice(-5)}`,
      property: PROPERTY,
      violation_type: 'fire_lane',
      driver_name: 'part b deploy proof (negative)',
      is_confirmed: true,
    }).select('id').single()
    if (ins2.error || !ins2.data) {
      // Not a silent skip: the negative is part of the proof.
      chk('the negative control could be set up', false, ins2.error?.message ?? 'no row')
    } else {
      vid2 = ins2.data.id as number
      const token2 = `partbdeploy${Date.now()}${'y'.repeat(32)}`.slice(0, 43)
      await db.from('violations').update({
        tow_ticket_generated: true,
        tow_ticket_generated_at: new Date().toISOString(),
        view_token: token2,
        view_token_expires_at: new Date(Date.now() + 5 * 60_000).toISOString(),
      }).eq('id', vid2)
      const res2 = await fetch(`${SITE}/ticket/view/${token2}`, { headers: { 'cache-control': 'no-cache' } })
      const html2 = await res2.text()
      chk('the uncorrected control ticket also renders', res2.status === 200, `HTTP ${res2.status}`)
      chk('🔴 …and does NOT carry the Corrected marker — so the marker tracks the correction',
        res2.status === 200 && !html2.includes(expect),
        res2.status === 200
          ? (html2.includes(expect) ? `"${expect}" IS on an uncorrected ticket` : `"${expect}" absent, as it must be`)
          : 'not measured — the control page did not render')
    }
  } finally {
    for (const id of [vid, vid2]) {
      if (id === null) continue
      const vid = id
      const keys = [String(vid)]
      const a = await db.from('audit_logs').delete()
        .eq('table_name', 'violations').in('record_id', keys).select('id')
      console.log(`   cleanup audit_logs: ${(a.data ?? []).length} removed${a.error ? ' / ' + a.error.message : ''}`)
      const d = await db.from('violations').delete().eq('id', vid).select('id')
      console.log(`   cleanup violations: ${(d.data ?? []).length} removed${d.error ? ' / ' + d.error.message : ''}`)
      // Read back. A surviving row is a LIVE PUBLIC TICKET.
      const back = await db.from('violations').select('id, view_token').eq('id', vid)
      if (back.error) {
        fails++
        console.log(`   ❌ could not read back after cleanup: ${back.error.message} — CHECK violation ${vid} BY HAND`)
      } else if ((back.data ?? []).length) {
        fails++
        console.log(`   ❌ violation ${vid} SURVIVED cleanup and still holds a view token — REMOVE IT BY HAND`)
      } else {
        console.log('   ✅ probe removed, read back clean')
      }
    }
  }
}

main()
  .then(() => {
    console.log(fails
      ? `\n❌ ${fails} FAILURE(S) — the deploy is not proven.`
      : `\n✅ DEPLOYED — ${SITE} serves Part B: a corrected violation's ticket shows the Corrected marker.`)
    process.exit(fails ? 1 : 0)
  })
  .catch(e => {
    if (!(e instanceof Error && e.message === SETUP)) {
      console.error(`\n❌ SETUP FAILED — NOTHING VERIFIED\n   ${e instanceof Error ? e.message : String(e)}\n`)
    }
    process.exit(2)
  })
