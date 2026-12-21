'use client'
import React, { useState, useEffect } from 'react'
import { supabase } from '../supabase'
import { formatTimestamp } from '../lib/format-time'
import {
  toLocalInputValue, fromLocalInputValue, observedErrorCopy,
  CORRECTION_LOOKBACK_DAYS,
} from '../lib/observed-time'

// ══════════════════════════════════════════════════════════════════════
// Correct the observed time — company admin only
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20: after a violation is submitted the observed
// time is locked for drivers, and a company admin can correct it with a
// required reason, logged (who, when, old → new, why).
//
// Sibling to MediaRemovalDialog and ViolationVoidDialog in shape: the
// component is the affordance, the RPC is the permission boundary. This
// one calls correct_violation_observed_at, which re-checks the role, the
// company, the void state, the reason and both ends of the range. A
// company admin seeing this button proves nothing about whether the
// write will land.
//
// 🔴 The picker's min/max are derived from the RECORDED time, not from
// now. The window is "within 7 days before the record, and not after
// it" — a violation cannot have been observed after it was written down,
// so `max` is the recorded time even when that is days in the past.

type HistoryRow = {
  at: string
  by: string
  old: string | null
  new: string | null
  reason: string | null
}

type Props = {
  open: boolean
  violationId: number
  /** The violation's recorded time — both ends of the window come from it. */
  recordedAt: string
  /** Current observed time, or null when the driver never set one. */
  observedAt: string | null
  userEmail: string
  onCancel: () => void
  onCorrected: (newObservedAt: string) => void
}

const REASON_MIN = 5

