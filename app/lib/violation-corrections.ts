// ════════════════════════════════════════════════════════════════════
// Violation corrections (Part B) — one definition, for every surface
// ════════════════════════════════════════════════════════════════════
// Part B of the Dec 12 2026 scope, ruled Dec 21. A driver picks the wrong
// reason or mistypes a vehicle; today the only fix is void + re-create,
// which adds a void to the record, loses the photos and gives the new
// violation a new time. This lets a company admin correct the record
// instead, append-only, with the original always recoverable.
//
// 🔴 THE SERVER DECIDES. Everything here decides whether to OFFER an
// affordance or how to LABEL a value. correct_violation_fields() re-checks
// every rule. A disabled button is a courtesy, never a control.

import { TOW_REASONS, type TowReasonCode } from './tow-reasons'

/** The marker. One word, used verbatim on every surface. */
export const CORRECTED_MARKER = 'Corrected'

/**
 * The label for notes that hold a create-form "Other" description after
 * the reason has been corrected away from Other. Verbatim from the
 * Dec 21 ruling — do not paraphrase it per surface.
 */
/**
 * The two list-card markers.
 *
 * 🔴 THEY EXIST BECAUSE "corrected · Corrected" SHIPPED. A violation
 * whose observed time AND details had both been corrected rendered the
 * observed-time marker ("· corrected", there since Dec 20) immediately
 * followed by this feature's marker ("· Corrected"), which reads as a
 * stutter rather than as two different facts. They ARE two different
 * facts -- observed_at_corrected_at means the time was corrected,
 * corrected_at means a field was -- and neither may stand in for the
 * other, so the fix is to name each one rather than drop either.
 *
 * CORRECTED_MARKER stays as the TICKET wording: a motorist reading a
 * tow ticket is being told the record was corrected, not which internal
 * column moved.
 */
export const TIME_CORRECTED_LABEL = 'Time corrected'
export const DETAILS_CORRECTED_LABEL = 'Details corrected'

export const ORIGINAL_OTHER_DESCRIPTION_LABEL =
  'Original description (reason corrected from Other)'

/** Minimum characters for an "Other" description. Mirrors the RPC. */
export const OTHER_DESCRIPTION_MIN_LENGTH = 10
/** Minimum characters for the CA's reason. Mirrors the RPC. */
export const CORRECTION_REASON_MIN_LENGTH = 5
/** Maximum for location and the vehicle fields. Mirrors the RPC. */
export const CORRECTION_VALUE_MAX_LENGTH = 120
/** Maximum for an appended note. Mirrors the RPC. */
export const CORRECTION_NOTE_MAX_LENGTH = 1000

// ── The correctable fields ──────────────────────────────────────────
// 🔴 plate, property, observed_at and photos are NOT here, by decision 4
// of the ruling: observed_at has its own CA correction and photos have
// add/hide. Widening this list is a ruling, not a refactor.
export const CORRECTABLE_FIELDS = [
  'violation_type',
  'location',
  'vehicle_make',
  'vehicle_model',
  'vehicle_color',
] as const
export type CorrectableField = typeof CORRECTABLE_FIELDS[number]

/** Every value `violation_corrections.field` can hold. */
export type CorrectionField = CorrectableField | 'notes_appended'

export const CORRECTION_FIELD_LABEL: Record<CorrectionField, string> = {
  violation_type: 'Reason',
  location: 'Location / space',
  vehicle_make: 'Make',
  vehicle_model: 'Model',
  vehicle_color: 'Color',
  notes_appended: 'Note added',
}

/** Names an unmapped field rather than rendering a bare token. */
export function correctionFieldLabel(field: string | null | undefined): string {
  if (!field) return 'Field'
  return CORRECTION_FIELD_LABEL[field as CorrectionField] ?? `Unrecognized field (${field})`
}

// ── Shapes ──────────────────────────────────────────────────────────

/** One row of the CA-only history, from get_violation_corrections. */
export type CorrectionRow = {
  id: number
  field: string
  old_value: string | null
  new_value: string
  other_description: string | null
  reason: string
  corrected_by: string
  corrected_at: string
}

/**
 * The reduced view, from violation_correction_public_view, projected into
 * the PM summary and the motorist ticket as `corrections_view`.
 *
 * 🔴 NO corrected_by AND NO reason, deliberately. The fact of a
 * correction and the value it replaced travel with the violation; who
 * corrected it and why stay with the company admin. If you find yourself
 * wanting those two fields on a manager or motorist surface, that is a
 * ruling to reopen, not a field to add.
 */
