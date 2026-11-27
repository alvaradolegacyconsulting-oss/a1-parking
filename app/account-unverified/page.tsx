'use client'
// ════════════════════════════════════════════════════════════════════
// /account-unverified — "we could not check", which is not "cancelled"
// ════════════════════════════════════════════════════════════════════
//
// 🔴 WHY THIS PAGE EXISTS. Until 2026-11-26 a failure to READ the
// companies row routed to /account-cancelled, so a transient auth blip
// told an active, paying subscriber their account had been cancelled.
// A1's main company admin saw exactly that; a hard refresh fixed it.
//
// This page is the honest destination for "we do not know". It says so,
// it offers the retry, and it NEVER signs the user out — the session is
// what the retry needs, and destroying it is what would make the path
// unrecoverable without a manual refresh.
//
// Deliberately NOT /account-cancelled's copy: nothing here implies a
// billing problem, because none has been established. By the time
// anyone reads this the gate has already counted the failure as an
// ACCOUNT_STATE_READ_FAILED audit row.
//
// In middleware publicPaths, like /account-cancelled and /deactivated:
// the premise is that auth may be the shaky thing, so a page about that
// must not itself require auth to open.

import { useEffect, useState } from 'react'

const GOLD = '#C9A227'

const PORTAL_HOME: Record<string, string> = {
  company_admin: '/company_admin',
  manager: '/manager',
  driver: '/driver',
  resident: '/resident',
}

export default function AccountUnverified() {
  const [from, setFrom] = useState<string>('')

  useEffect(() => {
    // Read on the client so the page stays static. An unknown or missing
    // value means "no portal button" rather than a guessed destination.
    const raw = new URLSearchParams(window.location.search).get('from') ?? ''
    setFrom(PORTAL_HOME[raw] ? raw : '')
  }, [])

  const home = from ? PORTAL_HOME[from] : null

  return (
    <main style={{
      minHeight: '100vh', background: '#0a0d14', color: '#e2e8f0',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '24px', fontFamily: 'Arial, sans-serif',
    }}>
      <div style={{
        maxWidth: 520, width: '100%', background: '#111722',
        border: '1px solid rgba(201,162,39,0.35)', borderRadius: 14, padding: '28px 26px',
      }}>
        <h1 style={{ color: GOLD, fontSize: 22, fontWeight: 800, margin: '0 0 12px' }}>
          We couldn&apos;t verify your account
        </h1>
        <p style={{ fontSize: 14, lineHeight: 1.65, margin: '0 0 14px' }}>
          Something went wrong while we were checking your account, so we stopped rather than
          show you the wrong thing. <strong>This is not a problem with your subscription</strong> —
          we simply could not complete the check.
        </p>
        <p style={{ fontSize: 14, lineHeight: 1.65, margin: '0 0 20px' }}>
          Please try again. You are still signed in.
        </p>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            onClick={() => {
              // A full reload, not a router push: the point is to re-run
              // the portal mount from scratch with a fresh token, which
              // is the sequence that recovered it by hand on 11-26.
              if (home) window.location.href = home
              else window.location.reload()
            }}
            style={{
              padding: '11px 18px', background: GOLD, color: '#0a0d14', border: 'none',
              borderRadius: 9, fontWeight: 'bold', fontSize: 14, cursor: 'pointer',
              fontFamily: 'Arial, sans-serif',
            }}>
            Try again
          </button>
          <a
            href="/login"
            style={{
              padding: '11px 18px', background: 'transparent', color: GOLD,
              border: `1px solid ${GOLD}`, borderRadius: 9, fontWeight: 'bold', fontSize: 14,
              textDecoration: 'none',
            }}>
            Sign in again
          </a>
        </div>

        <p style={{ color: '#8b97a8', fontSize: 12.5, lineHeight: 1.6, margin: '20px 0 0' }}>
          If this keeps happening, email{' '}
          <a href="mailto:support@shieldmylot.com" style={{ color: GOLD }}>support@shieldmylot.com</a>{' '}
          and tell us roughly when it started.
        </p>
      </div>
    </main>
  )
}
