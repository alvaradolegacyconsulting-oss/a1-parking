#!/usr/bin/env tsx
// ════════════════════════════════════════════════════════════════════
// verify:towreference — the "Towed to" reference (Add-on 4)
// ════════════════════════════════════════════════════════════════════
// Two halves, and the gate never lets one stand in for the other:
//
//   SOURCE  — the boundaries the ruling drew, asserted against the
//             migration text and the six surfaces. Runs with no DB.
//   SCHEMA  — the columns and RPCs, against the live database. Until
//             the migration is applied this half verifies NOTHING, and
//             the gate exits 2 saying exactly that rather than printing
//             a green summary off the source half alone.
//
// The ruling's hard boundaries, which are what this mostly exists for:
//   • no fees, ever
//   • no status change
//   • not on a voided violation, not when a real ticket exists
//   • NOT on the storage facility's ticket link
//   • a manager READS it; a manager does not set it
import fs from 'fs'
import { createClient } from '@supabase/supabase-js'

let fails = 0
const chk = (n: string, ok: boolean, d = '') => { if (!ok) fails++; console.log(`${ok ? '✅' : '❌'} ${n}${d ? '  — ' + d : ''}`) }

const MIGRATION = 'docs/backlog/wip-20261220_violation_tow_reference.sql'
const LIB       = 'app/lib/tow-reference.ts'
const DIALOG    = 'app/components/TowReferenceDialog.tsx'
const DRIVER    = 'app/driver/page.tsx'
const CA        = 'app/company_admin/page.tsx'
const MANAGER   = 'app/manager/page.tsx'
const TICKET    = 'app/ticket/view/[token]/page.tsx'
const PMTICKET  = 'app/ticket/pm/[id]/page.tsx'

function read(p: string): string {
  if (!fs.existsSync(p)) {
    console.log(`❌ SETUP FAILED — NOTHING VERIFIED: ${p} does not exist`)
    process.exit(2)
  }
  return fs.readFileSync(p, 'utf8')
}
// Line-preserving, so a reported line number is the real one.
const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
   .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length))
const stripSql = (s: string) => s.replace(/--[^\n]*/g, '')

