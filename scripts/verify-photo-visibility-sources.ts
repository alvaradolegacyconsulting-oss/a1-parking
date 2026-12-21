// ════════════════════════════════════════════════════════════════════
// GATE — no reader hides a photo by half
// ════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20: a company admin can HIDE a photo. A photo is
// visible iff `removed_at IS NULL AND hidden_at IS NULL`.
//
// The failure this gate exists to catch is specific and quiet: a reader
// that filters `removed_at` and not `hidden_at` keeps showing a photo a
// company admin hid, with no error anywhere. Before this change there
// were ELEVEN such filters, one per read site, each written out by hand.
//
// So the gate asserts the structural fix rather than the behaviour:
//
//   A. Nobody spells the photo column list out by hand any more.
//   B. Nobody filters removed_at inline on a photo row any more.
//   C. The shared predicate checks BOTH columns.
//   D. The CA is the only client surface that renders hidden photos.
//   E. The provenance label never leaks an email onto a public page.
//   F. The add-photo window is measured from the recorded time.
//
// 🔴 THIS GATE RUNS WITHOUT A DATABASE. That is the point: it is the
// half that can run tonight, before any migration is applied. The
// behavioural half is verify:photoaddhide, which needs the schema.
//
// Usage: npx tsx scripts/verify-photo-visibility-sources.ts

import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()
let fails = 0
const chk = (name: string, ok: boolean, detail = '') => {
  if (!ok) fails++
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? '\n       ' + detail : ''}`)
}

// ── Comment stripping that PRESERVES LINE COUNT ─────────────────────
// A block comment collapsed to nothing shifts every reported line number
// after it, and a line/column in a gate failure that points at the wrong
// place is worse than no line at all.
function stripComments(src: string): string {
  let out = ''
  let i = 0
  let mode: 'code' | 'line' | 'block' | 'sq' | 'dq' | 'tpl' = 'code'
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (mode === 'code') {
      if (c === '/' && n === '/') { mode = 'line'; out += '  '; i += 2; continue }
      if (c === '/' && n === '*') { mode = 'block'; out += '  '; i += 2; continue }
      if (c === "'") { mode = 'sq' }
      else if (c === '"') { mode = 'dq' }
      else if (c === '`') { mode = 'tpl' }
      out += c; i++; continue
    }
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += '\n' } else { out += ' ' }
      i++; continue
    }
    if (mode === 'block') {
      if (c === '*' && n === '/') { mode = 'code'; out += '  '; i += 2; continue }
      out += (c === '\n' ? '\n' : ' '); i++; continue
    }
    // inside a string: copy through, honour escapes, end on the quote
    if (c === '\\') { out += c + (n ?? ''); i += 2; continue }
    if ((mode === 'sq' && c === "'") || (mode === 'dq' && c === '"') || (mode === 'tpl' && c === '`')) {
      mode = 'code'
    }
    out += c; i++; continue
  }
  return out
}

function read(rel: string): string {
  const p = path.join(ROOT, rel)
  if (!fs.existsSync(p)) {
    console.error(`❌ SETUP FAILED — NOTHING VERIFIED: ${rel} does not exist`)
    process.exit(2)
  }
  return stripComments(fs.readFileSync(p, 'utf8'))
}

// Every client file that reads violation photos.
const READERS = [
  'app/driver/page.tsx',
  'app/company_admin/page.tsx',
  'app/manager/page.tsx',
  'app/resident/page.tsx',
  'app/history/page.tsx',
  'app/components/PostConfirmationEditModal.tsx',
]

const LIB = 'app/lib/violation-photos.ts'

