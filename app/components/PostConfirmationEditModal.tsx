'use client'
import React, { useState, useEffect } from 'react'
import { supabase } from '../supabase'
import MediaRemovalDialog, { RemoverRole } from './MediaRemovalDialog'
import PhotoHideDialog from './PhotoHideDialog'
import AddViolationPhotoButton from './AddViolationPhotoButton'
import ViolationVoidDialog from './ViolationVoidDialog'
import { displayTowReason } from '../lib/tow-reasons'
import ViolationCorrectionPanel from './ViolationCorrectionPanel'
import { formatTimestamp } from '../lib/format-time'
import { VIOLATION_PHOTO_SELECT, VIOLATION_VIDEO_SELECT, type PhotoRow, isPhotoVisible, isPhotoHidden, addedLaterLabel, hiddenLabel, photoErrorCopy } from '../lib/violation-photos'

// B13/B18 Commit C2 — post-confirmation edit modal.
// Reused by manager + CA portals. Opens with a known violationId,
// re-queries the violation on open + after each removal so the photo
// grid + video chip always reflect current active media.
//
// Photo/video removal only — NO field edits in scope. Metadata is
// strictly read-only display.
//
// X click on a photo / video opens MediaRemovalDialog (sibling
// overlay at higher zIndex). On its onRemoved callback, this modal
// re-queries the violation and re-renders without the removed media.
//
// Role-agnostic: callers pass userRole=manager | company_admin |
// admin. MediaRemovalDialog encapsulates the role→audit-action
// mapping. RLS enforces who's actually allowed to write.

type EditableRole = Extract<RemoverRole, 'manager' | 'company_admin' | 'admin'>

type ModalViolation = {
  id: number
  plate: string | null
  violation_type: string | null
  property: string | null
  location: string | null
  notes: string | null
  driver_name: string | null
  vehicle_color: string | null
  vehicle_make: string | null
  vehicle_model: string | null
  created_at: string | null
  observed_at: string | null
  observed_at_corrected_at: string | null
  // B175 — when populated, the violation is voided; this modal refuses
  // media edits on voided violations (the row is treated as not-in-
  // effect; further edits would mislead the audit trail).
  voided_at: string | null
  // Part B. corrected_at is the marker (a field read, never a join);
  // tow_ticket_generated is what the correction block keys on -- the FLAG,
  // not status, because 5 of 35 towed violations have advanced past
  // status='tow_ticket'.
  corrected_at: string | null
  tow_ticket_generated: boolean | null
  photos: Array<{ id: number; url: string }>
  video: { id: number; url: string } | null
}

type Props = {
  open: boolean
  violationId: number | null
  userRole: EditableRole
  userEmail: string
  onClose: () => void
  /** Open the correction form straight away. Set by the CA card's
   *  "Correct violation" button, which exists because the panel was
   *  otherwise reachable only through "Manage Media" — a CA correcting
   *  a reason had no cause to guess it was behind a media button. */
  openCorrectionPanel?: boolean
}

const card: React.CSSProperties = {
  background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: '8px',
  padding: '12px', marginBottom: '12px',
}
const fieldLabel: React.CSSProperties = {
  color: '#555', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em',
  margin: '0 0 2px',
}
const fieldVal: React.CSSProperties = {
  color: 'white', fontSize: '12px', margin: 0, lineHeight: '1.5',
}

