import 'server-only'
import crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createSupabaseServerClient } from './server-auth'
import { createSupabaseServiceClient } from './supabase-admin'
import { readBulkObject } from './bulk-onboarding-auth'
import { escapeIlikeValue } from './supabase-query-escape'
import { parseBulkCsv, BULK_CSV_COLUMNS } from './bulk-onboarding'
import {
  validateBulkRows, dbFlagErrors,
  type BulkRowInput, type BulkDbFlags, type BulkError,
} from './bulk-validator'
import { companyPerPermitLineItems } from './stripe-mutations'
// The two pure decisions and the BatchBlock shape live in their own
// module, which carries no `server-only`, so a gate can import them and
// exercise the decisions by execution rather than by regex over route
// source. Re-exported here so existing callers keep one import site.
import { meteredLoadReasons, blockRefusesAction, type BatchBlock } from './import-batch-block'
export { meteredLoadReasons, blockRefusesAction }
export type { BatchBlock }

// ════════════════════════════════════════════════════════════════════
// import-batch-review — one re-validation, used at all three points
// ════════════════════════════════════════════════════════════════════
// Ruled 2026-10-15: re-validate when the operator opens a batch, at
// approve, and at load.
//
// 🔴 ONE FUNCTION FOR ALL THREE, NOT THREE COPIES. The review screen
// that says a batch is loadable and the approve call that acts on it
// must agree, or the operator approves what the screen told them and
// the approval is refused for a reason nobody showed them. That is the
// same failure the preview/submit split was built to avoid, and the
// same discipline: if two surfaces must agree, they call one function.
//
// ── 🔴 WHY RE-VALIDATION IS NEEDED AT ALL, PRECISELY ────────────────
// The validator has two halves and only one of them can go stale:
//
//   field checks (validateBulkRows) — unit shape, state codes,
//     duplicates WITHIN the file. Reads only the file's own bytes,
//     which are immutable and hashed. CANNOT change after submission.
//
//   record collisions (bulk_validate_rows, then dbFlagErrors over its
//     flags) — plate already active here, active at a sibling property,
//     prohibited, email already on file. Live reads of the property.
//     CAN change, and approval may be days after submission.
//
// So "the file was clean at submit" stays true about the FILE forever
// and can stop being true about the PROPERTY. Both halves are re-run
// here anyway: the field half costs nothing and re-running it is how a
// corrupted stored copy would surface.
//
// ── 🔴 AND WHY THIS LIVES IN A ROUTE RATHER THAN THE RPC ────────────
// dbFlagErrors is TypeScript and the file is in storage, where no SQL
// function can read it. So the RPCs cannot re-validate and do not
// pretend to: approve_import_batch enforces the file HASH the operator
// was shown, and the trust boundary for "was it re-validated" is the
// operator's own session. Stated, not implied.
//
// ── 🔴 ABSENCE IS NOT A CLEAN VERDICT ───────────────────────────────
// If the file cannot be downloaded, cannot be parsed, or the database
// half errors, validation comes back `{ ran: false, why }` and both
// canApprove and canLoad are false. A verdict that defaults to clean
// when it could not check is the single worst output this module could
// produce, because "clean" is exactly what the operator is looking for.
// ════════════════════════════════════════════════════════════════════

export interface ImportOperatorOk {
  ok: true
  email: string
  userId: string
  /** service_role — storage and cross-tenant reads. */
  db: SupabaseClient
  /**
   * 🔴 The operator's own session, for bulk_validate_rows.
   * That RPC gates on may_bulk_validate_at(), which resolves the caller
   * from the JWT's email claim. A service_role JWT has none, so a
   * service-role call is refused by the RPC's own gate — measured
   * 2026-10-15, and the same trap that made preview and submit answer
   * 403 to every CA from the day they shipped.
   */
  asCaller: SupabaseClient
}
export interface ImportOperatorErr { ok: false; status: number; code: string; message: string }
export type ImportOperator = ImportOperatorOk | ImportOperatorErr

const no = (status: number, code: string, message: string): ImportOperatorErr =>
  ({ ok: false, status, code, message })

/**
 * An ACTIVE super-admin, or a refusal.
 *
 * 🔴 NOT requireAdmin() FROM server-auth. That helper reads
 * user_roles.role and never looks at is_active, so a deactivated admin
 * still reads as an admin — the same gap step 3 closed in the SQL
 * identity helpers, still open in the TypeScript one. It is used by
 * three unrelated routes and fixing it there is its own decision, so
 * this module does its own read rather than inheriting the gap.
 */
