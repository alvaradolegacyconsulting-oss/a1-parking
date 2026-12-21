'use client'
// ════════════════════════════════════════════════════════════════════
// Record where a vehicle was taken, with no tow ticket
// ════════════════════════════════════════════════════════════════════
// Add-on 4 of the 2026-12-20 GO. Used by the driver portal and the
// company-admin portal. The manager portal READS the reference and does
// not mount this — per the ruling, any A1 driver and the CA record it.
//
// 🔴 THE FACILITY LIST IS THE COMPANY'S OWN, FROM storage_facilities —
// the same table and the same `is_active = true` filter the real tow
// ticket already uses, so there is one list to maintain, not two.
// "Other" exists because A1 tows to yards that are not on their list,
// which is the whole reason this feature is not just a ticket.
//
// 🔴 TRAILING SPACES ARE REAL. Four of the eight rows today end in a
// space ("Tow Chain Auto Storage ", "Mid West Auto Storage ", "Minetta
// auto storage ", "North Central Storage "). Displayed trimmed here and
// stored trimmed by the RPC.

import { useEffect, useState } from 'react'
import { supabase } from '../supabase'
import {
  TOW_REFERENCE_LABEL, towReferenceErrorCopy, towedAtFloor,
  type TowReferenceRow,
} from '../lib/tow-reference'
import { toLocalInputValue, fromLocalInputValue } from '../lib/observed-time'
import { formatDateTimeShort } from '../lib/format-time'

const GOLD = '#C9A227'

type Facility = { id: number; name: string | null; address: string | null; phone: string | null }

type HistoryRow = {
  changed_at: string
  changed_by: string | null
  action: string
  old_values: Record<string, unknown> | null
  new_values: Record<string, unknown> | null
  notes: string | null
}