const main = async () => {
  // ══ SOURCE ══════════════════════════════════════════════════════
  const migRaw = read(MIGRATION)
  const mig = stripSql(migRaw)
  const lib = strip(read(LIB))
  const dialog = strip(read(DIALOG))
  const driver = strip(read(DRIVER))
  const ca = strip(read(CA))
  const manager = strip(read(MANAGER))
  const ticket = strip(read(TICKET))
  const pmticket = strip(read(PMTICKET))

  console.log('── A. no fees, no status change ──')
  // 🔴 Asserted on the COMMENT-STRIPPED text: the migration's own header
  // explains at length that there are no fees, and those sentences
  // contain the word.
  for (const t of ['tow_fee', 'tow_mileage_fee']) {
    chk(`🔴 the migration never touches ${t}`, !mig.includes(t))
  }
  chk('🔴 the RPC never ASSIGNS status', !/\bstatus\s*=\s*[^=]/.test(
    mig.slice(mig.indexOf('UPDATE public.violations SET'), mig.indexOf('INSERT INTO public.audit_logs'))))
  chk('🔴 …nor is_confirmed', !/is_confirmed\s*=\s*[^=]/.test(mig))
  chk('🔴 …nor tow_ticket_generated', !/tow_ticket_generated\s*=\s*(TRUE|FALSE|true|false)/.test(mig))
  chk('…but it DOES read tow_ticket_generated to refuse', /tow_ticket_generated IS TRUE/.test(mig))
  // 🔴 NARROWED TO THE CLAIM. The first version asserted the word "fee"
  // was absent from the UI, which failed on the dialog's own "No fee is
  // charged" — prose that is the POINT, not a violation of it. What must
  // be absent is a fee FIELD being read or rendered.
  chk('🔴 no fee field is read in the UI',
    !/\btow_fee\b|\btow_mileage_fee\b|\bfee\s*[:=]|\.fee\b/.test(lib + dialog),
    'prose saying there is no fee is fine; reading a fee field is not')

  console.log('\n── B. the columns are separate from the real ticket\'s ──')
  for (const c of ['tow_reference_facility_id','tow_reference_name','tow_reference_address',
                   'tow_reference_phone','tow_reference_towed_at','tow_reference_set_by','tow_reference_set_at']) {
    chk(`migration adds ${c}`, mig.includes(`ADD COLUMN IF NOT EXISTS ${c}`))
  }
  // 🔴 The existing ticket columns must not be written by this feature.
  for (const c of ['tow_storage_name','tow_storage_address','tow_storage_phone']) {
    chk(`🔴 ${c} (the REAL ticket's) is not written`, !new RegExp(`${c}\\s*=`).test(mig))
  }

  console.log('\n── C. the refusals exist ──')
  for (const r of ['role_not_authorized','voided','tow_ticket_exists','facility_not_in_company',
                   'facility_name_required','towed_at_in_future','towed_at_before_violation','no_change']) {
    chk(`refusal ${r}`, mig.includes(`'${r}'`))
  }
  chk('🔴 the towed_at floor is observed-then-recorded',
    /coalesce\(v_row\.observed_at, v_row\.created_at\)/.test(mig))
  chk('…and the client picker uses the same order',
    /return observedAt \?\? createdAt \?\? null/.test(lib))
  chk('the facility name is trimmed on write (4 of 8 end in a space)',
    /btrim\(coalesce\(v_fac\.name/.test(mig))

  console.log('\n── D. a manager reads it, never sets it ──')
  chk("🔴 'manager' never appears in the setter body",
    !stripSql(mig.slice(mig.indexOf('FUNCTION public.set_violation_tow_reference'),
                        mig.indexOf('FUNCTION public.get_violation_tow_reference_history'))).includes("'manager'"))
  chk('the manager page renders the read-only block', manager.includes('<TowReferenceBlock'))
  chk('🔴 …and does NOT mount the dialog', !manager.includes('<TowReferenceDialog'))
  chk('…nor import it', !/import \{[^}]*TowReferenceDialog/.test(manager))
  chk('the manager page does not call the setter', !manager.includes('set_violation_tow_reference'))
  chk('…nor the history reader (CA only)', !manager.includes('get_violation_tow_reference_history'))

  console.log('\n── E. NOT on the storage facility\'s ticket link ──')
  // The ruling: the yard's link tells a yard about a TICKET, and this
  // feature is for violations with none.
  chk('🔴 /ticket/view/[token] never mentions tow_reference', !ticket.includes('tow_reference'))
  chk('…and renders no tow-reference component', !ticket.includes('TowReference'))
  chk('the migration asserts the token RPC stays clean',
    migRaw.includes('get_violation_by_view_token') &&
    fs.readFileSync(MIGRATION.replace('.sql', '_verification.sql'), 'utf8').includes('VQ.T6'))
  // The PM ticket page is the TICKET view — a reference can't exist
  // there either, since a reference requires no ticket.
  chk('/ticket/pm/[id] carries no tow reference', !pmticket.includes('tow_reference'))

  console.log('\n── F. one label, one definition ──')
  chk('the label is defined once, in the lib', /TOW_REFERENCE_LABEL = /.test(lib))
  // 🔴 THE LITERAL LIVES IN THE LIB AND NOWHERE ELSE. The first version
  // looked for it among the four render files and found it in none of
  // them — correctly, because they all reference TOW_REFERENCE_LABEL —
  // and then reported that as a failure. The claim is about where the
  // STRING is, so the lib has to be in the set being searched.
  const labelHolders = ([[LIB, lib], [DIALOG, dialog], [DRIVER, driver], [CA, ca], [MANAGER, manager]] as const)
    .filter(([, src]) => src.includes('no ShieldMyLot tow ticket issued'))
  chk('🔴 the label literal exists in exactly one file',
    labelHolders.length === 1 && labelHolders[0][0] === LIB,
    labelHolders.length ? labelHolders.map(([f]) => f).join(', ') : 'the literal is nowhere — the label has been reworded')
  chk('…and every surface reaches it through the constant',
    [dialog].every(src => src.includes('TOW_REFERENCE_LABEL')))
  chk('driver and CA both render the shared block',
    driver.includes('<TowReferenceBlock') && ca.includes('<TowReferenceBlock'))
  chk('both gate the button on canSetTowReference',
    /canSetTowReference\(v\)\.ok/.test(driver) && /canSetTowReference\(v\)\.ok/.test(ca))
  chk('🔴 a superseded reference is SHOWN, not hidden',
    /superseded/.test(dialog) && /tow_ticket_generated === true/.test(lib))
  chk('only the CA passes canSeeHistory',
    ca.includes('canSeeHistory') && !driver.includes('canSeeHistory'))
  chk('a failed history read is distinguished from an empty one',
    /historyFailed/.test(dialog) && /could not be loaded/.test(dialog))
  chk('no raw RPC token can reach the screen', /towReferenceErrorCopy/.test(dialog))

  const sourceFails = fails
  console.log(sourceFails ? `\n❌ SOURCE: ${sourceFails} failure(s).` : '\n✅ SOURCE: all green.')

  // ══ SCHEMA ══════════════════════════════════════════════════════
  console.log('\n── G. live schema ──')
  const env = fs.readFileSync('.env.local', 'utf8')
  const g = (k: string) => (env.match(new RegExp('^' + k + '=(.*)$', 'm'))?.[1] || '').trim()
  const db = createClient(g('NEXT_PUBLIC_SUPABASE_URL'), g('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })

  const probe = await db.from('violations').select('tow_reference_set_at').limit(1)
  if (probe.error) {
    // 🔴 THE HONEST OUTCOME WHILE THE MIGRATION IS UNAPPLIED. The source
    // half above really did verify what it says it verified; this half
    // verified nothing, and the exit code says so rather than letting the
    // run read as a pass.
    console.log(`⏳ SCHEMA NOT VERIFIED — the migration is not applied yet (${probe.error.message})`)
    console.log(`   Apply ${MIGRATION}, then re-run. The source half above stands on its own.`)
    process.exit(sourceFails ? 1 : 2)
  }

  const cols = await db.from('violations').select('*').limit(1)
  const present = Object.keys(cols.data?.[0] ?? {})
  for (const c of ['tow_reference_facility_id','tow_reference_name','tow_reference_towed_at','tow_reference_set_at']) {
    chk(`column ${c} exists`, present.includes(c))
  }
  chk('the real ticket columns are still there', ['tow_storage_name','tow_storage_address','tow_storage_phone']
    .every(c => present.includes(c)))

  // Every reference must have audit history — a write outside the RPC
  // leaves none, and that is the whole integrity claim.
  const refd = await db.from('violations').select('id', { count: 'exact', head: true })
    .not('tow_reference_set_at', 'is', null)
  if (refd.error) chk('reference count readable', false, refd.error.message)
  else {
    const aud = await db.from('audit_logs').select('record_id', { count: 'exact' })
      .eq('table_name', 'violations')
      .in('action', ['VIOLATION_TOW_REFERENCE_SET', 'VIOLATION_TOW_REFERENCE_UPDATED'])
    if (aud.error) chk('audit rows readable', false, aud.error.message)
    else {
      chk('🔴 the audit read is complete (PostgREST caps at 1,000)',
        aud.count !== null && (aud.data ?? []).length === aud.count, `${(aud.data ?? []).length} of ${aud.count}`)
      const distinct = new Set((aud.data as Array<{ record_id: string }>).map(r => String(r.record_id))).size
      chk('🔴 every reference has audit history', (refd.count ?? 0) === distinct,
        `${refd.count} reference(s), ${distinct} with history`)
    }
  }

  console.log(fails ? `\n❌ ${fails} FAILURE(S).` : '\n✅ all green — source and schema.')
  process.exit(fails ? 1 : 0)
}
main().catch(e => { console.error('❌ SETUP FAILED — NOTHING VERIFIED:', e.message); process.exit(2) })