export async function authorizeImportOperator(): Promise<ImportOperator> {
  const sb = await createSupabaseServerClient()
  const { data: { user }, error: authErr } = await sb.auth.getUser()
  if (authErr || !user?.email || !user.id) return no(401, 'unauthenticated', 'Please sign in again.')

  const db = createSupabaseServiceClient()
  // No .single(): a second role row would throw rather than decide.
  const want = user.email.trim().toLowerCase()
  // 🔴 ONE ADDRESS, NOT THE WHOLE TABLE (2026-12-07, found by
  // verify:readcap). This read had no filter and user_roles is 1,347
  // rows against a 1,000-row PostgREST ceiling, so 347 addresses were
  // invisible with NO error raised — and truncation is in physical
  // order, so the invisible ones are the newest. A super-admin created
  // after the window filled would read as "not an operator" and be
  // refused the entire import console with `not_operator`, a message
  // that reads as a settled fact about their account. Same root cause
  // as the Orleans claim incident (186672c) and the admin role lookups
  // (6a8e55d). ILIKE not .in(), so stored case still matches as the
  // Node comparison below did; escaped so `_` is not a pattern.
  const { data: rows, error: roleErr, count } = await db
    .from('user_roles').select('email, role, is_active', { count: 'exact' })
    .ilike('email', escapeIlikeValue(want))
  if (roleErr) {
    console.error('[import-batch] user_roles read:', roleErr)
    return no(500, 'review_failed', 'Something went wrong. Please try again.')
  }
  // A short read is not an answer. Refusing is right; concluding
  // "not an operator" from part of the table is not.
  if (count === null || (rows ?? []).length !== count) {
    console.error('[import-batch] user_roles read TRUNCATED —', rows?.length, 'of', count)
    return no(500, 'review_failed', 'Something went wrong. Please try again.')
  }
  const mine = (rows ?? []).filter(r =>
    (r.email ?? '').trim().toLowerCase() === want && r.is_active === true)
  if (!mine.some(r => r.role === 'admin')) {
    return no(403, 'not_operator', 'Only an operator can review import batches.')
  }
  return { ok: true, email: user.email, userId: user.id, db, asCaller: sb }
}

export type BatchValidation =
  | { ran: true; clean: boolean; error_count: number; errors: BulkError[] }
  | { ran: false; why: string }

export interface BatchReviewOk {
  ok: true
  batch: Record<string, unknown>
  property: { id: number; name: string; is_active: boolean }
  company: { id: number; name: string; is_active: boolean; account_state: string | null; bulk_onboarding_enabled: boolean }
  file: { bytes: number; sha256: string; matches: boolean }
  parsed: { data_rows: number; resident_count: number; vehicle_count: number } | null
  validation: BatchValidation
  block: BatchBlock
  /** Both require a run validation that is clean, a matching hash, and no block. */
  canApprove: boolean
  canLoad: boolean
}
export type BatchReview = BatchReviewOk | ImportOperatorErr

/**
 * Re-validate one batch against current state.
 *
 * `auth` is passed in so a caller that already authorized does not do
 * it twice — and so approve/return cannot accidentally review as a
 * different identity than the one they then act as.
 */
