// ════════════════════════════════════════════════════════════════════
// The "Towed to" reference — one definition, for every surface
// ════════════════════════════════════════════════════════════════════
// Add-on 4 of the 2026-12-20 GO. A1 asked for it on Nov 30: a car gets
// towed with no ShieldMyLot tow ticket, and the manager still has to be
// able to tell the resident where it went.
//
// 🔴 THIS IS A REFERENCE, NOT A TOW TICKET, AND NOT A TOW LOG. It hangs
// off an existing violation. No fees. No status change. Every surface
// that renders it must carry the label below, because an unlabelled
// facility name beside a violation reads as a ticket — and a resident
// who reads it that way will ask about a fee that does not exist.
//
// 🔴 AND IT IS NOT tow_storage_*. `violations` already has
// tow_storage_name / _address / _phone: the facility on a REAL ticket.
// Those are a different fact with a different authority. Nothing here
// reads or writes them.

/** The label. Verbatim from the ruling. Every surface shows it. */
export const TOW_REFERENCE_LABEL = 'Tow reference: no ShieldMyLot tow ticket issued.'

export type TowReferenceRow = {
  tow_reference_facility_id?: number | null
  tow_reference_name?: string | null
  tow_reference_address?: string | null
  tow_reference_phone?: string | null
  tow_reference_towed_at?: string | null
  tow_reference_set_by?: string | null
  tow_reference_set_at?: string | null
  // Read, never written, by anything in this file.
  tow_ticket_generated?: boolean | null
  voided_at?: string | null
}

/** Is there a reference on this violation at all? */
export function hasTowReference(v: TowReferenceRow | null | undefined): boolean {
  return !!v?.tow_reference_set_at && !!v?.tow_reference_name
}

/**
 * A reference that a REAL ticket has since overtaken.
 *
 * 🔴 SHOWN, NOT HIDDEN. The ruling: the ticket's facility wins, and the
 * reference is shown as superseded. Deleting it would destroy the record
 * of what somebody was told before the ticket existed — which is exactly
 * the thing a resident will come back about.
 */
export function isTowReferenceSuperseded(v: TowReferenceRow | null | undefined): boolean {
  return hasTowReference(v) && v?.tow_ticket_generated === true
}

/**
 * Can this violation take a reference right now?
 *
 * 🔴 THE SERVER DECIDES; THIS ONLY DECIDES WHETHER TO OFFER THE BUTTON.
 * The RPC re-checks every one of these. A disabled button is a courtesy,
 * never a control — see the repo's standing rule about guard layers.
 */
export function canSetTowReference(v: TowReferenceRow | null | undefined): { ok: boolean; why: string } {
  if (!v) return { ok: false, why: 'No violation loaded.' }
  if (v.voided_at) return { ok: false, why: 'This violation is voided, so a tow reference cannot be added to it.' }
  if (v.tow_ticket_generated === true) {
    return { ok: false, why: 'A ShieldMyLot tow ticket was issued for this violation, so the ticket\u2019s storage facility is the record.' }
  }
  return { ok: true, why: '' }
}

/** "Mid West Auto Storage · (713) 555-0133" — whichever parts exist. */
export function towReferenceSummary(v: TowReferenceRow | null | undefined): string {
  if (!hasTowReference(v)) return ''
  return [v!.tow_reference_name, v!.tow_reference_phone].filter(Boolean).join(' \u00b7 ')
}

// 🔴 EVERY REFUSAL THE RPC CAN RETURN, IN WORDS. A raw token on screen
// is the repo's "raw error never reaches the user" rule broken; an
// unmapped one falling through to a generic sentence is how a real
// refusal becomes invisible, so the fallback NAMES the token.
export const TOW_REFERENCE_ERROR_COPY: Record<string, string> = {
  unauthenticated: 'Your session has expired. Sign in again and retry.',
  role_not_authorized: 'Your role cannot record a tow reference.',
  not_found: 'That violation could not be found.',
  voided: 'This violation is voided, so a tow reference cannot be added to it.',
  tow_ticket_exists: 'A ShieldMyLot tow ticket was issued for this violation. The ticket\u2019s storage facility is the record.',
  property_not_assigned: 'That violation is not at one of your assigned properties.',
  company_not_authorized: 'That violation belongs to another company.',
  facility_not_found: 'That storage facility could not be found. Pick another, or use Other.',
  facility_not_in_company: 'That storage facility belongs to another company.',
  facility_name_required: 'Enter where the vehicle was taken.',
  towed_at_in_future: 'The tow time cannot be in the future.',
  towed_at_before_violation: 'The tow time cannot be before the violation was observed.',
  no_change: 'Nothing changed \u2014 those are already the details on file.',
}

export function towReferenceErrorCopy(token: string | null | undefined): string {
  if (!token) return 'The tow reference could not be saved.'
  return TOW_REFERENCE_ERROR_COPY[token] ?? `The tow reference could not be saved (${token}).`
}

/**
 * The earliest a tow can be claimed: when the driver observed it, or
 * when it was recorded if there is no observed time.
 *
 * 🔴 SAME ORDER AS THE RPC. If these two ever disagree the picker offers
 * a value the server then refuses, which reads to the user as a bug in
 * the save rather than a bound on the input.
 */
export function towedAtFloor(observedAt?: string | null, createdAt?: string | null): string | null {
  return observedAt ?? createdAt ?? null
}
