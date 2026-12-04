// ════════════════════════════════════════════════════════════════════
// claim-link-resolve — does a /claim flyer's link name a real property?
// ════════════════════════════════════════════════════════════════════
//
// 🔴 THE INCIDENT THIS CLOSES. On 2026-12-04, during the A1 rollout,
// two hand-typed /claim links arrived as
// `Nantucket$20 ats20Fannins20Station` and `Nantucket520` — someone
// retyping a `%20`-encoded URL by eye. Neither names a property.
//
// Until now nothing in the claim flow looked at the properties table.
// /claim passed the raw param to POST /api/register/claim, which matches
// it against residents.property strings; a name matching no resident
// falls to the `no_match` branch — and `no_match` returns the SAME body
// as a success:
//
//     "Check your email. If your property set you up, your setup link
//      arrives within a few minutes."
//
// So a resident with a mistyped link was told their link was on its way,
// and waited forever. The identical-answer rule on that page is right —
// it is what stops /claim being an oracle for who lives where — but it
// is a rule about EMAIL ADDRESSES. Extending it to the property name
// turned a broken flyer into a silent dead end.
//
// 🔴 A FAILED READ IS NOT A BAD LINK. If the query itself errors we
// return `unverified`, and the page then behaves exactly as it did
// before this check existed: it shows the form. That path is already
// safe — a garbled property reaches `no_match`, sends no mail and leaves
// its own audit row. Telling someone their link is wrong because OUR
// read failed is the mistake 01aec8e exists to stop making.
//
// 🔴 ESCAPED, NOT RAW. The value is whatever was typed into the address
// bar. `.ilike('name', '%Legacy%')` matches a REAL property and would
// hand the visitor a working form for a property nobody named — proven
// by mutation: drop escapeIlikeValue and `%Legacy%` resolves to "Test
// Legacy Property". A bare `%` is not the dangerous case (it matches
// everything, so it reads as ambiguous); a partial wildcard is.
//
// WHAT THIS IS NOT: an authorization check. Resolving a name proves a
// property exists, nothing more. Who may claim what is decided by the
// claim route against the residents table, unchanged.
//
// 🔴 SERVER ONLY. anon cannot read properties (42501 by design), so this
// uses the service-role client and must never be imported by a client
// component.

import { createSupabaseServiceClient } from './supabase-admin'
import { escapeIlikeValue } from './supabase-query-escape'

export type ClaimLinkResult =
  /** Exactly one ACTIVE property. Show the form. */
  | { kind: 'resolved'; property: string; company: string }
  /** The read SUCCEEDED and the answer was not one active property. */
  | { kind: 'bad_link' }
  /** We could not ask. NOT a verdict — the caller behaves as before. */
  | { kind: 'unverified' }

export const CLAIM_LINK_ACTION = 'RESIDENT_CLAIM_LINK_CHECK'

// The raw param is attacker-controlled and unthrottled at page load (no
// Turnstile has run yet), so it is capped before it is stored. 200 is
// long enough for any real property name plus the mangling that makes
// these rows worth reading.
export const MAX_RAW = 200
const clip = (s: string) => (s.length > MAX_RAW ? s.slice(0, MAX_RAW) + '…' : s)

/**
 * Resolve the property (and company) a /claim link names.
 *
 * Writes exactly ONE audit row when the answer is not a single active
 * property, and none on the happy path — every valid scan would
 * otherwise add a row and bury the ones worth reading.
 */
export async function resolveClaimLink(
  rawProperty: string,
  rawCompany: string,
): Promise<ClaimLinkResult> {
  const property = (rawProperty ?? '').trim()
  const company = (rawCompany ?? '').trim()

  // No property at all has its own screen, and the caller renders it
  // without coming here.
  if (!property) return { kind: 'bad_link' }

  const db = createSupabaseServiceClient()

  let q = db
    .from('properties')
    .select('id, name, company, is_active')
    .ilike('name', escapeIlikeValue(property))
  // The flyer always emits company, so when present it narrows. Absent,
  // the name must be unique on its own — which it is across the platform
  // today, and the exactly-one test below is what keeps that from being
  // an assumption.
  if (company) q = q.ilike('company', escapeIlikeValue(company))

  const { data, error } = await q

  const audit = async (outcome: string, detail: Record<string, unknown>, notes: string) => {
    try {
      await db.from('audit_logs').insert({
        user_email: 'resident-claim',
        action: CLAIM_LINK_ACTION,
        table_name: 'properties',
        record_id: null,
        new_values: { outcome, raw_property: clip(rawProperty ?? ''), raw_company: clip(rawCompany ?? ''), ...detail },
        notes,
      })
    } catch (e) {
      // A failed log must never change what the visitor sees.
      console.error('[claim-link] audit failed:', (e as Error).message)
    }
  }

  if (error) {
    await audit(
      'resolve_read_failed',
      { code: error.code ?? 'unknown' },
      `Could not resolve the claim link's property (${error.code ?? 'unknown'}). The visitor was shown the form, as before this check existed.`,
    )
    return { kind: 'unverified' }
  }

  const rows = data ?? []
  const active = rows.filter(r => r.is_active === true)

  if (active.length === 1) {
    return {
      kind: 'resolved',
      // The CANONICAL spelling, so the heading and the claim POST both
      // use what the database says rather than what was typed.
      property: String(active[0].name),
      company: String(active[0].company),
    }
  }

  // 🔴 The counts are the point of this row. Zero matches is a typo; one
  // inactive match is a deactivated property. Same screen for the
  // resident, different phone call for whoever is running the rollout.
  const inactive = rows.length - active.length
  await audit(
    'bad_link',
    { active_matches: active.length, inactive_matches: inactive, scoped_by_company: !!company },
    active.length > 1
      ? `Claim link names ${active.length} active properties — ambiguous, so it was refused.`
      : inactive > 0
        ? `Claim link names ${inactive} property/properties, none ACTIVE — refused. Likely a deactivated property rather than a typo.`
        : 'Claim link names no property at all — refused. Likely a hand-typed or truncated link.',
  )
  return { kind: 'bad_link' }
}