export async function reviewImportBatch(
  auth: ImportOperatorOk, batchId: number,
): Promise<BatchReview> {
  const { db, asCaller } = auth

  if (!Number.isSafeInteger(batchId) || batchId <= 0) {
    return no(400, 'bad_batch_id', 'That batch could not be identified.')
  }

  const { data: batch, error: bErr } = await db
    .from('import_batches').select('*').eq('id', batchId).maybeSingle()
  if (bErr) {
    console.error('[import-batch] batch read:', bErr)
    return no(500, 'review_failed', 'Something went wrong loading that batch.')
  }
  if (!batch) return no(404, 'no_such_batch', 'That batch does not exist.')

  const [{ data: property }, { data: company }] = await Promise.all([
    db.from('properties').select('id, name, is_active').eq('id', batch.property_id).maybeSingle(),
    db.from('companies').select('id, name, is_active, account_state, bulk_onboarding_enabled')
      .eq('id', batch.company_id).maybeSingle(),
  ])
  // 🔴 ON DELETE RESTRICT on both FKs means neither can be missing. If
  // one is, something is wrong that no operator action should proceed
  // through — so it is a refusal, not a block with a reason.
  if (!property || !company) {
    console.error(`[import-batch] batch ${batchId} references property ${batch.property_id} / company ${batch.company_id}, one of which did not resolve`)
    return no(500, 'review_failed', 'That batch points at a property or company that could not be read. Do not act on it; this needs looking at.')
  }

  // ── 🔴 the block, computed separately from the contents ───────────
  // Ruled 2026-10-15: these are a REASON, not a status. The batch stays
  // where it is and the queue says why it cannot be loaded right now.
  // None of them produces a validation error — the file is still
  // perfectly clean against the property's records — so folding them
  // into "transient" would offer a Retry that succeeds and loads
  // residents into a property nobody can see.
  const reasons: string[] = []
  if (property.is_active !== true) {
    reasons.push(`${property.name} is not active. Loading residents into an inactive property would create records nobody can see.`)
  }
  if (company.is_active !== true) {
    reasons.push(`${company.name} is not active.`)
  }
  if (['suspended', 'cancelled'].includes(String(company.account_state ?? ''))) {
    reasons.push(`${company.name}'s account is ${company.account_state}.`)
  }
  if (company.bulk_onboarding_enabled !== true) {
    reasons.push(`Bulk onboarding is switched off for ${company.name}. Returning the batch would send it to a company that cannot resubmit.`)
  }
  // ── 🔴 the billing guard — approve/load only ─────────────────────
  // Ruled 2026-10-16. A load writes 358 active vehicles in one
  // transaction, and on a metered plan each approved permit is
  // billable — so a batch either bills 358 permits at once with a
  // proration nobody agreed to, or silently under-bills by 358 until
  // renewal. Neither is discovered at a good moment.
  //
  // Fails CLOSED: if Stripe cannot be reached the load is refused,
  // because an unreachable Stripe is not permission to bill someone.
  const metered = await companyPerPermitLineItems(Number(company.id))
  const loadReasons = meteredLoadReasons(metered, String(company.name), Number(batch.vehicle_count))
  const block: BatchBlock = {
    blocked: reasons.length > 0, reasons,
    loadBlocked: loadReasons.length > 0, loadReasons,
  }

  // ── the file, re-read and re-hashed ──────────────────────────────
  const read = await readBulkObject(db, String(batch.storage_path))
  if (!read.ok) {
    return {
      ok: true, batch, property: property as BatchReviewOk['property'],
      company: company as BatchReviewOk['company'],
      file: { bytes: 0, sha256: '', matches: false },
      parsed: null,
      validation: { ran: false, why: `The stored file could not be read (${read.code}). Nothing can be concluded about it.` },
      block, canApprove: false, canLoad: false,
    }
  }
  const sha256 = crypto.createHash('sha256').update(read.bytes).digest('hex')
  const matches = sha256 === String(batch.file_sha256)
  const file = { bytes: read.bytes.length, sha256, matches }

  const base = {
    ok: true as const, batch,
    property: property as BatchReviewOk['property'],
    company: company as BatchReviewOk['company'],
    file, block,
  }

  // 🔴 A HASH MISMATCH IS NOT A VALIDATION RESULT. The bytes under the
  // batch are not the bytes that were attested to, which means the
  // attestation covers a different file. No amount of validating the
  // file that is there now makes that acceptable.
  if (!matches) {
    return {
      ...base, parsed: null,
      validation: { ran: false, why: `The stored file no longer hashes to what was submitted (${sha256.slice(0, 12)}… vs ${String(batch.file_sha256).slice(0, 12)}…). The attestation on this batch covers a different file.` },
      canApprove: false, canLoad: false,
    }
  }

  const parsedCsv = parseBulkCsv(read.text)
  if (!parsedCsv.ok) {
    // The file parsed at submit — submit refuses one that does not — so
    // this means the stored copy is damaged, not that the CA sent
    // something bad.
    return {
      ...base, parsed: null,
      validation: { ran: false, why: `The stored file no longer parses (${parsedCsv.code}: ${parsedCsv.message}). It parsed when it was submitted, so the stored copy is damaged.` },
      canApprove: false, canLoad: false,
    }
  }
  const parsed = {
    data_rows: parsedCsv.dataRows.length,
    resident_count: parsedCsv.residentCount,
    vehicle_count: parsedCsv.vehicleCount,
  }

  // ── the database half, as the caller ─────────────────────────────
  const col = (r: string[], name: typeof BULK_CSV_COLUMNS[number]) =>
    (r[BULK_CSV_COLUMNS.indexOf(name)] ?? '').trim()
  const rpc = await asCaller.rpc('bulk_validate_rows', {
    p_property_id: property.id,
    p_rows: parsedCsv.dataRows.map((r, i) => ({ i, email: col(r, 'email'), plate: col(r, 'plate') })),
  })
  if (rpc.error) {
    return {
      ...base, parsed,
      validation: { ran: false, why: `The record checks could not be run (${rpc.error.message}). Nothing can be concluded about whether this file would still load.` },
      canApprove: false, canLoad: false,
    }
  }
  const flags = (rpc.data ?? []) as BulkDbFlags[]
  if (flags.length !== parsedCsv.dataRows.length) {
    return {
      ...base, parsed,
      validation: { ran: false, why: `The record checks returned ${flags.length} of ${parsedCsv.dataRows.length} rows. A partial check is not a verdict.` },
      canApprove: false, canLoad: false,
    }
  }
  const normByIndex = new Map(flags.map(f => [f.row_index, f.plate_norm]))
  const rows: BulkRowInput[] = parsedCsv.dataRows.map((r, i) => ({
    index: i,
    unit: col(r, 'unit'), first_name: col(r, 'first_name'), last_name: col(r, 'last_name'),
    email: col(r, 'email'), phone: col(r, 'phone'), plate: col(r, 'plate'),
    plate_state: col(r, 'plate_state'), make: col(r, 'make'), model: col(r, 'model'),
    color: col(r, 'color'), tag_number: col(r, 'tag_number'),
    plateNorm: normByIndex.get(i) ?? '',
  }))
  const errors = [...validateBulkRows(rows), ...dbFlagErrors(rows, flags)]

  // ══════════════════════════════════════════════════════════════════
  // 🔴 TWO CHECKS THE LOADER NEEDS AND bulk_validate_rows DOES NOT DO
  // ══════════════════════════════════════════════════════════════════
  // Both are here rather than in the load path so review and load give
  // the same answer. A preview that clears a file the load would refuse
  // is the failure the preview/submit split was built to avoid, and the
  // load is now a third surface that has to agree with the other two.

  // (1) One email, one role — enforced by user_roles_lower_email_uidx
  // since 2026-07-04. The loader creates a resident role row per
  // distinct address, in ONE transaction, so a single address that
  // already holds a role anywhere in the system aborts the whole load
  // of 358 rows and surfaces as a constraint name rather than a row
  // number. bulk_validate_rows checks residents at the property; it
  // does not look at user_roles at all.
  //
  // Measured 2026-10-16: 0 of batch 8's 228 addresses hold a role row,
  // so this is inert for the batch in hand — which is the point of
  // adding it before the first load rather than after the first abort.
  //
  // 🔴 ASKED ABOUT THIS BATCH'S ADDRESSES, NOT THE WHOLE TABLE
  // (2026-12-07). This was `db.from('user_roles').select('email, role')`
  // with no filter. PostgREST caps an unfiltered select at 1,000 rows
  // and user_roles had grown to 1,347, so the map was built from 1,000
  // rows and 347 addresses were INVISIBLE to this check — with no error
  // to notice. Truncation is in physical order, so the invisible ones
  // are the most recently created: exactly the addresses a recent batch
  // loaded. The check that exists to stop a 358-row load aborting on
  // user_roles_lower_email_uidx would have cleared a file containing
  // one of them, and the abort it was written to prevent would have
  // happened at load time instead. Same root cause as the Orleans
  // claim-route incident (186672c).
  //
  // Chunked because PostgREST .in() goes in the URL and a 1,000-address
  // batch would exceed the request line; 200 keeps it well inside.
  const wanted = [...new Set(rows.map(r => r.email.trim().toLowerCase()).filter(Boolean))]
  const roleByEmail = new Map<string, string>()
  for (let i = 0; i < wanted.length; i += 200) {
    const chunk = wanted.slice(i, i + 200)
    const roleHit = await db
      .from('user_roles').select('email, role', { count: 'exact' }).in('email', chunk)
    // 🔴 A SHORT READ IS NOT "NO ROLE". Fail the whole review rather
    // than conclude anything from a partial answer — the same rule the
    // error branch below already follows, extended to the case where
    // the transport succeeds but does not return everything it matched.
    if (roleHit.error || roleHit.count === null || (roleHit.data ?? []).length !== roleHit.count) {
      const why = roleHit.error
        ? `The existing-login check could not be run (${roleHit.error.message}). Nothing can be concluded about whether this file would load.`
        : `The existing-login check returned ${(roleHit.data ?? []).length} of ${roleHit.count} matching rows, so it did not see everything it matched. Nothing can be concluded about whether this file would load.`
      return {
        ...base, parsed,
        validation: { ran: false, why },
        canApprove: false, canLoad: false,
      }
    }
    for (const r of roleHit.data ?? []) {
      roleByEmail.set(String(r.email).trim().toLowerCase(), String(r.role))
    }
  }
  for (const r of rows) {
    const held = roleByEmail.get(r.email.trim().toLowerCase())
    if (held) {
      errors.push({
        row: r.index + 2, column: 'email', code: 'email_has_login',
        message: held === 'resident'
          ? 'This address already has a resident login. Remove the row — this upload adds residents, it does not update them.'
          : `This address already has a ${held.replace('_', ' ')} login. One address can hold one role, so it cannot also be loaded as a resident. Use a different address for the resident.`,
      })
    }
  }

  // (2) 🔴 PARKING TAGS ARE NOT THE LOADER'S TO WRITE, SO A FILE THAT
  // CARRIES THEM IS REFUSED RATHER THAN QUIETLY STRIPPED.
  // vehicle_parking_tags has no write policy and authenticated holds no
  // write grant; every write goes through set_vehicle_tag, which owns
  // the property switch (properties.parking_tags_enabled), the
  // one-live-tag-per-property invariant and the audit. The loader
  // cannot call it 358 times inside one transaction without inheriting
  // all of that, and it must not insert around it.
  //
  // The template collects tag_number, so without this a customer could
  // type 358 tag numbers, see "clean", and have every one discarded
  // with nothing said. Discarding data someone typed is worse than
  // refusing it.
  //
  // Inert for batch 8: 0 of 358 rows carry a tag number, and Sunset
  // Ridge has parking_tags_enabled = false.
  for (const r of rows) {
    if (r.tag_number && r.tag_number.trim() !== '') {
      errors.push({
        row: r.index + 2, column: 'tag_number', code: 'tag_not_loadable',
        message: 'Leave the parking tag number blank. Tags are assigned by the property manager after the residents are loaded, so a number here would be discarded — and the upload will not discard something you typed.',
      })
    }
  }

  const validation: BatchValidation = {
    ran: true, clean: errors.length === 0, error_count: errors.length, errors,
  }

  const sound = validation.clean && matches && !block.blocked && !block.loadBlocked
  return {
    ...base, parsed, validation,
    canApprove: sound && batch.status === 'submitted',
    canLoad: sound && batch.status === 'approved',
  }
}

/**
 * The reason text a Return writes, generated from the live verdict.
 *
 * 🔴 Generated rather than typed, because the ruling makes Return one
 * click: there is no box for the operator to fill, so the reason has to
 * carry enough for the CA to act without one. It names the count, says
 * the file was fine when sent, and points at the attached rows — the CA
 * needs to know this is not a judgement about them.
 */
export function buildReturnReason(
  review: BatchReviewOk, trigger: 'review' | 'load',
): string {
  const n = review.validation.ran ? review.validation.error_count : 0
  const when = trigger === 'load'
    ? 'When we went to load this file, '
    : 'On review, '
  const plural = n === 1 ? '1 row' : `${n} rows`
  return (
    `${when}${plural} no longer ${n === 1 ? 'matches' : 'match'} the current records at ` +
    `${review.property.name}. This file was clean when you sent it — residents or vehicles ` +
    `have been added at the property since then, so some rows now duplicate what is ` +
    `already on file. The affected row numbers are attached. Fix those rows and upload again; ` +
    `the rest of the file is fine.`
  )
}

/** Cap on the stored error list, with the true count kept separately. */
export const MAX_STORED_REJECT_ERRORS = 2000
