// ══════════════════════════════════════════════════════════════════════
// observed-time — the 24-hour observation window, client side
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20: the driver may state when they observed the
// violation, up to 24 hours before submitting, never in the future.
// A company admin may correct it afterwards within 7 days of the
// recorded time, with a reason.
//
// 🔴 THIS FILE IS NOT THE ENFORCEMENT. The rule is enforced server-side
// in set_violation_observed_at / correct_violation_observed_at and, for
// direct writes, by violations_observed_at_guard. What lives here is the
// form's own copy of the same numbers, so the picker cannot offer a
// value the server will refuse. The two must agree, and
// verify:observedtime asserts that they do by reading the constants
// below and the SQL side in one run.
//
// ── TIME ZONE, DELIBERATELY NOT PINNED HERE ─────────────────────────
// Every DISPLAY in this app is pinned to PROPERTY_TIME_ZONE
// (America/Chicago) through app/lib/format-time.ts, because a tow
// record that reads differently depending on who opens it is an
// evidentiary problem.
//
// An <input type="datetime-local"> is the opposite case: it shows and
// accepts the time on the device the driver is holding. Pinning it to
// Central for a driver whose phone is on Mountain would show them a
// time their own phone disagrees with, which is a worse error than the
// one being avoided. So the picker speaks the browser's local time and
// everything is converted to an absolute instant on the way out. The
// window check is on instants, so nothing about the zone widens it.

/** How far back the driver may reach. Mirrors c_lookback in SQL. */
export const OBSERVED_LOOKBACK_HOURS = 24

/**
 * Clock-skew allowance for "never in the future". Mirrors c_skew in
 * SQL. The picker itself does NOT offer future minutes — this only
 * keeps a fast device clock from having its honest "now" refused.
 */
export const OBSERVED_SKEW_MINUTES = 5

/** How far back a company admin may correct to, from the recorded time. */
export const CORRECTION_LOOKBACK_DAYS = 7

/**
 * Date → the value an <input type="datetime-local"> expects, in the
 * BROWSER's local zone: "2026-12-20T14:14".
 *
 * 🔴 Not toISOString().slice(0,16) — that is UTC, and would show a
 * Houston driver a time six hours off their own phone.
 */
export function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
         `T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * The value from an <input type="datetime-local"> → a Date, or null if
 * the field is empty or unparseable. A bare "YYYY-MM-DDTHH:mm" is
 * parsed as LOCAL time by the Date constructor, which is what the
 * picker meant.
 */
export function fromLocalInputValue(v: string): Date | null {
  if (!v) return null
  const d = new Date(v)
  return isNaN(d.getTime()) ? null : d
}

/**
 * min / max for the picker, as local input values. `max` is the moment
 * the form is rendered, so the driver cannot pick a future minute at
 * all rather than being told off after the fact.
 */
export function observedWindow(now: Date = new Date()): { min: string; max: string } {
  const min = new Date(now.getTime() - OBSERVED_LOOKBACK_HOURS * 3600_000)
  return { min: toLocalInputValue(min), max: toLocalInputValue(now) }
}

export type ObservedProblem = 'observed_at_in_future' | 'observed_at_too_old'

/**
 * The same two comparisons the server makes, so the form can refuse
 * before a round trip. Returns null when the value is acceptable.
 *
 * `recordedAt` is the violation's recorded time. At create time the row
 * does not exist yet, so the caller passes `now` — which is what the
 * server does too (COALESCE(NEW.created_at, now())).
 */
export function checkObservedWindow(
  observed: Date,
  recordedAt: Date = new Date(),
  now: Date = new Date(),
): ObservedProblem | null {
  if (observed.getTime() > now.getTime() + OBSERVED_SKEW_MINUTES * 60_000) {
    return 'observed_at_in_future'
  }
  if (observed.getTime() < recordedAt.getTime() - OBSERVED_LOOKBACK_HOURS * 3600_000) {
    return 'observed_at_too_old'
  }
  return null
}

/**
 * User-facing copy for every error key the observed-time RPCs can
 * return. A raw server string never reaches the user
 * (feedback_raw_error_never_reaches_user), and an unmapped key falls
 * back to the generic line rather than printing the key itself.
 */
export const OBSERVED_ERROR_COPY: Record<string, string> = {
  observed_at_required:               'Pick the time you saw the vehicle.',
  observed_at_in_future:              'That time is in the future. Check the date and time on this device.',
  observed_at_too_old:                `The observed time can be at most ${OBSERVED_LOOKBACK_HOURS} hours before you submit. Your company admin can correct an older time.`,
  observed_at_before_window:          `A correction can reach back at most ${CORRECTION_LOOKBACK_DAYS} days from when the violation was recorded.`,
  observed_at_after_recorded:         'The observed time cannot be after the violation was recorded.',
  already_submitted:                  'This violation has been submitted, so the observed time is locked. Your company admin can correct it.',
  voided:                             'This violation has been voided. Its times cannot be changed.',
  reason_required:                    'A reason is required to correct the observed time.',
  not_found:                          "That violation could not be found.",
  role_not_authorized:                'Only a company admin can correct the observed time.',
  property_not_authorized_for_ca:     'That violation is not at your company.',
  property_not_authorized_for_driver: 'That property is not in your assignment list.',
  driver_no_properties_assigned:      'Contact your company admin to be assigned to at least one property.',
  unauthenticated:                    'Your session has expired. Sign in again.',
  // 🔴 ADDED 2026-12-21. These six keys were reachable from the RPCs and
  // had no copy, so every one of them printed OBSERVED_ERROR_FALLBACK —
  // a dead end that names no cause and suggests no next step. A driver
  // hit `issuing_driver_unknown` in production and was told only that
  // "the observed time could not be saved", which is true of all six and
  // useful for none. Each line says what happened and who can fix it;
  // none of them grants permission or blames the person reading it.
  already_set:                        'The observed time for this violation has already been saved. Your company admin can correct it.',
  stamp_window_closed:                'Too much time has passed since this violation was created for the observed time to be set here. Your company admin can correct it.',
  driver_record_not_found:            'Your driver profile could not be found, so the observed time was not saved. Contact your company admin.',
  issuing_driver_unknown:             'We could not confirm which driver issued this violation, so the observed time was not saved. Your company admin can correct it.',
  not_the_issuing_driver:             'The observed time can only be set by the driver who issued this violation. Your company admin can correct it.',
  no_change:                          'That is already the saved observed time, so there is nothing to correct.',
}

export const OBSERVED_ERROR_FALLBACK =
  "The observed time could not be saved. The violation itself was not affected."

export function observedErrorCopy(key: string | null | undefined): string {
  if (!key) return OBSERVED_ERROR_FALLBACK
  return OBSERVED_ERROR_COPY[key] ?? OBSERVED_ERROR_FALLBACK
}
