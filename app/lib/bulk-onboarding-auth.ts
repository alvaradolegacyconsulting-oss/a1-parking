import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createSupabaseServerClient } from './server-auth'
import { createSupabaseServiceClient } from './supabase-admin'
import { BULK_BUCKET, BULK_OBJECT_PATH, MAX_BULK_BYTES } from './bulk-onboarding'
import { escapeIlikeValue } from './supabase-query-escape'

// The authorization both bulk-onboarding routes share.
//
// 🔴 ONE COPY, BECAUSE PREVIEW AND SUBMIT MUST AGREE. A preview that
// clears a file the submission would refuse — or the reverse — is worse
// than either refusing: the customer fixes what the preview told them
// to, resubmits, and is refused again for a reason nobody showed them.
// Two inline copies of a nine-step gate is how that happens.
//
// AUTHORIZE SERVER-SIDE; NEVER TRUST THE RENDER:
//
//   identity    getUser(), never getSession — getSession returns
//               whatever is in the cookie without verifying it
//   role        read from user_roles by the authenticated email, with
//               is_active enforced here because requireAuthenticated
//               and get_my_role() both skip it, so a deactivated CA row
//               still reads as company_admin
//   company     derived from that role row, never from the payload
//   the flag    companies.bulk_onboarding_enabled read here, not
//               inferred from the upload having succeeded
//   property    derived from the OBJECT PATH, then looked up and its
//               company compared — the path is client-chosen, so it is
//               a claim, not a fact
//
// Company names are compared with equality on lower(trim(...)) in Node
// rather than ILIKE: there is no pattern side to escape, and trim()
// covers the trailing-whitespace class.

export interface BulkCompanyOk {
  ok: true
  email: string
  userId: string
  company: { id: number; name: string }
  /** service_role — storage, and reads that must see every tenant. */
  db: SupabaseClient
  /**
   * 🔴 THE CALLER'S OWN SESSION, FOR RPCs THAT REFUSE service_role.
   *
   * bulk_validate_rows gates on may_bulk_upload_at(), which resolves
   * the caller from `auth.jwt() ->> 'email'`. A service_role JWT has no
   * email claim, so the gate returns FALSE and the RPC raises
   * `property_not_in_scope` — for every caller, always.
   *
   * Measured 2026-10-15, directly:
   *   service_role  may_bulk_upload_at(139) = false
   *   the CA        may_bulk_upload_at(139) = true
   *
   * That is not a bug in the RPC. Its gate is the SAME function the
   * storage INSERT policy uses, and that function has to resolve a
   * person — a service_role call is not a person. So the RPC must be
   * called AS THE CALLER, and this is that client.
   *
   * Same shape as the property cascade, which captures the caller's
   * token because admin_reactivate_property_vehicles refuses
   * service_role for the same reason.
   */
  asCaller: SupabaseClient
}
export interface BulkAuthOk extends BulkCompanyOk {
  property: { id: number; name: string }
  objectPath: string
}
export interface BulkAuthErr { ok: false; status: number; code: string; message: string }
export type BulkAuth = BulkAuthOk | BulkAuthErr
export type BulkCompany = BulkCompanyOk | BulkAuthErr

const no = (status: number, code: string, message: string): BulkAuthErr => ({ ok: false, status, code, message })

/**
 * 🔴 ONE STRING, BECAUSE THE FLAG IS CHECKED IN TWO PLACES.
 * Ruled 2026-10-16 after the CA upload page blamed the property for a
 * refusal the flag caused.
 *
 * authorizeBulkCompany checks companies.bulk_onboarding_enabled, and so
 * does may_bulk_upload_at() inside bulk_validate_rows. The second one
 * raises `property_not_in_scope` — a single string for every reason it
 * refuses — so a route that maps it straight to "that property is not
 * one you can upload for" tells the customer to fix the one thing that
 * is not wrong. Toggling the flag with the page open is enough to reach
 * it, and a CA reading that message would go hunting through a property
 * list.
 *
 * Exported so the routes that re-derive the cause say the same sentence
 * as the gate that catches it first.
 */
export const BULK_NOT_ENABLED_MESSAGE =
  "Bulk upload isn't turned on for your company yet. Contact ShieldMyLot."


/**
 * Everything up to and including the flag — no object path involved.
 *
 * Split out so the page's context endpoint runs the IDENTICAL gate
 * rather than a lookalike. A context call that says "enabled" where
 * the upload would refuse is how a customer ends up staring at a form
 * that cannot submit.
 */
