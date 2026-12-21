'use client'
import React, { useRef, useState } from 'react'
import { supabase } from '../supabase'
import { photoErrorCopy } from '../lib/violation-photos'

// ══════════════════════════════════════════════════════════════════════
// Attach a photo to a violation that already exists
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20: the issuing driver may add photos for 24 hours
// after the violation was recorded; a company admin any time. Not on
// voided violations. Allowed after a tow ticket.
//
// The upload path is UNCHANGED — the same bucket, the same
// `${Date.now()}-${file.name}` key, the same getPublicUrl — and only the
// row write moved, into add_violation_photo. That split is deliberate:
//
//   • The RPC is the permission boundary. Role, the issuing-driver
//     match, the property scope, the 24-hour window and the void check
//     all live in it. Whether this button renders proves nothing.
//   • If the row write fails, the object is already in the bucket with
//     no row pointing at it. That is an ORPHAN, which B26's storage
//     cleanup cron already collects, and it is much the better failure:
//     the alternative is a photo in the record that nobody can account
//     for.
//
// 🔴 THE TIER PHOTO CAP IS NOT ENFORCED HERE, AND IS NOT ENFORCED
// SERVER-SIDE EITHER. MAX_PHOTOS_PER_VIOLATION lives in
// app/lib/tier-config.ts and is checked in the create form only; there
// is no SQL mirror of it, and inventing one tonight would add a second
// copy of a number this project has already been bitten by keeping in
// two places (B34). A1 is on `legacy`, whose cap is -1 (unlimited), so
// the cap binds on no live tenant today — the busiest violation in
// production carries 17 photos against a Growth cap of 10, which is
// itself evidence the cap has never been load-bearing. Filed:
// docs/backlog/photo-cap-has-no-server-side-enforcement-2026-12-20.md

type Props = {
  violationId: number
  /** Disabled with a reason when the caller already knows the answer. */
  disabledReason?: string | null
  onAdded: () => void
  label?: string
}

export default function AddViolationPhotoButton({
  violationId, disabledReason, onAdded, label = '+ Add photo',
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return
    setBusy(true)
    setNote(null)

    let added = 0
    const failures: string[] = []

    for (const file of Array.from(files)) {
      const fileName = `${Date.now()}-${file.name}`
      const { error: upErr } = await supabase.storage
        .from('violation-photos').upload(fileName, file)
      if (upErr) {
        console.error('[AddViolationPhotoButton] upload failed', {
          violationId, fileName, message: upErr.message,
        })
        failures.push('the upload did not finish')
        continue
      }
      const { data: urlData } = supabase.storage
        .from('violation-photos').getPublicUrl(fileName)

      const res = await supabase.rpc('add_violation_photo', {
        p_violation_id: violationId,
        p_photo_url: urlData.publicUrl,
      })
      const errKey = (res.data as { error?: string } | null)?.error ?? null
      if (res.error || errKey) {
        console.error('[AddViolationPhotoButton] add_violation_photo refused; object is an orphan in the bucket', {
          violationId, fileName, url: urlData.publicUrl,
          data_error: errKey, rpc_error: res.error ?? null,
        })
        failures.push(photoErrorCopy(errKey))
        continue
      }
      added += 1
    }

    setBusy(false)
    if (inputRef.current) inputRef.current.value = ''

    // Report BOTH halves. "3 of 4 attached" is the truth when a batch
    // partly lands; reporting only success would hide the gap, and
    // reporting only failure would make the user re-add what is already
    // on the record.
    if (added > 0 && failures.length > 0) {
      setNote(`${added} attached. ${failures.length} did not: ${failures[0]}`)
    } else if (failures.length > 0) {
      setNote(failures[0])
    } else {
      setNote(added === 1 ? 'Photo attached.' : `${added} photos attached.`)
    }
    if (added > 0) onAdded()
  }

  const disabled = busy || !!disabledReason

  return (
    <div style={{ marginBottom: 8 }}>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        capture="environment"
        onChange={e => void handleFiles(e.target.files)}
        style={{ display: 'none' }}
      />
      <button
        onClick={() => inputRef.current?.click()}
        disabled={disabled}
        style={disabled ? btnDisabled : btn}
      >
        {busy ? 'Attaching…' : label}
      </button>
      {disabledReason && (
        <p style={{ color: '#666', fontSize: 10, margin: '3px 0 0' }}>{disabledReason}</p>
      )}
      {note && <p style={{ color: '#888', fontSize: 10, margin: '3px 0 0' }}>{note}</p>}
    </div>
  )
}

const btn: React.CSSProperties = {
  width: '100%', padding: '7px', background: '#0f1620', color: '#8ab4f8',
  border: '1px solid #2a3f5d', borderRadius: 6, cursor: 'pointer',
  fontSize: 12, fontWeight: 'bold', fontFamily: 'Arial',
}
const btnDisabled: React.CSSProperties = {
  ...btn, color: '#555', border: '1px solid #2a2f3d', cursor: 'not-allowed',
}
