'use client'
import React, { useState, useEffect, useCallback } from 'react'
import { supabase } from '../supabase'
import { displayTowReason } from '../lib/tow-reasons'
import { formatTimestamp } from '../lib/format-time'
import {
  DETAILS_CORRECTED_LABEL,
  CORRECTION_REASON_MIN_LENGTH,
  CORRECTION_VALUE_MAX_LENGTH,
  CORRECTION_NOTE_MAX_LENGTH,
  OTHER_DESCRIPTION_MIN_LENGTH,
  correctionReasonOptions,
  correctionFieldLabel,
  correctionErrorCopy,
  canCorrectViolation,
  type CorrectionRow,
} from '../lib/violation-corrections'

// ════════════════════════════════════════════════════════════════════
// Part B — the company admin's correction panel
// ════════════════════════════════════════════════════════════════════
// Rendered ONLY inside PostConfirmationEditModal, behind its canCorrect
// guard. 🔴 Do not mount this anywhere else without reproducing that
// guard: its parent's prop type admits manager and admin, and B182
// deliberately denied PMs authority over evidence.
//
// Every rule here is also enforced by correct_violation_fields(). This
// decides what to OFFER and how to EXPLAIN a refusal; the RPC decides
// what happens.

type Props = {
  violationId: number
  /** Current stored values, so "unchanged" means unchanged. */
  current: {
    violation_type: string | null
    location: string | null
    vehicle_make: string | null
    vehicle_model: string | null
    vehicle_color: string | null
    notes: string | null
    corrected_at?: string | null
    voided_at?: string | null
    tow_ticket_generated?: boolean | null
  }
  /** Called after a successful correction so the parent can refetch. */
  onCorrected: () => void
  /** Open the form on mount — set when the CA arrived from the card's
   *  "Correct violation" button rather than from Manage Media, where
   *  the correction is the reason they opened the modal at all. */
  initialOpen?: boolean
}

const label: React.CSSProperties = {
  color: '#555', fontSize: '10px', textTransform: 'uppercase',
  letterSpacing: '0.06em', margin: '0 0 2px',
}
const input: React.CSSProperties = {
  width: '100%', background: '#0b0d12', border: '1px solid #2a2f3d',
  borderRadius: '6px', color: 'white', fontSize: '12px', padding: '6px 8px',
}
const card: React.CSSProperties = {
  background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: '8px',
  padding: '12px', marginBottom: '12px',
}