/**
 * Why did bulk_validate_rows refuse?
 *
 * 🔴 THE RPC RAISES ONE STRING FOR EVERY REASON. may_bulk_upload_at()
 * tests the caller's role, the property's company, the property being
 * active, the company being active and not suspended, AND
 * companies.bulk_onboarding_enabled — and `property_not_in_scope` is
 * all of them. A route that maps it straight to "that property is not
 * one you can upload for" tells the customer to fix the one thing that
 * may not be wrong, and sends a CA hunting through a property list for
 * a switch that lives in our console.
 *
 * So the cause is re-derived rather than assumed. The flag is re-read
 * rather than reused from authorizeBulkCompany: if it changed between
 * the two — which toggling it with the page open does — the newer
 * value is the reason the RPC refused.
 *
 * Returns the flag refusal when that is the cause, and otherwise falls
 * back to the property message, which is then the honest answer.
 */
export async function describeBulkRefusal(
  db: SupabaseClient, companyId: number,
): Promise<{ code: string; message: string }> {
  const { data, error } = await db
    .from('companies').select('bulk_onboarding_enabled, is_active, account_state')
    .eq('id', companyId).maybeSingle()
  if (error || !data) {
    // Could not tell. Say the generic thing rather than guess a cause.
    return { code: 'preview_failed',
             message: 'We could not check this file. Please try again.' }
  }
  if (data.bulk_onboarding_enabled !== true) {
    return { code: 'bulk_onboarding_not_enabled', message: BULK_NOT_ENABLED_MESSAGE }
  }
  if (data.is_active !== true || ['suspended', 'cancelled'].includes(data.account_state ?? '')) {
    return { code: 'account_not_active',
             message: 'Your account is not active. Please contact support.' }
  }
  return { code: 'property_not_in_scope',
           message: 'That property is not one you can upload for. Please choose a property from the list and try again.' }
}

export async function authorizeBulkCompany(): Promise<BulkCompany> {
  const sb = await createSupabaseServerClient()
  const { data: { user }, error: authErr } = await sb.auth.getUser()
  if (authErr || !user?.email || !user.id) return no(401, 'unauthenticated', 'Please sign in again.')

  const db = createSupabaseServiceClient()

  // No .single(): a second role row would make it throw rather than
  // decide, and an inactive row must not count.
  const want = user.email.trim().toLowerCase()
  // 🔴 ONE ADDRESS, NOT THE WHOLE TABLE (2026-12-07, found by
  // verify:readcap). This read had no filter and user_roles is 1,347
  // rows against a 1,000-row PostgREST ceiling, so 347 addresses were
  // invisible with NO error raised — the newest ones, because
  // truncation is in physical order. A company_admin created after the
  // window filled would be refused bulk upload with `no_active_role`,
  // which tells a real CA their account has no role. Every NEW tenant
  // A1 onboards lands in that band. Same root cause as 186672c /
  // 6a8e55d. ILIKE not .in(), so stored case still matches the way the
  // Node comparison below did; escaped so `_` is not a pattern.
  const { data: roleRows, error: roleErr, count } = await db
    .from('user_roles').select('email, role, company, is_active', { count: 'exact' })
    .ilike('email', escapeIlikeValue(want))
  if (roleErr) {
    console.error('[bulk-onboarding] user_roles read:', roleErr)
    return no(500, 'submit_failed', 'Something went wrong. Please try again.')
  }
  // A short read is not an answer. 500 is right; concluding
  // "no active role" from part of the table is not.
  if (count === null || (roleRows ?? []).length !== count) {
    console.error('[bulk-onboarding] user_roles read TRUNCATED —', roleRows?.length, 'of', count)
    return no(500, 'submit_failed', 'Something went wrong. Please try again.')
  }
  const mine = (roleRows ?? []).filter(r =>
    (r.email ?? '').trim().toLowerCase() === want && r.is_active === true)
  if (mine.length === 0) return no(403, 'no_active_role', 'Your account does not have an active role. Please contact support.')
  const caRow = mine.find(r => r.role === 'company_admin')
  if (!caRow) return no(403, 'not_company_admin', 'Only a company administrator can upload residents.')
  const companyName = (caRow.company ?? '').trim()
  if (!companyName) return no(403, 'no_company', 'Your administrator account is not linked to a company. Please contact support.')

  const { data: companies, error: coErr } = await db
    .from('companies').select('id, name, is_active, account_state, bulk_onboarding_enabled')
  if (coErr) {
    console.error('[bulk-onboarding] companies read:', coErr)
    return no(500, 'submit_failed', 'Something went wrong. Please try again.')
  }
  const company = (companies ?? []).find(c =>
    (c.name ?? '').trim().toLowerCase() === companyName.toLowerCase())
  if (!company) {
    console.error(`[bulk-onboarding] role company ${JSON.stringify(companyName)} matches no companies row`)
    return no(500, 'submit_failed', 'Something went wrong. Please try again.')
  }
  if (company.is_active !== true || ['suspended', 'cancelled'].includes(company.account_state ?? '')) {
    return no(403, 'account_not_active', 'Your account is not active. Please contact support.')
  }
  if (company.bulk_onboarding_enabled !== true) {
    // A fact about the account, not a permission the platform is granting.
    return no(403, 'bulk_onboarding_not_enabled', BULK_NOT_ENABLED_MESSAGE)
  }

  return { ok: true, email: user.email, userId: user.id,
           company: { id: company.id as number, name: company.name as string }, db, asCaller: sb }
}