console.log('\n── A. the column list is not hand-written anywhere ──────────')
{
  // The old hand-written embed. Any survivor is a reader that will not
  // see hidden_at at all, because it never selected the column.
  const handWritten = /violation_photos\(\s*id\s*,\s*photo_url\s*,\s*removed_at\s*\)/
  let offenders: string[] = []
  for (const f of READERS) {
    if (handWritten.test(read(f))) offenders.push(f)
  }
  chk('no reader spells out violation_photos(id, photo_url, removed_at)',
      offenders.length === 0,
      offenders.length ? `still hand-written in: ${offenders.join(', ')}` : '')

  // And every reader must actually use the shared constant.
  let missing: string[] = []
  for (const f of READERS) {
    if (!read(f).includes('VIOLATION_PHOTO_SELECT')) missing.push(f)
  }
  chk('every photo reader imports VIOLATION_PHOTO_SELECT',
      missing.length === 0,
      missing.length ? `not using it: ${missing.join(', ')}` : `${READERS.length} readers`)
}

console.log('\n── B. no inline removed_at filter on a photo row ────────────')
{
  // Count the hits AND assert the count, so a file that stopped being
  // scanned cannot pass by not appearing.
  let offenders: string[] = []
  let scanned = 0
  for (const f of READERS) {
    scanned++
    const src = read(f)
    // `p.removed_at` style filters on PHOTO rows. The video filter
    // (`vid.removed_at` / `v.removed_at` in a video lambda) is out of
    // scope: violation_videos has no hidden concept and zero rows.
    const lines = src.split('\n')
    lines.forEach((line, idx) => {
      if (/\.filter\(\s*p\s*=>\s*!p\.removed_at\s*\)/.test(line)) {
        offenders.push(`${f}:${idx + 1}`)
      }
    })
  }
  chk(`all ${READERS.length} readers scanned`, scanned === READERS.length)
  chk('no inline `.filter(p => !p.removed_at)` survives',
      offenders.length === 0,
      offenders.length ? offenders.join('\n       ') : 'all moved to isPhotoVisible')

  let usesPredicate = READERS.filter(f => read(f).includes('isPhotoVisible'))
  chk('every reader calls isPhotoVisible',
      usesPredicate.length === READERS.length,
      `${usesPredicate.length}/${READERS.length}`)
}

console.log('\n── C. the shared predicate checks BOTH columns ──────────────')
{
  const lib = read(LIB)
  const fn = lib.slice(lib.indexOf('export function isPhotoVisible'))
    .slice(0, lib.slice(lib.indexOf('export function isPhotoVisible')).indexOf('}') + 1)
  chk('isPhotoVisible checks removed_at', /removed_at/.test(fn), fn.trim())
  chk('isPhotoVisible checks hidden_at', /hidden_at/.test(fn), fn.trim())
  chk('VIOLATION_PHOTO_SELECT names hidden_at',
      /VIOLATION_PHOTO_SELECT[\s\S]{0,400}?hidden_at/.test(lib))
  chk('VIOLATION_PHOTO_SELECT names added_after_submit',
      /VIOLATION_PHOTO_SELECT[\s\S]{0,400}?added_after_submit/.test(lib))

  // isPhotoHidden must NOT be the negation of isPhotoVisible: a
  // pre-confirm discard is invisible to the CA too, and offering Unhide
  // on one promises an action the RPC refuses.
  const hid = lib.slice(lib.indexOf('export function isPhotoHidden'))
  chk('isPhotoHidden excludes pre-confirm discards',
      /!p\.removed_at/.test(hid.slice(0, 200)),
      'must be `hidden_at && !removed_at`, not `!isPhotoVisible`')
}