export default function ViolationCorrectionPanel({ violationId, current, onCorrected, initialOpen }: Props) {
  const [open, setOpen] = useState(initialOpen === true)
  const [history, setHistory] = useState<CorrectionRow[] | null>(null)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  // Empty string = "leave this field alone". The RPC reads NULL the same
  // way, and there is deliberately no way to CLEAR a field in v1.
  const [type, setType] = useState('')
  const [otherDesc, setOtherDesc] = useState('')
  const [location, setLocation] = useState('')
  const [make, setMake] = useState('')
  const [model, setModel] = useState('')
  const [color, setColor] = useState('')
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')

  const gate = canCorrectViolation(current)

  const loadHistory = useCallback(async () => {
    setHistoryError(null)
    const { data, error } = await supabase.rpc('get_violation_corrections', {
      p_violation_id: violationId,
    })
    if (error) {
      // 🔴 A READ FAILURE IS NOT "NEVER CORRECTED". Showing an empty
      // history for a violation that has one is the worse of the two
      // wrong answers, so the panel says it could not load instead.
      setHistoryError(correctionErrorCopy(error.message))
      setHistory(null)
      return
    }
    const refusal = (data as { error?: string } | null)?.error
    if (refusal) {
      setHistoryError(correctionErrorCopy(refusal))
      setHistory(null)
      return
    }
    setHistory(((data as { corrections?: CorrectionRow[] } | null)?.corrections) ?? [])
  }, [violationId])

  useEffect(() => { void loadHistory() }, [loadHistory])

  function resetForm() {
    setType(''); setOtherDesc(''); setLocation(''); setMake('')
    setModel(''); setColor(''); setNote(''); setReason('')
  }

  const touched =
    !!type || !!location.trim() || !!make.trim() || !!model.trim() ||
    !!color.trim() || !!note.trim()

  // 🔴 SAY WHY SUBMIT IS DISABLED. A greyed-out button with no reason is
  // the pattern this project has already corrected once on multi-consent
  // forms.
  let blocked: string | null = null
  if (!gate.ok) blocked = gate.why
  else if (!touched) blocked = 'Change a field or add a note first.'
  else if (reason.trim().length < CORRECTION_REASON_MIN_LENGTH) {
    blocked = `Say why you are correcting this — at least ${CORRECTION_REASON_MIN_LENGTH} characters.`
  } else if (type === 'other' && otherDesc.trim().length < OTHER_DESCRIPTION_MIN_LENGTH) {
    blocked = `"Other" needs a description of at least ${OTHER_DESCRIPTION_MIN_LENGTH} characters. It appears on the ticket.`
  }

  async function submit() {
    setProblem(null); setDone(null); setSaving(true)
    const { data, error } = await supabase.rpc('correct_violation_fields', {
      p_violation_id: violationId,
      p_reason: reason.trim(),
      p_violation_type: type || null,
      p_other_description: type === 'other' ? otherDesc.trim() : null,
      p_location: location.trim() || null,
      p_vehicle_make: make.trim() || null,
      p_vehicle_model: model.trim() || null,
      p_vehicle_color: color.trim() || null,
      p_append_note: note.trim() || null,
    })
    setSaving(false)

    if (error) {
      // 🔴 Never surface a raw transport message.
      console.error('[correct_violation_fields] transport error:', error.message)
      setProblem('The correction could not be saved. Nothing on the violation was changed.')
      return
    }
    const refusal = (data as { error?: string } | null)?.error
    if (refusal) {
      setProblem(correctionErrorCopy(refusal))
      return
    }
    const fields = ((data as { fields?: string[] } | null)?.fields) ?? []
    setDone(
      fields.length
        ? `Corrected: ${fields.map(correctionFieldLabel).join(', ')}.`
        : 'Correction saved.',
    )
    resetForm()
    await loadHistory()
    onCorrected()
  }

  return (
    <div style={card}>
      {/* 🔴 WHEN THE GATE REFUSES, THE MESSAGE IS THE WHOLE PANEL.
          Before this, a tow-ticketed violation rendered the refusal
          TWICE -- once above the form and again under a greyed-out Save
          button -- around a full set of inputs that could never be
          submitted. Offering a form and then refusing it is worse than
          not offering it: the CA fills it in before learning that. The
          toggle goes too, because there is nothing left to toggle. */}
      {!gate.ok ? (
        <p style={{ color: '#f87171', fontSize: '11px', margin: 0 }}>{gate.why}</p>
      ) : (
        <button
          onClick={() => setOpen(o => !o)}
          style={{
            background: 'none', border: 'none', color: '#C9A227', fontSize: '11px',
            padding: 0, cursor: 'pointer', textDecoration: 'underline',
          }}
        >
          {open ? 'Hide correction panel' : 'Correct this violation'}
        </button>
      )}

      {/* The history is shown whether or not the form is open: a CA
          looking at a corrected violation needs to see what changed
          before deciding whether to change anything else. */}
      {historyError ? (
        <p style={{ color: '#f87171', fontSize: '11px', margin: '8px 0 0' }}>
          The correction history could not be loaded — {historyError}
        </p>
      ) : history && history.length > 0 ? (
        <div style={{ marginTop: '8px' }}>
          <p style={label}>{DETAILS_CORRECTED_LABEL} · {history.length} change{history.length === 1 ? '' : 's'}</p>
          {history.map(h => (
            <div key={h.id} style={{ borderLeft: '2px solid #2a2f3d', paddingLeft: '8px', margin: '0 0 8px' }}>
              <p style={{ color: 'white', fontSize: '11px', margin: 0 }}>
                {correctionFieldLabel(h.field)}:{' '}
                <span style={{ color: '#888', textDecoration: 'line-through' }}>
                  {h.field === 'violation_type'
                    ? displayTowReason(h.old_value)
                    : (h.old_value ?? '—')}
                </span>
                {' → '}
                <span style={{ color: '#fbbf24' }}>
                  {h.field === 'violation_type' ? displayTowReason(h.new_value) : h.new_value}
                </span>
              </p>
              {h.other_description && (
                <p style={{ color: '#ccc', fontSize: '10px', margin: '2px 0 0' }}>
                  Description: {h.other_description}
                </p>
              )}
              <p style={{ color: '#666', fontSize: '10px', margin: '2px 0 0' }}>
                {h.corrected_by} · {formatTimestamp(h.corrected_at)} · {h.reason}
              </p>
            </div>
          ))}
        </div>
      ) : history ? (
        <p style={{ color: '#555', fontSize: '10px', margin: '6px 0 0' }}>
          Never corrected.
        </p>
      ) : (
        <p style={{ color: '#555', fontSize: '10px', margin: '6px 0 0' }}>Loading history…</p>
      )}

      {open && gate.ok && (
        <div style={{ marginTop: '12px', display: 'grid', gap: '8px' }}>

          <div>
            <p style={label}>Reason — currently {displayTowReason(current.violation_type)}</p>
            <select value={type} onChange={e => setType(e.target.value)} style={input}>
              <option value="">Leave unchanged</option>
              {correctionReasonOptions().map(o => (
                <option key={o.code} value={o.code}>{o.label}</option>
              ))}
            </select>
          </div>

          {type === 'other' && (
            <div>
              <p style={label}>Description (appears on the ticket)</p>
              <textarea value={otherDesc} onChange={e => setOtherDesc(e.target.value)}
                rows={2} maxLength={CORRECTION_VALUE_MAX_LENGTH * 4} style={input}
                placeholder={`At least ${OTHER_DESCRIPTION_MIN_LENGTH} characters`} />
            </div>
          )}

          <div>
            <p style={label}>Location / space — currently {current.location || '—'}</p>
            <input value={location} onChange={e => setLocation(e.target.value)}
              maxLength={CORRECTION_VALUE_MAX_LENGTH} style={input} placeholder="Leave blank to keep" />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
            <div>
              <p style={label}>Make — {current.vehicle_make || '—'}</p>
              <input value={make} onChange={e => setMake(e.target.value)}
                maxLength={CORRECTION_VALUE_MAX_LENGTH} style={input} placeholder="keep" />
            </div>
            <div>
              <p style={label}>Model — {current.vehicle_model || '—'}</p>
              <input value={model} onChange={e => setModel(e.target.value)}
                maxLength={CORRECTION_VALUE_MAX_LENGTH} style={input} placeholder="keep" />
            </div>
            <div>
              <p style={label}>Color — {current.vehicle_color || '—'}</p>
              <input value={color} onChange={e => setColor(e.target.value)}
                maxLength={CORRECTION_VALUE_MAX_LENGTH} style={input} placeholder="keep" />
            </div>
          </div>

          <div>
            {/* 🔴 ADD ONLY. The original note is never edited; this is
                appended after a blank line and the history records what
                was added. */}
            <p style={label}>Add a note (the existing note is never changed)</p>
            <textarea value={note} onChange={e => setNote(e.target.value)}
              rows={2} maxLength={CORRECTION_NOTE_MAX_LENGTH} style={input}
              placeholder="Appended to the notes; nothing is overwritten" />
          </div>

          <div>
            <p style={label}>Why are you correcting this? (kept with the correction)</p>
            <input value={reason} onChange={e => setReason(e.target.value)} style={input}
              placeholder={`At least ${CORRECTION_REASON_MIN_LENGTH} characters`} />
          </div>

          {problem && <p style={{ color: '#f87171', fontSize: '11px', margin: 0 }}>{problem}</p>}
          {done && <p style={{ color: '#4ade80', fontSize: '11px', margin: 0 }}>{done}</p>}

          <button
            onClick={() => void submit()}
            disabled={saving || !!blocked}
            style={{
              background: blocked ? '#2a2f3d' : '#C9A227',
              color: blocked ? '#777' : '#111',
              border: 'none', borderRadius: '6px', padding: '8px',
              fontSize: '12px', fontWeight: 600,
              cursor: blocked ? 'not-allowed' : 'pointer',
            }}
          >
            {saving ? 'Saving…' : 'Save correction'}
          </button>
          {blocked && (
            <p style={{ color: '#888', fontSize: '10px', margin: 0 }}>{blocked}</p>
          )}
        </div>
      )}
    </div>
  )
}