export type CorrectionsView = {
  corrections: Array<{
    id: number
    field: string
    old_value: string | null
    new_value: string
    corrected_at: string
  }>
  count: number
  other_description: string | null
  notes_is_original_other_description: boolean
}

export type CorrectableRow = {
  corrected_at?: string | null
  voided_at?: string | null
  tow_ticket_generated?: boolean | null
  violation_type?: string | null
  notes?: string | null
  corrections_view?: CorrectionsView | null
  // Step 5. The same fact as corrections_view's
  // notes_is_original_other_description, on the ROW — for the surfaces
  // that hold a violations row and have no route to the view: the
  // PRINTED tow ticket, built client-side, and the driver who prints it
  // at the scene and is correctly denied the correction history.
  notes_are_original_other_description?: boolean | null
}

// ── Marker ──────────────────────────────────────────────────────────

/**
 * Has this violation been corrected?
 *
 * 🔴 A FIELD READ, ON PURPOSE. violations.corrected_at exists so a list
 * card never joins against the history: audit-style reads stop silently
 * at 1,000 rows, so a join-based marker would stop appearing on the
 * OLDEST corrections first, which is backwards for a tamper marker.
 */
export function isCorrected(v: CorrectableRow | null | undefined): boolean {
  return !!v?.corrected_at
}

// ── Can this violation be corrected right now? ──────────────────────

/**
 * Mirrors canSetTowReference's shape, and the RPC's rules.
 *
 * 🔴 GATES ON tow_ticket_generated, NOT ON status. Measured across all
 * 275 production violations on 2026-12-21: 35 carry the flag but only 30
 * carry status === 'tow_ticket' — the other five have moved on to
 * 'resolved' or 'disputed', and none go the other way. The flag is set
 * once and never cleared; status is a lifecycle value that advances past
 * it. Gating on status would offer a correction on five genuinely towed
 * violations, and that set grows.
 */
export function canCorrectViolation(
  v: CorrectableRow | null | undefined,
): { ok: boolean; why: string } {
  if (!v) return { ok: false, why: 'No violation loaded.' }
  if (v.voided_at) {
    return { ok: false, why: 'This violation is voided, so it cannot be corrected.' }
  }
  if (v.tow_ticket_generated === true) {
    return {
      ok: false,
      why: 'A tow ticket was issued for this violation, so its details are fixed. Use the regenerate path if the ticket itself is wrong.',
    }
  }
  return { ok: true, why: '' }
}

// ── The "Other" description, resolved in ONE place ──────────────────

/**
 * Where does a violation's "Other" description live?
 *
 * 🔴 TWO PLACES, ONE RULE: "latest correction to Other, else notes."
 *   • A row CREATED as 'other' through the driver form keeps its
 *     description in `notes` — unchanged create-form behaviour.
 *   • A row CORRECTED to 'other' keeps it on the correction row, per the
 *     Dec 21 ruling that the description is stored on the correction and
 *     is NOT appended to notes.
 * Every surface calls this instead of picking one source and being wrong
 * half the time.
 */
/**
 * Does a TICKET surface show the Corrected marker?
 *
 * 🔴 THE TICKET READERS DO NOT PROJECT `corrected_at`. Measured
 * 2026-12-21 against both: get_violation_by_view_token returns 22 keys
 * under `violation` and get_pm_ticket_summary its own enumerated list,
 * and `corrected_at` is in neither — both project an EXPLICIT key list,
 * which is exactly how observed_at went missing from the motorist ticket
 * for a day. Reading `v.corrected_at` on those pages is reading
 * `undefined`: the marker compiles, renders nothing, and looks shipped.
 *
 * So on a ticket the marker comes from `corrections_view`, which step 4b
 * does project. The operator LISTS are the other way round — they select
 * columns and have corrected_at but no corrections_view — which is why
 * this is a separate function from isCorrected() rather than one
 * cleverly handling both.
 */
export function hasCorrectionsOnTicket(v: { corrections_view?: CorrectionsView | null }): boolean {
  return (v.corrections_view?.count ?? 0) > 0
}

export function resolveOtherDescription(
  v: CorrectableRow | null | undefined,
): string | null {
  if (!v) return null
  if (v.violation_type !== 'other') return null
  const fromCorrection = v.corrections_view?.other_description
  if (fromCorrection && fromCorrection.trim()) return fromCorrection
  const fromNotes = v.notes
  return fromNotes && fromNotes.trim() ? fromNotes : null
}

/**
 * Should `notes` be labelled as a stranded "Other" description?
 *
 * 🔴 THE SERVER ANSWERS THIS, and the answer needs two conditions, not
 * one: the ORIGINAL reason must have been 'other' (only a row created
 * that way ever put a description in notes) AND the reason must not be
 * 'other' now. "Was corrected away from Other at some point" is not
 * enough — a row created as fire_lane, corrected to Other and back, kept
 * its description on the correction row and never had one in notes, so
 * labelling its notes would relabel an ordinary note. The flag is
 * computed in violation_correction_public_view; this only reads it.
 */