console.log('\n── D. only the CA renders hidden photos ─────────────────────')
{
  const caller = (f: string) => read(f)
  // The grid takes `hidden` only from the company-admin surface.
  const passers = READERS.filter(f => /hidden=\{/.test(caller(f)))
  chk('exactly one client surface passes `hidden` to the grid',
      passers.length === 1 && passers[0] === 'app/company_admin/page.tsx',
      passers.length ? `passes it: ${passers.join(', ')}` : 'nobody passes it — the CA cannot see what it hid')

  const grid = read('app/components/ViolationPhotoGrid.tsx')
  chk('the grid defaults `hidden` to empty',
      /hidden\s*\?\?\s*\[\]/.test(grid),
      'an undefined `hidden` must render nothing, not crash or show everything')

  // isPhotoHidden is the CA-only selector; nobody else may call it.
  const hiddenCallers = READERS.filter(f => caller(f).includes('isPhotoHidden'))
  chk('only the CA surface calls isPhotoHidden',
      hiddenCallers.every(f => f === 'app/company_admin/page.tsx' || f === 'app/components/PostConfirmationEditModal.tsx'),
      `callers: ${hiddenCallers.join(', ') || 'none'}`)
}

console.log('\n── E. no email on a public page ─────────────────────────────')
{
  const lib = read(LIB)
  const label = lib.slice(lib.indexOf('export function addedLaterLabel'))
    .slice(0, 900)
  chk('addedLaterLabel never reads added_by_email',
      !/added_by_email/.test(label),
      'the label renders on /ticket/view, which is handed to the vehicle owner')

  const pub = read('app/ticket/view/[token]/page.tsx')
  chk('/ticket/view does not reference added_by_email', !pub.includes('added_by_email'))

  // The SQL side must match: the public RPC projects the name, not the
  // email. Checked as source text because the migration is not applied.
  const mig = fs.readFileSync(
    path.join(ROOT, 'docs/backlog/wip-20261220_ticket_rpcs_observed_and_photo_provenance.sql'), 'utf8')
  const part2 = mig.slice(mig.indexOf('PART 2'))
  chk('the public RPC patch projects added_by_name', part2.includes("'added_by_name'"))
  chk('the public RPC patch does NOT project added_by_email',
      !part2.includes("'added_by_email'"))
}

console.log('\n── F. the add window is measured from the RECORDED time ─────')
{
  const lib = read(LIB)
  const fn = lib.slice(lib.indexOf('export function driverCanStillAddPhoto'))
    .slice(0, 700)
  chk('driverCanStillAddPhoto takes recordedAt', /recordedAt/.test(fn))
  chk('driverCanStillAddPhoto never reads an observed time',
      !/observed/i.test(fn),
      '🔴 the driver SETS the observed time; keying the window on it lets a driver extend their own window')

  const sql = fs.readFileSync(
    path.join(ROOT, 'docs/backlog/wip-20261220_violation_photos_add_and_hide.sql'), 'utf8')
  const body = sql.slice(sql.indexOf('FUNCTION public.add_violation_photo'))
    .slice(0, sql.slice(sql.indexOf('FUNCTION public.add_violation_photo')).indexOf('$fn$;'))
  const bodyNoComments = body.replace(/--[^\n]*/g, '')
  chk('add_violation_photo keys the window on created_at',
      /v_row\.created_at\s*\+\s*c_driver_window/.test(bodyNoComments))
  chk('add_violation_photo never mentions observed_at',
      !/observed_at/.test(bodyNoComments))
}

console.log('\n── G. the post-confirm delete path is gone ──────────────────')
{
  const modal = read('app/components/PostConfirmationEditModal.tsx')
  // The red ✕ that wrote removed_at on a CONFIRMED violation.
  chk('the modal no longer opens MediaRemovalDialog for a photo',
      !/setRemovalTarget\(\{\s*mediaType:\s*'photo'/.test(modal),
      "a confirmed violation's photo must be hidden, not removed")
  chk('the modal opens PhotoHideDialog instead', modal.includes('PhotoHideDialog'))
  // And the hide control is CA-gated in the render.
  const idx = modal.indexOf('setHideTarget({')
  const before = idx > 0 ? modal.slice(Math.max(0, idx - 400), idx) : ''
  chk('the hide control is rendered only for company_admin / admin',
      /userRole === 'company_admin'/.test(before) && /userRole === 'admin'/.test(before),
      idx > 0 ? '' : 'setHideTarget not found at all')
}

console.log(`\n${fails === 0 ? '✅ PASS' : `❌ ${fails} FAILED`} — photo visibility sources\n`)
process.exit(fails === 0 ? 0 : 1)