export default function PostConfirmationEditModal({
  open, violationId, userRole, userEmail, onClose, openCorrectionPanel,
}: Props) {
  const [loading, setLoading] = useState(true)
  const [violation, setViolation] = useState<ModalViolation | null>(null)
  const [removalTarget, setRemovalTarget] = useState<null | {
    mediaType: 'photo' | 'video'
    mediaId: number
    mediaUrl: string
  }>(null)
  // B175 — void dialog state. Opens when the user clicks "Void
  // violation". On success, refetch + close the entire modal so the
  // parent's list picks up the now-voided row.
  const [showVoidDialog, setShowVoidDialog] = useState(false)
  const [hideTarget, setHideTarget] = useState<PhotoRow | null>(null)

  // Part B. One guard, named, used at its render site below — see the
  // comment there for why it lives in the component, not on the call site.
  const canCorrect = userRole === 'company_admin' || userRole === 'admin'

  useEffect(() => {
    if (open && violationId != null) {
      void load(violationId)
    } else {
      setViolation(null)
      setRemovalTarget(null)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, violationId])

  async function load(id: number) {
    setLoading(true)
    const { data, error } = await supabase.from('violations')
      .select(`id, plate, violation_type, property, location, notes, driver_name, vehicle_color, vehicle_make, vehicle_model, created_at, observed_at, observed_at_corrected_at, voided_at, corrected_at, tow_ticket_generated, ${VIOLATION_PHOTO_SELECT}, ${VIOLATION_VIDEO_SELECT}`)
      .eq('id', id)
      .single()
    setLoading(false)
    if (error || !data) {
      console.error('[PostConfirmationEditModal load] failed:', error?.message)
      setViolation(null)
      return
    }
    const activePhotos = ((data.photo_rows as PhotoRow[] | null) || [])
      .filter(isPhotoVisible)
    const activeVideos = ((data.video_rows as { id: number; video_url: string; removed_at: string | null }[] | null) || [])
      .filter(v => !v.removed_at)
    setViolation({
      id: data.id,
      plate: data.plate,
      violation_type: data.violation_type,
      property: data.property,
      location: data.location,
      notes: data.notes,
      driver_name: data.driver_name,
      vehicle_color: data.vehicle_color,
      vehicle_make: data.vehicle_make,
      vehicle_model: data.vehicle_model,
      created_at: data.created_at,
      observed_at: data.observed_at ?? null,
      observed_at_corrected_at: data.observed_at_corrected_at ?? null,
      voided_at: (data as { voided_at?: string | null }).voided_at ?? null,
      corrected_at: (data as { corrected_at?: string | null }).corrected_at ?? null,
      tow_ticket_generated:
        (data as { tow_ticket_generated?: boolean | null }).tow_ticket_generated ?? null,
      photos: activePhotos.map(p => ({ id: p.id, url: p.photo_url })),
      video: activeVideos[0]
        ? { id: activeVideos[0].id, url: activeVideos[0].video_url }
        : null,
    })
  }

  if (!open) return null

  // B175 — refuse media edits on a voided violation. The row is
  // treated as not-in-effect everywhere it surfaces; further media
  // edits would mislead the audit trail.
  if (violation && violation.voided_at) {
    return (
      <div style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 900, padding: 16,
      }}>
        <div style={{
          background: '#0f1117', border: '2px solid #b71c1c', borderRadius: 10,
          padding: 24, maxWidth: 460, width: '100%', boxSizing: 'border-box',
          fontFamily: 'Arial, sans-serif', textAlign: 'center',
        }}>
          <div style={{ fontSize: 36, marginBottom: 10 }}>🚫</div>
          <h2 style={{ color: '#f44336', fontSize: 16, fontWeight: 'bold', margin: '0 0 10px' }}>
            This violation has been voided
          </h2>
          <p style={{ color: '#aaa', fontSize: 12, lineHeight: 1.5, margin: '0 0 18px' }}>
            Media edits are not permitted on voided violations. The row stays as
            audit evidence; further changes would mislead the trail.
          </p>
          <button onClick={onClose} style={{
            padding: '10px 24px', background: '#1e2535', color: '#aaa',
            fontSize: 13, fontWeight: 'bold', border: '1px solid #3a4055',
            borderRadius: 8, cursor: 'pointer', fontFamily: 'Arial',
          }}>
            Close
          </button>
        </div>
      </div>
    )
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
      <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: '12px', padding: '20px', maxWidth: '520px', width: '100%', maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <p style={{ color: '#C9A227', fontWeight: 'bold', fontSize: '14px', textTransform: 'uppercase', letterSpacing: '0.06em', margin: 0 }}>
            Manage Media
          </p>
          <button onClick={onClose} aria-label="Close"
            style={{ background: 'none', border: 'none', color: '#aaa', fontSize: '18px', cursor: 'pointer', padding: '0 4px', lineHeight: 1 }}>
            ✕
          </button>
        </div>

        {loading && (
          <p style={{ color: '#888', textAlign: 'center', padding: '40px 0', fontSize: '13px', margin: 0 }}>Loading…</p>
        )}

        {!loading && !violation && (
          <p style={{ color: '#f44336', textAlign: 'center', padding: '20px 0', fontSize: '13px', margin: 0 }}>
            Could not load violation. Close and try again.
          </p>
        )}

        {!loading && violation && (
          <>
            <div style={card}>
              <p style={{ color: '#555', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 4px' }}>License Plate</p>
              <p style={{ color: '#C9A227', fontFamily: 'Courier New', fontSize: '20px', fontWeight: 'bold', letterSpacing: '0.12em', margin: '0 0 12px' }}>
                {violation.plate || '—'}
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <p style={fieldLabel}>Type</p>
                  <p style={fieldVal}>{displayTowReason(violation.violation_type)}</p>
                </div>
                <div>
                  <p style={fieldLabel}>Property</p>
                  <p style={fieldVal}>{violation.property || '—'}</p>
                </div>
                <div style={{ gridColumn: 'span 2' }}>
                  <p style={fieldLabel}>Location</p>
                  <p style={fieldVal}>{violation.location || '—'}</p>
                </div>
                {violation.notes && (
                  <div style={{ gridColumn: 'span 2' }}>
                    <p style={fieldLabel}>Notes</p>
                    <p style={fieldVal}>{violation.notes}</p>
                  </div>
                )}
                {(violation.vehicle_color || violation.vehicle_make || violation.vehicle_model) && (
                  <div style={{ gridColumn: 'span 2' }}>
                    <p style={fieldLabel}>Vehicle</p>
                    <p style={fieldVal}>🚗 {[violation.vehicle_color, violation.vehicle_make, violation.vehicle_model].filter(Boolean).join(' ')}</p>
                  </div>
                )}
                <div>
                  <p style={fieldLabel}>Submitted By</p>
                  <p style={fieldVal}>{violation.driver_name || '—'}</p>
                </div>
                <div>
                  {/* 🔴 NO CORRECTED MARKER HERE. It used to sit beside the
                      RECORDED time, where it read as "the recorded time was
                      corrected" -- a different and false claim, and one the
                      Observed line right below makes for real. The fact that
                      fields were corrected belongs with the fields, and the
                      correction panel's header carries it, beside the count
                      and the list of what actually changed. */}
                  <p style={fieldLabel}>Recorded</p>
                  <p style={fieldVal}>{formatTimestamp(violation.created_at)}</p>
                </div>
                <div>
                  <p style={fieldLabel}>Observed</p>
                  <p style={{ ...fieldVal, color: violation.observed_at ? '#fbbf24' : undefined }}>
                    {violation.observed_at ? formatTimestamp(violation.observed_at) : 'not captured'}
                    {violation.observed_at_corrected_at && (
                      <span style={{ color: '#888', fontWeight: 'normal' }}> · corrected</span>
                    )}
                  </p>
                </div>
              </div>
            </div>

            {/* ── Part B: corrections ──────────────────────────────
                🔴 THE GATE IS HERE, INSIDE THE COMPONENT, not on the call
                site -- Jose's Dec 21 ruling. Today this modal is mounted
                once, in app/company_admin/page.tsx, but EditableRole
                admits 'manager' and 'admin', and app/manager/page.tsx
                carries a B182 note explaining PMs were deliberately
                denied authority over evidence. A gate on the call site
                would let a future manager mount inherit correction
                authority in silence.

                'admin' is included because it is the super-admin and
                correct_violation_fields() accepts it; the audit row
                carries the acting email either way (B33). */}
            {canCorrect && (
              <ViolationCorrectionPanel
                key={violation.id}
                initialOpen={openCorrectionPanel === true}
                violationId={violation.id}
                current={{
                  violation_type: violation.violation_type,
                  location: violation.location,
                  vehicle_make: violation.vehicle_make,
                  vehicle_model: violation.vehicle_model,
                  vehicle_color: violation.vehicle_color,
                  notes: violation.notes,
                  corrected_at: violation.corrected_at,
                  voided_at: violation.voided_at,
                  tow_ticket_generated: violation.tow_ticket_generated,
                }}
                onCorrected={() => { void load(violation.id) }}
              />
            )}

            <p style={{ color: '#555', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 6px' }}>
              Photos {violation.photos.length > 0 ? `(${violation.photos.length})` : ''}
            </p>
            {violation.photos.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', marginBottom: '12px' }}>
                {violation.photos.map((p) => (
                  <span key={p.id} style={{ position: 'relative', display: 'block' }}>
                    <img src={p.url} alt={`evidence ${p.id}`}
                      style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: '6px', border: '1px solid #2a2f3d', cursor: 'zoom-in', display: 'block' }}
                      onClick={() => window.open(p.url, '_blank')}
                      onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
                    {/* 🔴 WAS a red ✕ writing removed_at, available to
                        driver, manager, CA and admin alike — on a
                        CONFIRMED violation. That is a delete after
                        submission, which Jose's 2026-12-20 ruling closes:
                        nobody deletes, the company admin hides with a
                        reason, and it stays on file.

                        A driver or manager now gets no control here at
                        all. The removal path is NOT merely hidden from
                        them — removed_at is the driver's PRE-CONFIRM
                        discard, and this modal only ever opens on
                        confirmed violations, so there was never a
                        legitimate use for it on this screen. */}
                    {(userRole === 'company_admin' || userRole === 'admin') && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setHideTarget({ id: p.id, photo_url: p.url }) }}
                        aria-label="Hide photo"
                        title="Hide this photo"
                        style={{ position: 'absolute', top: '4px', right: '4px', width: '22px', height: '22px', background: 'rgba(15,17,23,0.85)', border: '1px solid #3a4055', borderRadius: '50%', color: '#C9A227', cursor: 'pointer', fontSize: '11px', padding: 0, lineHeight: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        🚫
                      </button>
                    )}
                  </span>
                ))}
              </div>
            ) : (
              <p style={{ color: '#555', fontSize: '11px', textAlign: 'center', padding: '14px', fontStyle: 'italic', background: '#0f1117', border: '1px dashed #2a2f3d', borderRadius: '8px', margin: '0 0 12px' }}>
                No active photos.
              </p>
            )}

            <p style={{ color: '#555', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em', margin: '0 0 6px' }}>Video</p>
            {violation.video ? (
              <div style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: '8px', padding: '10px 12px', marginBottom: '12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <p style={{ color: 'white', fontSize: '12px', margin: 0, flex: 1, wordBreak: 'break-word' }}>
                  🎥 <a href={violation.video.url} target="_blank" rel="noopener noreferrer" style={{ color: '#C9A227', textDecoration: 'underline' }}>Play video</a>
                </p>
                <button
                  onClick={() => setRemovalTarget({ mediaType: 'video', mediaId: violation.video!.id, mediaUrl: violation.video!.url })}
                  aria-label="Remove video"
                  style={{ background: 'none', border: 'none', color: '#f44336', cursor: 'pointer', fontSize: '14px', padding: '0 4px', lineHeight: 1 }}>
                  ✕
                </button>
              </div>
            ) : (
              <p style={{ color: '#555', fontSize: '11px', textAlign: 'center', padding: '14px', fontStyle: 'italic', background: '#0f1117', border: '1px dashed #2a2f3d', borderRadius: '8px', margin: '0 0 12px' }}>
                No active video.
              </p>
            )}

            {/* B175 — Void Violation button. Render gate (Jose amendment
                2026-06-11): company_admin + admin ONLY. Manager EXCLUDED
                (managers retain media-removal authority on confirmed
                violations via this same modal — asymmetry consciously
                accepted; void is a company-level correction action). The
                void_violation RPC's server-side role gate is the backstop:
                even if a manager bypassed this render guard, the RPC
                refuses with `role_not_authorized`. */}
            {(userRole === 'company_admin' || userRole === 'admin') && (
              <button onClick={() => setShowVoidDialog(true)}
                style={{ width: '100%', padding: '12px', background: '#1e2535', color: '#f44336', fontSize: '13px', fontWeight: 'bold', border: '1px solid #b71c1c', borderRadius: '8px', cursor: 'pointer', fontFamily: 'Arial', marginBottom: '8px' }}>
                🚫 Void this violation
              </button>
            )}
            {/* Add a photo. The RPC decides who may: the issuing driver
                within 24 hours of the recorded time, a company admin at
                any time. Offered to every role that opens this modal
                precisely so the refusal comes from the server with a
                reason, rather than from a render guard with silence. */}
            {violation && !violation.voided_at && (
              <AddViolationPhotoButton violationId={violation.id} onAdded={() => void load(violation.id)} />
            )}
            <button onClick={onClose}
              style={{ width: '100%', padding: '12px', background: '#1e2535', color: '#aaa', fontSize: '13px', fontWeight: 'bold', border: '1px solid #3a4055', borderRadius: '8px', cursor: 'pointer', fontFamily: 'Arial' }}>
              Close
            </button>
          </>
        )}

        {showVoidDialog && violation && (
          <ViolationVoidDialog
            open={true}
            violationId={violation.id}
            plate={violation.plate || ''}
            property={violation.property}
            violationType={violation.violation_type}
            userEmail={userEmail}
            onCancel={() => setShowVoidDialog(false)}
            onVoided={() => {
              // Void succeeded server-side. Close the void dialog, then
              // close this modal — the parent portal's list will refresh
              // and re-render the row as voided per Q4 (visible+marked
              // for manager/admin, hidden for resident, filtered out for
              // analytics). Alternative: refetch in-place via load() so
              // the refusal-UI guard (line 126) renders; chose to close
              // for cleaner UX (user just initiated a permanent action).
              setShowVoidDialog(false)
              onClose()
            }}
          />
        )}

        {hideTarget && violation && (
          <PhotoHideDialog
            open={true}
            photo={hideTarget}
            violationId={violation.id}
            userEmail={userEmail}
            onCancel={() => setHideTarget(null)}
            onHidden={() => { setHideTarget(null); void load(violation.id) }}
          />
        )}

        {removalTarget && violation && (
          <MediaRemovalDialog
            open={true}
            mediaType={removalTarget.mediaType}
            mediaUrl={removalTarget.mediaUrl}
            thumbnailUrl={removalTarget.mediaType === 'photo' ? removalTarget.mediaUrl : null}
            violationId={violation.id}
            mediaId={removalTarget.mediaId}
            userRole={userRole}
            userEmail={userEmail}
            onCancel={() => setRemovalTarget(null)}
            onRemoved={() => {
              const target = removalTarget
              setRemovalTarget(null)
              // Refetch the parent modal's violation so the grid drops the removed media.
              void load(violation.id)
              // Reference target to satisfy lint without altering behavior.
              void target
            }}
          />
        )}
      </div>
    </div>
  )
}