/**
 * The same gate, plus the property derived from the object path.
 *
 * 🔴 THE PATH IS A CLAIM. Putting the property id in it means there is
 * no second property identity in the payload that could disagree — but
 * it is still client-chosen, so the id is looked up and its company
 * compared. A successful upload is not taken as proof of anything.
 */
export async function authorizeBulkUpload(objectPathRaw: unknown): Promise<BulkAuth> {
  const auth = await authorizeBulkCompany()
  if (!auth.ok) return auth
  const { db, company } = auth
  const companyName = company.name.trim()

  const objectPath = typeof objectPathRaw === 'string' ? objectPathRaw : ''
  const m = BULK_OBJECT_PATH.exec(objectPath)
  if (!m) return no(400, 'bad_object_path', 'That upload could not be identified. Please upload the file again.')
  const propertyId = Number(m[1])
  if (!Number.isSafeInteger(propertyId)) return no(400, 'bad_object_path', 'That upload could not be identified. Please upload the file again.')

  const { data: prop, error: propErr } = await db
    .from('properties').select('id, name, company, is_active').eq('id', propertyId).maybeSingle()
  if (propErr) {
    console.error('[bulk-onboarding] properties read:', propErr)
    return no(500, 'submit_failed', 'Something went wrong. Please try again.')
  }
  // One message for "no such property" and "not yours", so a CA cannot
  // probe which property ids exist outside their company.
  const ok = prop && prop.is_active === true
    && (prop.company ?? '').trim().toLowerCase() === companyName.toLowerCase()
  if (!ok) return no(403, 'property_not_in_scope', 'That property is not one you can upload for. Please choose a property from the list and try again.')

  return {
    ...auth,
    property: { id: prop!.id as number, name: prop!.name as string },
    objectPath,
  }
}

export type BulkBytes =
  | { ok: true; bytes: Buffer; text: string }
  | BulkAuthErr

/**
 * Fetch and decode the uploaded object.
 *
 * The caps are enforced HERE, not borrowed from the bucket's 2 MB
 * limit and MIME list — those are a convenience filter, as the storage
 * hotfix proved when a MIME refusal was nearly read as RLS working.
 */
export async function readBulkObject(db: SupabaseClient, objectPath: string): Promise<BulkBytes> {
  const dl = await db.storage.from(BULK_BUCKET).download(objectPath)
  if (dl.error || !dl.data) return no(404, 'upload_not_found', 'We could not find that upload. Please upload the file again.')
  const bytes = Buffer.from(await dl.data.arrayBuffer())

  if (bytes.byteLength === 0) return no(400, 'empty_file', 'That file is empty.')
  if (bytes.byteLength > MAX_BULK_BYTES) {
    return no(413, 'file_too_large', `That file is ${(bytes.byteLength / 1048576).toFixed(1)} MB. The limit is 2 MB — a 1,000-row file of this shape is well under it, so a file this size is usually the wrong file.`)
  }

  // Strict UTF-8: a file saved as ANSI or UTF-16 is rejected, not
  // silently turned into replacement characters inside resident names.
  try {
    return { ok: true, bytes, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return no(400, 'not_utf8', 'That file is not saved as UTF-8. In Excel, use "CSV UTF-8 (Comma delimited)" and upload again.')
  }
}
