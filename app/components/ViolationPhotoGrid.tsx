'use client'
import React from 'react'
import { type PhotoRow, addedLaterLabel, hiddenLabel } from '../lib/violation-photos'

// ══════════════════════════════════════════════════════════════════════
// The evidence-photo grid, with provenance
// ══════════════════════════════════════════════════════════════════════
//
// Jose ruling 2026-12-20 asks for two markers on every view that shows a
// violation's photos:
//
//   • "Added later by [name] on [date]" — on EVERY view, including the
//     public storage-facility link. A photo attached after the fact is a
//     different kind of evidence from one taken at the scene.
//   • Hidden photos — excluded everywhere EXCEPT the company admin's
//     view, where they render greyed with "Hidden: reason · by · date"
//     and an Unhide button.
//
// Five surfaces rendered that grid with five copies of the same JSX
// before this component existed (driver, CA, manager, resident,
// history). Five copies of a marker is four chances for one of them to
// be forgotten, and the forgotten one is the surface where the marker
// mattered. The two SQL-backed surfaces — /ticket/pm and /ticket/view —
// are server components with their own layout and render the same
// labels from the same lib functions.
//
// `hidden` is passed ONLY by the company-admin surface. Every other
// caller leaves it empty, which is the exclusion.

type Props = {
  photos: string[]
  /** photo_meta[i] describes photos[i]. Omit for a plain grid. */
  meta?: PhotoRow[]
  /** Hidden rows — CA only. Everyone else passes nothing. */
  hidden?: PhotoRow[]
  /** CA only. Omit to render hidden photos without controls. */
  onHide?: (photo: PhotoRow) => void
  onUnhide?: (photo: PhotoRow) => void
  label?: string
  columns?: number
}

export default function ViolationPhotoGrid({
  photos, meta, hidden, onHide, onUnhide,
  label = 'Evidence Photos', columns = 3,
}: Props) {
  const hiddenRows = hidden ?? []
  if (photos.length === 0 && hiddenRows.length === 0) return null

  return (
    <div style={{ marginBottom: 10 }}>
      <p style={capStyle}>
        {label}
        {hiddenRows.length > 0 && (
          <span style={{ color: '#888', textTransform: 'none' }}>
            {' '}· {hiddenRows.length} hidden
          </span>
        )}
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns},1fr)`, gap: 6 }}>
        {photos.map((url, i) => {
          const row = meta?.[i]
          const added = row ? addedLaterLabel(row) : null
          return (
            <div key={`v-${row?.id ?? i}`}>
              <a href={url} target="_blank" rel="noopener noreferrer">
                <img src={url} alt={`Photo ${i + 1}`} style={imgStyle} />
              </a>
              {added && <p style={addedStyle}>{added}</p>}
              {onHide && row && (
                <button onClick={() => onHide(row)} style={linkBtn}>Hide…</button>
              )}
            </div>
          )
        })}

        {/* Hidden photos — CA only. Greyed, labelled, reversible. The
            image is still rendered: the whole point is that the company
            admin can see what was hidden and judge whether to restore
            it. The storage object was never touched. */}
        {hiddenRows.map(row => (
          <div key={`h-${row.id}`} style={{ opacity: 0.45 }}>
            <a href={row.photo_url} target="_blank" rel="noopener noreferrer">
              <img
                src={row.photo_url}
                alt="Hidden photo"
                style={{ ...imgStyle, filter: 'grayscale(1)' }}
              />
            </a>
            <p style={{ ...addedStyle, color: '#f59e0b' }}>{hiddenLabel(row)}</p>
            {addedLaterLabel(row) && <p style={addedStyle}>{addedLaterLabel(row)}</p>}
            {onUnhide && (
              <button onClick={() => onUnhide(row)} style={linkBtn}>Unhide</button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

const capStyle: React.CSSProperties = {
  color: '#555', fontSize: 10, textTransform: 'uppercase',
  letterSpacing: '0.06em', margin: '0 0 6px',
}
const imgStyle: React.CSSProperties = {
  width: '100%', aspectRatio: '4/3', objectFit: 'cover',
  borderRadius: 6, border: '1px solid #2a2f3d',
}
const addedStyle: React.CSSProperties = {
  color: '#888', fontSize: 9, lineHeight: 1.3, margin: '3px 0 0',
}
const linkBtn: React.CSSProperties = {
  background: 'transparent', border: 'none', color: '#777',
  fontSize: 9, padding: '2px 0', cursor: 'pointer', textDecoration: 'underline',
}
