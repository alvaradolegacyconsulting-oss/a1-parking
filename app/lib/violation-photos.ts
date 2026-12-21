// ══════════════════════════════════════════════════════════════════════
// violation-photos — one definition of "visible", for every reader
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20: a company admin can HIDE a photo (reason
// required, reversible, storage object untouched). Nobody deletes.
//
// 🔴 A PHOTO IS VISIBLE IFF `removed_at IS NULL AND hidden_at IS NULL`.
// Two columns, two different facts:
//
//   removed_at — the PRE-CONFIRM DISCARD. The driver reviewing their own
//                draft threw a photo away before submitting. It was
//                never part of the record. Predates this change; zero
//                rows in production have ever used it.
//   hidden_at  — the POST-SUBMIT HIDE. A company admin hid a photo that
//                IS part of the record, with a reason, reversibly. The
//                CA still sees it.
//
// Before this file there were nine readers, each with its own inline
// `.filter(p => !p.removed_at)`. Nine copies of a predicate is nine
// chances for one of them to miss the new column and keep showing a
// photo a company admin hid — and the two that matter most, the
// property-manager summary and the public ticket link, are the two a
// TypeScript change cannot reach at all (they are SQL).
//
// So: the predicate lives here, the SELECT string lives here, and the
// gate asserts that no reader filters removed_at without also filtering
// hidden_at.

import { formatDateLong } from './format-time'

/**
 * The canonical embedded select for violation photos.
 *
 * 🔴 Use this rather than spelling the columns out. A reader that names
 * its own column list is a reader that will not pick up the next column,
 * which is how `hidden_at` came to need this file in the first place.
 */
export const VIOLATION_PHOTO_SELECT =
  'photo_rows:violation_photos(id, photo_url, created_at, removed_at, hidden_at, hidden_by, hidden_reason, added_after_submit, added_by_name, added_by_email)'

export const VIOLATION_VIDEO_SELECT =
  'video_rows:violation_videos(id, video_url, removed_at)'

export type PhotoRow = {
  id: number
  photo_url: string
  created_at?: string | null
  removed_at?: string | null
  hidden_at?: string | null
  hidden_by?: string | null
  hidden_reason?: string | null
  added_after_submit?: boolean | null
  added_by_name?: string | null
  added_by_email?: string | null
}

export type VideoRow = {
  id: number
  video_url: string
  removed_at?: string | null
}

/** Visible to everyone who can see the violation at all. */
export function isPhotoVisible(p: PhotoRow): boolean {
  return !p.removed_at && !p.hidden_at
}

/**
 * Hidden by a company admin — excluded from every view EXCEPT the CA's,
 * where it renders greyed with its reason and an Unhide button.
 *
 * Note this is NOT `!isPhotoVisible`: a pre-confirm discard is invisible
 * to the CA too, and offering Unhide on one would promise an action the
 * RPC refuses (`discarded_not_hidden`).
 */
export function isPhotoHidden(p: PhotoRow): boolean {
  return !!p.hidden_at && !p.removed_at
}

/**
 * The shape every reader needs, built from ONE filtered pass so the
 * parallel arrays cannot drift.
 *
 * `photos` and `photo_ids` keep the string[]/number[] shapes the
 * existing renders and ViolationReviewScreen already expect;
 * `photo_meta[i]` is the full row for `photos[i]`, for the provenance
 * marker. `hidden` is empty for every viewer but the CA, which is the
 * only one that asks for it.
 */
export function flattenPhotos(rows: PhotoRow[] | null | undefined) {
  const all = rows ?? []
  const visible = all.filter(isPhotoVisible)
  return {
    photos: visible.map(p => p.photo_url),
    photo_ids: visible.map(p => p.id),
    photo_meta: visible,
    hidden: all.filter(isPhotoHidden),
  }
}

export function flattenVideos(rows: VideoRow[] | null | undefined) {
  const active = (rows ?? []).filter(v => !v.removed_at)
  return { video_url: active[0]?.video_url ?? null, video_id: active[0]?.id ?? null }
}

/**
 * "Added later by Marco Reyes on Dec 20, 2026", or null for an original.
 *
 * Shown on EVERY view including the public storage-facility link — a
 * photo attached after the fact is a different kind of evidence from one
 * taken at the scene, and the reader is entitled to know which it is.
 *
 * Falls back to "Added later" with no attribution when the name was not
 * recorded, rather than inventing one. No email ever appears here: this
 * string renders on a page handed to the vehicle's owner.
 */
export function addedLaterLabel(p: PhotoRow): string | null {
  if (!p.added_after_submit) return null
  const who = (p.added_by_name ?? '').trim()
  const when = p.created_at ? formatDateLong(p.created_at) : null
  if (who && when) return `Added later by ${who} on ${when}`
  if (who) return `Added later by ${who}`
  if (when) return `Added later on ${when}`
  return 'Added later'
}

/**
 * "Hidden: Wrong photo attached · ca@example.com · Dec 20, 2026" — for
 * the CA's view only, where the photo renders greyed out.
 */
export function hiddenLabel(p: PhotoRow): string | null {
  if (!p.hidden_at) return null
  const parts = [
    `Hidden: ${(p.hidden_reason ?? '').trim() || 'no reason recorded'}`,
    (p.hidden_by ?? '').trim(),
    formatDateLong(p.hidden_at),
  ].filter(Boolean)
  return parts.join(' · ')
}

/**
 * Can the issuing driver still add a photo to this violation?
 *
 * The form's copy of add_violation_photo's window. The RPC is the
 * boundary; this only decides whether to offer the button, so that a
 * driver is not shown an action the server will refuse.
 *
 * 🔴 Measured from the RECORDED time, never the observed time. The
 * driver sets the observed time, so keying the window on it would let a
 * driver extend their own window by backdating the observation.
 */
export const PHOTO_ADD_DRIVER_WINDOW_HOURS = 24

export function driverCanStillAddPhoto(
  recordedAt: string | null | undefined,
  voidedAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (voidedAt) return false
  if (!recordedAt) return false
  const t = new Date(recordedAt).getTime()
  if (isNaN(t)) return false
  return now.getTime() <= t + PHOTO_ADD_DRIVER_WINDOW_HOURS * 3600_000
}

/** User-facing copy for the photo RPCs' error keys. */
export const PHOTO_ERROR_COPY: Record<string, string> = {
  voided:                             'This violation has been voided. Photos cannot be changed.',
  driver_window_closed:               `Photos can be added for ${PHOTO_ADD_DRIVER_WINDOW_HOURS} hours after a violation is recorded. Ask your company admin to add this one.`,
  not_the_issuing_driver:             'Only the driver who issued this violation can add photos to it. Ask your company admin.',
  issuing_driver_unknown:             'This violation does not record who issued it, so photos cannot be added by a driver. Ask your company admin.',
  driver_record_not_found:            'Your driver record could not be found. Contact your company admin.',
  property_not_authorized_for_driver: 'That property is not in your assignment list.',
  property_not_authorized_for_ca:     'That violation is not at your company.',
  role_not_authorized:                'Your account does not have permission for this action.',
  reason_required:                    'A reason is required to hide a photo.',
  already_hidden:                     'That photo is already hidden.',
  not_hidden:                         'That photo is not hidden.',
  discarded_not_hidden:               'That photo was discarded by the driver before the violation was submitted. It was never part of the record and cannot be restored here.',
  photo_url_required:                 'The upload did not return a file location. Try attaching the photo again.',
  not_found:                          'That photo could not be found.',
  unauthenticated:                    'Your session has expired. Sign in again.',
}

export const PHOTO_ERROR_FALLBACK =
  'That did not work. The photo and the violation are both unchanged.'

export function photoErrorCopy(key: string | null | undefined): string {
  if (!key) return PHOTO_ERROR_FALLBACK
  return PHOTO_ERROR_COPY[key] ?? PHOTO_ERROR_FALLBACK
}