export default function ObservedTimeCorrectionDialog({
  open, violationId, recordedAt, observedAt, userEmail, onCancel, onCorrected,
}: Props) {
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [history, setHistory] = useState<HistoryRow[] | null>(null)
  const [historyProblem, setHistoryProblem] = useState<string | null>(null)

  const recorded = new Date(recordedAt)
  const recordedValid = !isNaN(recorded.getTime())

  useEffect(() => {
    if (!open) return
    // Seed with the current observed time, or the recorded time when
    // there is none — never with "now", which would be outside the
    // window for any violation older than a few minutes.
    const seed = observedAt ? new Date(observedAt) : recorded
    setValue(isNaN(seed.getTime()) ? '' : toLocalInputValue(seed))
    setReason('')
    setProblem(null)
    setHistory(null)
    setHistoryProblem(null)
  }, [open, violationId, observedAt, recordedAt])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    ;(async () => {
      const res = await supabase.rpc('get_violation_observed_at_history', {
        p_violation_id: violationId,
      })
      if (cancelled) return
      const errKey = (res.data as { error?: string } | null)?.error ?? null
      if (res.error || errKey) {
        // 🔴 Three outcomes, not two. A read that failed is reported as
        // "could not load", never as an empty history — an empty list
        // here would assert "never corrected", which is the one thing
        // this panel exists to answer.
        console.error('[ObservedTimeCorrectionDialog] history read failed', {
          violationId, data_error: errKey, rpc_error: res.error ?? null,
        })
        setHistoryProblem('The correction history could not be loaded.')
        return
      }
      setHistory(((res.data as { history?: HistoryRow[] } | null)?.history) ?? [])
    })()
    return () => { cancelled = true }
  }, [open, violationId])

  if (!open) return null

  const min = recordedValid
    ? toLocalInputValue(new Date(recorded.getTime() - CORRECTION_LOOKBACK_DAYS * 86_400_000))
    : undefined
  const max = recordedValid ? toLocalInputValue(recorded) : undefined

  const picked = fromLocalInputValue(value)
  const trimmedReason = reason.trim()
  const unchanged =
    picked != null && observedAt != null &&
    Math.abs(picked.getTime() - new Date(observedAt).getTime()) < 1000
  const canSave =
    !busy && recordedValid && picked != null &&
    trimmedReason.length >= REASON_MIN && !unchanged

  // Why Save is disabled, in words. A disabled button with no
  // explanation is the thing this project keeps having to fix.
  const blockedBecause: string | null =
    !recordedValid ? 'This violation has no usable recorded time.'
    : picked == null ? 'Pick the corrected observed time.'
    : unchanged ? 'That is the time already on file.'
    : trimmedReason.length < REASON_MIN ? `Give a reason of at least ${REASON_MIN} characters.`
    : null

  async function handleSave() {
    if (!canSave || !picked) return
    setBusy(true)
    setProblem(null)
    const res = await supabase.rpc('correct_violation_observed_at', {
      p_violation_id: violationId,
      p_observed_at: picked.toISOString(),
      p_reason: trimmedReason,
    })
    const errKey = (res.data as { error?: string } | null)?.error ?? null
    if (res.error || errKey) {
      console.error('[ObservedTimeCorrectionDialog] correction refused', {
        violationId, intended: picked.toISOString(),
        data_error: errKey, rpc_error: res.error ?? null,
      })
      setProblem(observedErrorCopy(errKey))
      setBusy(false)
      return
    }
    setBusy(false)
    onCorrected(picked.toISOString())
  }

  return (
    <div style={overlay} role="dialog" aria-modal="true" aria-label="Correct observed time">
      <div style={card}>
        <h3 style={{ margin: '0 0 4px', fontSize: 16, color: '#eee' }}>Correct the observed time</h3>
        <p style={{ margin: '0 0 14px', fontSize: 12, color: '#888' }}>
          Recorded {formatTimestamp(recordedAt)} · currently observed{' '}
          {observedAt ? formatTimestamp(observedAt) : 'not captured'}
        </p>

        <label style={label}>Corrected observed time</label>
        <input
          type="datetime-local"
          value={value}
          min={min}
          max={max}
          onChange={e => setValue(e.target.value)}
          style={input}
        />
        <p style={hint}>
          Within {CORRECTION_LOOKBACK_DAYS} days before the violation was recorded, and not after it.
        </p>

        <label style={label}>Reason (required)</label>
        <textarea
          value={reason}
          onChange={e => setReason(e.target.value)}
          rows={3}
          placeholder="e.g. Driver wrote the ticket at the end of shift; observation was at 7:10 AM per the lot camera."
          style={{ ...input, resize: 'vertical' }}
        />
        <p style={hint}>Recorded against your account ({userEmail}) with the old and new values.</p>

        {problem && (
          <p style={{ color: '#f44336', fontSize: 12, margin: '8px 0 0' }}>{problem}</p>
        )}

        {/* ── History ──────────────────────────────────────────────── */}
        <div style={{ marginTop: 16, borderTop: '1px solid #2a2f3d', paddingTop: 12 }}>
          <p style={{ ...label, margin: '0 0 6px' }}>Correction history</p>
          {historyProblem ? (
            <p style={{ color: '#fbbf24', fontSize: 12, margin: 0 }}>{historyProblem}</p>
          ) : history === null ? (
            <p style={{ color: '#555', fontSize: 12, margin: 0 }}>Loading…</p>
          ) : history.length === 0 ? (
            <p style={{ color: '#555', fontSize: 12, margin: 0 }}>Never corrected.</p>
          ) : (
            history.map((h, i) => (
              <div key={i} style={{ fontSize: 11, color: '#aaa', marginBottom: 8 }}>
                <div>
                  {h.old ? formatTimestamp(h.old) : 'not captured'} → {h.new ? formatTimestamp(h.new) : '—'}
                </div>
                <div style={{ color: '#666' }}>
                  {h.by} · {formatTimestamp(h.at)}
                </div>
                {h.reason && <div style={{ color: '#888', fontStyle: 'italic' }}>{h.reason}</div>}
              </div>
            ))
          )}
        </div>

        {blockedBecause && (
          <p style={{ color: '#888', fontSize: 11, margin: '12px 0 0' }}>{blockedBecause}</p>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button onClick={onCancel} disabled={busy} style={btnGhost}>Cancel</button>
          <button onClick={handleSave} disabled={!canSave} style={canSave ? btnPrimary : btnDisabled}>
            {busy ? 'Saving…' : 'Save correction'}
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
  padding: 18, width: '100%', maxWidth: 420, maxHeight: '90vh', overflowY: 'auto',
}
const label: React.CSSProperties = {
  display: 'block', color: '#888', fontSize: 10, textTransform: 'uppercase',
  letterSpacing: '0.06em', margin: '10px 0 4px',
}
const input: React.CSSProperties = {
  width: '100%', background: '#0f131c', border: '1px solid #2a2f3d',
  borderRadius: 6, color: '#eee', padding: '8px 10px', fontSize: 13,
  boxSizing: 'border-box',
}
const hint: React.CSSProperties = { color: '#555', fontSize: 11, margin: '4px 0 0' }
const btnGhost: React.CSSProperties = {
  flex: 1, background: 'transparent', border: '1px solid #2a2f3d',
  borderRadius: 6, color: '#aaa', padding: '9px 0', fontSize: 13, cursor: 'pointer',
}
const btnPrimary: React.CSSProperties = {
  flex: 1, background: '#1f6feb', border: '1px solid #1f6feb',
  borderRadius: 6, color: '#fff', padding: '9px 0', fontSize: 13,
  fontWeight: 'bold', cursor: 'pointer',
}
const btnDisabled: React.CSSProperties = {
  ...btnPrimary, background: '#1a2230', border: '1px solid #2a2f3d',
  color: '#555', cursor: 'not-allowed',
}
