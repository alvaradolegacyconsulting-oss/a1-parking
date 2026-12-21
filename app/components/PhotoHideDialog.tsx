'use client'
import React, { useState } from 'react'
import { supabase } from '../supabase'
import { type PhotoRow, photoErrorCopy, addedLaterLabel } from '../lib/violation-photos'

// ══════════════════════════════════════════════════════════════════════
// Hide a photo — company admin only, reason required
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20: nobody deletes. A company admin can hide a
// photo, with a required reason; it stays on file and is logged. The
// main case is a driver attaching the wrong photo.
//
// Sibling to MediaRemovalDialog in shape and deliberately NOT a reuse of
// it. That dialog writes removed_at — the driver's pre-confirm discard
// of a photo that was never part of the record. This one writes
// hidden_at through hide_violation_photo: reversible, CA-only, and the
// photo stays visible to the CA. Same gesture, different fact, so a
// different dialog and a different word on the button.
//
// The reason list is MediaRemovalDialog's, because those are the real
// reasons and "Wrong photo attached" is the one this feature exists for.

const REASON_OPTIONS = [
  'Wrong photo attached',
  'Wrong vehicle',
  'Does not show the violation',
  'Offensive or personal content',
  'Other',
] as const
type Reason = typeof REASON_OPTIONS[number]

const OTHER_MIN = 5

type Props = {
  open: boolean
  photo: PhotoRow | null
  violationId: number
  userEmail: string
  onCancel: () => void
  onHidden: () => void
}

export default function PhotoHideDialog({
  open, photo, violationId, userEmail, onCancel, onHidden,
}: Props) {
  const [reason, setReason] = useState<Reason | ''>('')
  const [otherText, setOtherText] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  if (!open || !photo) return null

  const trimmedOther = otherText.trim()
  const otherValid = reason !== 'Other' || trimmedOther.length >= OTHER_MIN
  const canHide = reason !== '' && otherValid && !busy && userEmail.trim() !== ''

  const blockedBecause: string | null =
    userEmail.trim() === '' ? 'Your account could not be identified. Reload and try again.'
    : reason === '' ? 'Choose a reason.'
    : !otherValid ? `Describe the reason in at least ${OTHER_MIN} characters.`
    : null

  async function handleHide() {
    if (!canHide || !photo) return
    setBusy(true)
    setProblem(null)
    const finalReason = reason === 'Other' ? trimmedOther : reason
    const res = await supabase.rpc('hide_violation_photo', {
      p_photo_id: photo.id,
      p_reason: finalReason,
    })
    const errKey = (res.data as { error?: string } | null)?.error ?? null
    if (res.error || errKey) {
      console.error('[PhotoHideDialog] hide refused', {
        photo_id: photo.id, violationId,
        data_error: errKey, rpc_error: res.error ?? null,
      })
      setProblem(photoErrorCopy(errKey))
      setBusy(false)
      return
    }
    setBusy(false)
    setReason('')
    setOtherText('')
    onHidden()
  }

  const added = addedLaterLabel(photo)

  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-label="Hide photo">
      <div style={card}>
        <h3 style={{ margin: '0 0 4px', fontSize: 16, color: '#eee' }}>Hide this photo</h3>
        <p style={{ margin: '0 0 12px', fontSize: 12, color: '#888' }}>
          It stays on file and you will still see it here. The driver, the property
          manager and the public ticket link will not.
        </p>

        <img src={photo.photo_url} alt="" style={preview} />
        {added && <p style={{ color: '#888', fontSize: 10, margin: '4px 0 0' }}>{added}</p>}

        <label style={label}>Reason (required)</label>
        <select value={reason} onChange={e => setReason(e.target.value as Reason)} style={input}>
          <option value="">Choose a reason…</option>
          {REASON_OPTIONS.map(r => <option key={r} value={r}>{r}</option>)}
        </select>

        {reason === 'Other' && (
          <textarea
            value={otherText}
            onChange={e => setOtherText(e.target.value)}
            rows={3}
            placeholder="Describe the reason"
            style={{ ...input, marginTop: 8, resize: 'vertical' }}
          />
        )}

        <p style={hint}>Recorded against your account ({userEmail}).</p>

        {problem && <p style={{ color: '#f44336', fontSize: 12, margin: '8px 0 0' }}>{problem}</p>}
        {blockedBecause && <p style={{ color: '#888', fontSize: 11, margin: '10px 0 0' }}>{blockedBecause}</p>}

        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button onClick={onCancel} disabled={busy} style={btnGhost}>Cancel</button>
          <button onClick={handleHide} disabled={!canHide} style={canHide ? btnPrimary : btnDisabled}>
            {busy ? 'Hiding…' : 'Hide photo'}
          </button>
        </div>
      </div>
    </div>
  )
}

const overlay: React.CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  zIndex: 1000, padding: 16, overflowY: 'auto',
}
const card: React.CSSProperties = {
  background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 10,
  padding: 18, width: '100%', maxWidth: 380, maxHeight: '90vh', overflowY: 'auto',
}
const preview: React.CSSProperties = {
  width: '100%', maxHeight: 180, objectFit: 'cover',
  borderRadius: 6, border: '1px solid #2a2f3d',
}
const label: React.CSSProperties = {
  display: 'block', color: '#888', fontSize: 10, textTransform: 'uppercase',
  letterSpacing: '0.06em', margin: '12px 0 4px',
}
const input: React.CSSProperties = {
  width: '100%', background: '#0f131c', border: '1px solid #2a2f3d',
  borderRadius: 6, color: '#eee', padding: '8px 10px', fontSize: 13,
  boxSizing: 'border-box',
}
const hint: React.CSSProperties = { color: '#555', fontSize: 11, margin: '6px 0 0' }
const btnGhost: React.CSSProperties = {
  flex: 1, background: 'transparent', border: '1px solid #2a2f3d',
  borderRadius: 6, color: '#aaa', padding: '9px 0', fontSize: 13, cursor: 'pointer',
}
const btnPrimary: React.CSSProperties = {
  flex: 1, background: '#8a5a00', border: '1px solid #C9A227',
  borderRadius: 6, color: '#fff', padding: '9px 0', fontSize: 13,
  fontWeight: 'bold', cursor: 'pointer',
}
const btnDisabled: React.CSSProperties = {
  ...btnPrimary, background: '#1a2230', border: '1px solid #2a2f3d',
  color: '#555', cursor: 'not-allowed',
}