export function notesAreStrandedOtherDescription(
  v: CorrectableRow | null | undefined,
): boolean {
  // 🔴 TWO SOURCES, ONE RULE, AND THIS IS THE ONLY PLACE THAT KNOWS
  // BOTH. The ticket READERS project the flag inside corrections_view
  // (step 4a); plain violations rows carry it as a column (step 5).
  // Which one a surface has depends on how it fetched the violation,
  // not on what it is showing, so every surface asks this function
  // instead of picking a source — and a surface that has neither gets
  // false, which renders a plain "Notes" label and never a wrong claim.
  return v?.corrections_view?.notes_is_original_other_description === true
    || v?.notes_are_original_other_description === true
}

/**
 * The label for the notes field: the Other-description label when the
 * text is stranded, plain "Notes" otherwise.
 *
 * Exists so the four print sites cannot re-derive the rule in template
 * strings, where a gate would have to parse HTML to check them.
 */
export function correctionNotesLabel(v: CorrectableRow | null | undefined): string {
  return notesAreStrandedOtherDescription(v) ? ORIGINAL_OTHER_DESCRIPTION_LABEL : 'Notes'
}

// ── Reason options for the correction picker ────────────────────────

/**
 * The 17 canonical codes, as {code, label}. The picker offers exactly
 * these, because there is NO per-company violation-type list: the list is
 * curated and not extensible per company by an explicit 2026-06-22
 * compliance decision (see app/lib/tow-reasons.ts). The GO's "the
 * company's own violation-type list" was wrong, and the Dec 21 ruling
 * settled it as the 17 standard codes.
 */
export function correctionReasonOptions(): Array<{ code: TowReasonCode; label: string }> {
  return TOW_REASONS.map(r => ({ code: r.code as TowReasonCode, label: r.label }))
}

// ── Refusals, in words ──────────────────────────────────────────────
// 🔴 EVERY KEY THE TWO RPCs CAN RETURN. A raw token on screen breaks the
// repo's "raw error never reaches the user" rule; an unmapped one falling
// through to a generic sentence makes a real refusal invisible, so the
// fallback NAMES the token. The COUNT of keys here is gated against the
// SQL in scripts/verify-violation-corrections.ts — the same discipline as
// the twenty observed-time keys.
export const CORRECTION_ERROR_COPY: Record<string, string> = {
  // shared by correct_violation_fields and get_violation_corrections
  unauthenticated:
    'Your session has expired. Sign in again and retry.',
  role_not_authorized:
    'Only a company admin can correct a violation.',
  not_found:
    'That violation could not be found.',
  property_not_authorized_for_ca:
    'That violation belongs to another company.',

  // correct_violation_fields only
  voided:
    'This violation is voided, so it cannot be corrected.',
  tow_ticket_exists:
    'A tow ticket was issued for this violation, so its details are fixed. If the ticket itself is wrong, void it and regenerate.',
  reason_required:
    `Say why you are correcting this — at least ${CORRECTION_REASON_MIN_LENGTH} characters. It is kept with the correction.`,
  nothing_to_correct:
    'Nothing was changed. Edit a field or add a note first.',
  no_change:
    'Those values are already what is on the record, so nothing was corrected.',
  empty_after_trim:
    'A field cannot be corrected to blank. Enter the corrected value, or leave the field alone.',
  value_too_long:
    `That value is too long — ${CORRECTION_VALUE_MAX_LENGTH} characters at most.`,
  note_too_long:
    `That note is too long — ${CORRECTION_NOTE_MAX_LENGTH} characters at most.`,
  invalid_violation_type:
    'That is not one of the standard violation reasons. Pick one from the list.',
  other_requires_description:
    `When the reason is "Other", describe it in at least ${OTHER_DESCRIPTION_MIN_LENGTH} characters. The description appears on the ticket.`,
  other_description_too_short:
    `That description is too short — at least ${OTHER_DESCRIPTION_MIN_LENGTH} characters. It appears on the ticket.`,
  description_without_other:
    'A description only applies when the reason is "Other".',
}

/** Never returns a bare token, and never hides one either. */
export function correctionErrorCopy(key: string | null | undefined): string {
  if (!key) return 'The correction could not be saved. Nothing on the violation was changed.'
  return (
    CORRECTION_ERROR_COPY[key] ??
    `The correction could not be saved (${key}). Nothing on the violation was changed.`
  )
}