export function TowReferenceDialog({
  violation, violationId, observedAt, createdAt, canSeeHistory, onClose, onSaved,
}: {
  violation: TowReferenceRow
  violationId: number
  observedAt?: string | null
  createdAt?: string | null
  /** CA only. The history RPC refuses any other role. */
  canSeeHistory?: boolean
  onClose: () => void
  onSaved: () => void
}) {
  const [facilities, setFacilities] = useState<Facility[]>([])
  const [facilityId, setFacilityId] = useState<string>(
    violation.tow_reference_facility_id ? String(violation.tow_reference_facility_id) : '')
  const [otherName, setOtherName] = useState(
    violation.tow_reference_facility_id ? '' : (violation.tow_reference_name ?? ''))
  const [otherAddress, setOtherAddress] = useState(
    violation.tow_reference_facility_id ? '' : (violation.tow_reference_address ?? ''))
  const [otherPhone, setOtherPhone] = useState(
    violation.tow_reference_facility_id ? '' : (violation.tow_reference_phone ?? ''))
  const [towedLocal, setTowedLocal] = useState(
    toLocalInputValue(violation.tow_reference_towed_at ? new Date(violation.tow_reference_towed_at) : new Date()))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState<HistoryRow[] | null>(null)
  // 🔴 DISTINCT FROM an empty history. An empty list asserts "never
  // changed"; this says we could not tell.
  const [historyFailed, setHistoryFailed] = useState(false)

  const isOther = facilityId === ''
  const existing = !!violation.tow_reference_set_at

  useEffect(() => {
    let live = true
    ;(async () => {
      // Same read as the real tow-ticket picker. RLS scopes it to the
      // caller's company; a denial returns [] with no error, which is
      // why "Other" is always available.
      const { data, error: e } = await supabase
        .from('storage_facilities').select('id, name, address, phone')
        .eq('is_active', true).order('name')
      if (!live) return
      if (e) console.error('[tow-reference] facility list failed:', e.message)
      setFacilities((data as Facility[]) ?? [])
    })()
    return () => { live = false }
  }, [])

  useEffect(() => {
    if (!canSeeHistory) return
    let live = true
    ;(async () => {
      const { data, error: e } = await supabase
        .rpc('get_violation_tow_reference_history', { p_violation_id: violationId })
      if (!live) return
      if (e) { console.error('[tow-reference] history failed:', e.message); setHistoryFailed(true); return }
      setHistory((data as HistoryRow[]) ?? [])
    })()
    return () => { live = false }
  }, [canSeeHistory, violationId])

  // The picker's bounds, in the same order the RPC uses.
  const floor = towedAtFloor(observedAt, createdAt)
  const minLocal = floor ? toLocalInputValue(new Date(floor)) : undefined
  const maxLocal = toLocalInputValue(new Date())

  const nameNow = isOther ? otherName.trim() : (facilities.find(f => String(f.id) === facilityId)?.name ?? '').trim()
  const blockedBecause = !nameNow
    ? (isOther ? 'Enter where the vehicle was taken.' : 'Pick a storage facility, or choose Other.')
    : !towedLocal ? 'Enter when it was towed.'
    : ''

  async function save() {
    setError('')
    setSaving(true)
    const { data, error: e } = await supabase.rpc('set_violation_tow_reference', {
      p_violation_id: violationId,
      p_facility_id: isOther ? null : Number(facilityId),
      p_name: isOther ? otherName.trim() : null,
      p_address: isOther ? (otherAddress.trim() || null) : null,
      p_phone: isOther ? (otherPhone.trim() || null) : null,
      p_towed_at: fromLocalInputValue(towedLocal),
    })
    setSaving(false)
    if (e) { setError(towReferenceErrorCopy(e.message)); return }
    const token = (data as { error?: string } | null)?.error
    if (token) { setError(towReferenceErrorCopy(token)); return }
    onSaved()
    onClose()
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.78)', zIndex: 1000,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: '#0f131b', border: '1px solid #2a2f3d', borderRadius: 12,
        maxWidth: 520, width: '100%', maxHeight: '90vh', overflowY: 'auto', padding: 20 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 17, color: GOLD }}>
          {existing ? 'Update the tow reference' : 'Record where it was towed'}
        </h3>
        {/* The label is the ruling's, and it is on the form too — not
            only on the read surfaces — so whoever types it in knows what
            they are and are not creating. */}
        <p style={{ margin: '0 0 14px', fontSize: 12, color: '#888', lineHeight: 1.6 }}>
          {TOW_REFERENCE_LABEL} No fee is charged and the violation&rsquo;s status does not change.
        </p>

        <label style={{ display: 'block', fontSize: 12, color: '#aaa', margin: '0 0 6px' }}>Storage facility</label>
        <select
          value={facilityId}
          onChange={e => setFacilityId(e.target.value)}
          style={{ width: '100%', padding: 10, background: '#0a0d14', color: '#eee',
            border: '1px solid #2a2f3d', borderRadius: 8, fontSize: 14, marginBottom: 12 }}
        >
          {/* Other is the DEFAULT option value, so a company with an
              empty or RLS-denied list still has a usable form. */}
          <option value="">Other (type it in)</option>
          {facilities.map(f => (
            <option key={f.id} value={String(f.id)}>{(f.name ?? '').trim()}</option>
          ))}
        </select>

        {isOther && (
          <>
            <input value={otherName} onChange={e => setOtherName(e.target.value)}
              placeholder="Facility name (required)"
              style={{ width: '100%', padding: 10, background: '#0a0d14', color: '#eee',
                border: '1px solid #2a2f3d', borderRadius: 8, fontSize: 14, marginBottom: 8 }} />
            <input value={otherAddress} onChange={e => setOtherAddress(e.target.value)}
              placeholder="Address"
              style={{ width: '100%', padding: 10, background: '#0a0d14', color: '#eee',
                border: '1px solid #2a2f3d', borderRadius: 8, fontSize: 14, marginBottom: 8 }} />
            <input value={otherPhone} onChange={e => setOtherPhone(e.target.value)}
              placeholder="Phone"
              style={{ width: '100%', padding: 10, background: '#0a0d14', color: '#eee',
                border: '1px solid #2a2f3d', borderRadius: 8, fontSize: 14, marginBottom: 12 }} />
          </>
        )}

        <label style={{ display: 'block', fontSize: 12, color: '#aaa', margin: '0 0 6px' }}>When was it towed?</label>
        <input type="datetime-local" value={towedLocal} min={minLocal} max={maxLocal}
          onChange={e => setTowedLocal(e.target.value)}
          style={{ width: '100%', padding: 10, background: '#0a0d14', color: '#eee',
            border: '1px solid #2a2f3d', borderRadius: 8, fontSize: 14, marginBottom: 4 }} />
        <p style={{ margin: '0 0 14px', fontSize: 11, color: '#666' }}>
          {floor ? `Not before ${formatDateTimeShort(floor)}, and not in the future.` : 'Not in the future.'}
        </p>

        {canSeeHistory && (
          <div style={{ borderTop: '1px solid #2a2f3d', paddingTop: 12, marginBottom: 12 }}>
            <p style={{ margin: '0 0 8px', fontSize: 12, color: '#aaa', fontWeight: 700 }}>History</p>
            {historyFailed ? (
              /* 🔴 NOT an empty list: that would assert "never changed". */
              <p style={{ margin: 0, fontSize: 12, color: '#c97b7b' }}>
                The history could not be loaded.
              </p>
            ) : history === null ? (
              <p style={{ margin: 0, fontSize: 12, color: '#666' }}>Loading&hellip;</p>
            ) : history.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: '#666' }}>No changes recorded yet.</p>
            ) : history.map((h, i) => (
              <div key={i} style={{ fontSize: 11, color: '#999', marginBottom: 6, lineHeight: 1.6 }}>
                <span style={{ color: '#ccc' }}>{String(h.new_values?.tow_reference_name ?? '—')}</span>
                {h.old_values?.tow_reference_name
                  ? <> &larr; was {String(h.old_values.tow_reference_name)}</>
                  : null}
                <br />
                {h.changed_by ?? 'unknown'} &middot; {formatDateTimeShort(h.changed_at)}
              </div>
            ))}
          </div>
        )}

        {error && <p style={{ color: '#c97b7b', fontSize: 13, margin: '0 0 10px' }}>{error}</p>}
        {/* Say WHY Save is off, rather than leaving a dead button. */}
        {blockedBecause && !error &&
          <p style={{ color: '#888', fontSize: 12, margin: '0 0 10px' }}>{blockedBecause}</p>}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button onClick={onClose} disabled={saving}
            style={{ padding: '9px 14px', background: 'transparent', color: '#aaa',
              border: '1px solid #2a2f3d', borderRadius: 8, fontSize: 13, cursor: 'pointer' }}>
            Cancel
          </button>
          <button onClick={save} disabled={saving || !!blockedBecause}
            style={{ padding: '9px 16px', background: blockedBecause ? '#2a2f3d' : GOLD,
              color: blockedBecause ? '#777' : '#0a0d14', border: 'none', borderRadius: 8,
              fontSize: 13, fontWeight: 700, cursor: blockedBecause ? 'not-allowed' : 'pointer' }}>
            {saving ? 'Saving\u2026' : existing ? 'Update' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// The read-only block. Driver, company admin AND manager all render
// this one, so the label and the superseded wording cannot differ
// between them.
// ════════════════════════════════════════════════════════════════════
export function TowReferenceBlock({ violation }: { violation: TowReferenceRow }) {
  if (!violation.tow_reference_set_at || !violation.tow_reference_name) return null
  const superseded = violation.tow_ticket_generated === true
  return (
    <div style={{
      border: `1px solid ${superseded ? '#3a2f2f' : '#2a3d2f'}`, borderRadius: 8,
      padding: '10px 12px', margin: '10px 0', background: '#0a0d14',
      opacity: superseded ? 0.65 : 1,
    }}>
      <p style={{ margin: '0 0 4px', fontSize: 11, color: superseded ? '#c97b7b' : '#6cc48e', fontWeight: 700 }}>
        {superseded
          ? 'Superseded \u2014 a ShieldMyLot tow ticket was issued, and the ticket\u2019s facility is the record.'
          : TOW_REFERENCE_LABEL}
      </p>
      <p style={{ margin: '0 0 2px', fontSize: 14, color: '#eee', fontWeight: 600 }}>
        {(violation.tow_reference_name ?? '').trim()}
      </p>
      {violation.tow_reference_address &&
        <p style={{ margin: 0, fontSize: 12, color: '#aaa' }}>{violation.tow_reference_address}</p>}
      {violation.tow_reference_phone &&
        <p style={{ margin: 0, fontSize: 12, color: '#aaa' }}>{violation.tow_reference_phone}</p>}
      {violation.tow_reference_towed_at &&
        <p style={{ margin: '4px 0 0', fontSize: 12, color: '#888' }}>
          Towed {formatDateTimeShort(violation.tow_reference_towed_at)}
        </p>}
    </div>
  )
}
