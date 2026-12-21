'use client'
// ════════════════════════════════════════════════════════════════════
// /claim — the email form, once the link is known to name a property
// ════════════════════════════════════════════════════════════════════
// Split out of page.tsx on 2026-12-04. The property is now resolved on
// the SERVER before this renders, so `property` here is the canonical
// name from the database, never the raw query param. See
// app/lib/claim-link-resolve.ts for why, and app/claim/page.tsx for the
// refusal this never has to render.
//
// Everything below is the ruled claim flow, unchanged:
//
// 🔴 EMAIL AND A CAPTCHA. NOTHING ELSE. The complaint this closes is
// that an imported resident filled three screens — password, unit,
// every vehicle — and was then told they were already on file. Here
// nothing typed can be discarded, because almost nothing is typed.
//
// 🔴 ONE ON-SCREEN ANSWER FOR EVERY INPUT BUT ONE. Records-bearing,
// unknown, already has a login, holds a staff role — all identical. The
// branch is server-side and visible only in the mailbox, which is the
// one place that proves who is asking. If this page said "we found
// you", it would be an enumeration oracle for any address someone
// cared to try — and the addresses here are residents of a named
// property, so the answer would disclose where a person lives.
//
// 🔴 THE EXCEPTION (2026-12-20, ruled): an address with a PENDING
// record at this property is told its registration is waiting for the
// office. That IS the oracle above, reopened on purpose and scoped to
// the pending set, because a pending resident currently gets "check
// your email" and then nothing ever arrives. Read the route's header
// before widening it. Three rules hold this screen to the ruling:
//
//   • The server decides. This component renders the pending screen
//     only when the 200 body carries status === 'pending_approval'. It
//     never infers it from the address, the property or anything it can
//     see — the client cannot know who is on file, and must not guess.
//   • Everything else falls back to the identical screen, including a
//     500, a dropped connection and a body it cannot parse. Fail-closed
//     is also the quiet direction for a disclosure.
//   • The copy is the server's string, not a second copy of the ruling
//     living here to drift out of step with it.
//
// 🔴 AND NO EMAIL REACHES AN UNKNOWN ADDRESS, which is what stops the
// page being a way to mail strangers. The identical answer is about
// disclosure; send-nothing is about abuse. Different properties, both
// required — an identical screen that still mailed everyone would be
// a spam relay with good manners.

import { useRef, useState } from 'react'
import { TurnstileWidget, type TurnstileHandle } from '../components/TurnstileWidget'

const GOLD = '#C9A227'

export function ClaimForm({ property, company }: { property: string; company: string }) {

  const [email, setEmail] = useState('')
  const [captchaToken, setCaptchaToken] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle')
  // The server's pending copy, or null for the identical screen. Null is
  // the default on every path that is not an explicit pending 200.
  const [pendingMsg, setPendingMsg] = useState<string | null>(null)
  const [error, setError] = useState('')
  const turnstileRef = useRef<TurnstileHandle>(null)

  const registerHref = `/register${property ? `?property=${encodeURIComponent(property)}${company ? `&company=${encodeURIComponent(company)}` : ''}` : ''}`

  async function submit() {
    setError('')
    setPendingMsg(null)
    if (!email.trim()) { setError('Please enter your email address.'); return }
    if (!captchaToken) { setError('Please complete the CAPTCHA challenge below before submitting.'); return }
    setState('sending')
    const token = captchaToken
    // The token is single-use and the route consumes it, so it is
    // cleared on every outcome including the error ones.
    turnstileRef.current?.reset()
    setCaptchaToken(null)
    try {
      const res = await fetch('/api/register/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), property: property, captchaToken: token }),
      })
      // 🔴 ONLY REQUEST-SHAPE FAILURES ARE SURFACED, and none of them
      // depends on whether a record exists: a malformed body, a
      // rejected address, a failed or expired captcha. A user who
      // mistyped or whose challenge went stale needs telling, and
      // telling them leaks nothing about the mailbox.
      //
      // Everything else — 200, a 500, a dropped connection — lands on
      // the identical screen. Surfacing a server error here would be
      // one more bit than a success gives, and the bit would correlate
      // with which branch the server took.
      if (res.status === 400 || res.status === 403 || res.status === 503) {
        const j = await res.json().catch(() => ({} as { message?: string }))
        setError(j.message || 'Please check the address and try again.')
        setState('idle')
        return
      }

      // 🔴 THE ONLY PLACE THE SCREEN CAN DIFFER. A 200 whose body says
      // pending_approval, and nothing else. A parse failure, a missing
      // discriminator, a different status, a non-200 — every one of
      // them leaves pendingMsg null and lands on the identical screen.
      if (res.ok) {
        const j = await res.json().catch(() => ({} as { status?: string; message?: string }))
        if (j?.status === 'pending_approval' && typeof j.message === 'string' && j.message) {
          setPendingMsg(j.message)
        }
      }
    } catch {
      // Identical screen either way. See above.
    }
    setState('sent')
  }

  // 🔴 THE PENDING SCREEN. Reached only when the server said so. It
  // deliberately does NOT offer "Register here" — this person has
  // already registered, and that link is what sent them round the loop
  // the second time. Forgot-password stays: it is the recovery for
  // someone who turns out to have had a login all along, and it says
  // nothing about this property.
  if (state === 'sent' && pendingMsg) {
    return (
      <Shell title="Set up your parking login" subtitle={property}>
        <p style={{ color: GOLD, fontSize: 15, fontWeight: 700, margin: '0 0 10px' }}>
          We have your registration.
        </p>
        {/* The server's string, rendered as text. The ruling's copy
            lives on the server; this is not a second copy of it. */}
        <p style={{ fontSize: 13, margin: '0 0 14px', lineHeight: 1.6 }}>{pendingMsg}</p>
        <p style={{ color: '#888', fontSize: 12, margin: 0, lineHeight: 1.6 }}>
          Nothing to do for now — your office approves new registrations, and the
          email arrives on its own once they do.
        </p>
      </Shell>
    )
  }

  if (state === 'sent') {
    return (
      <Shell title="Set up your parking login" subtitle={property}>
        {/* 🔴 THIS COPY IS THE RULING, VERBATIM, AND IT IS STILL WHAT
            EVERY OTHER INPUT GETS. Identical for a records-bearing
            resident, an unknown address, a staff role, someone who
            already has a login, and every failure. The ONE exception is
            the pending screen above, which the server has to ask for by
            name. Any further edit that makes this conditional widens the
            oracle past the ruling. */}
        <p style={{ color: '#6cc48e', fontSize: 15, fontWeight: 700, margin: '0 0 10px' }}>Check your email.</p>
        <p style={{ fontSize: 13, margin: '0 0 14px', lineHeight: 1.6 }}>
          If your property set you up, your setup link arrives within a few minutes.
        </p>
        <p style={{ fontSize: 13, margin: 0, lineHeight: 1.6 }}>
          No email? <a href={registerHref} style={{ color: GOLD }}>Register here →</a>
        </p>
        <p style={{ color: '#888', fontSize: 12, margin: '14px 0 0', lineHeight: 1.6 }}>
          Already have a login, or had a setup link that expired?{' '}
          <a href="/forgot-password" style={{ color: GOLD }}>Forgot password</a>{' '}
          works even if you never finished setting up.
        </p>
      </Shell>
    )
  }

  return (
    <Shell title="Set up your parking login" subtitle={property}>
      <p style={{ color: '#888', fontSize: 13, margin: '0 0 18px', lineHeight: 1.6 }}>
        Your property has already added its residents and vehicles. Enter your email and
        we will send you a link to finish setting up your login — no forms to fill in.
      </p>

      {error && (
        <div style={{ background: '#3a1a1a', border: '1px solid #b71c1c', borderRadius: 8, padding: '10px 14px', marginBottom: 14 }}>
          <p style={{ color: '#f44336', fontSize: 13, margin: 0 }}>{error}</p>
        </div>
      )}

      <label htmlFor="claim-email" style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
        Your email
      </label>
      <input
        id="claim-email"
        type="email"
        value={email}
        autoComplete="email"
        onChange={e => setEmail(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && state !== 'sending') void submit() }}
        placeholder="you@example.com"
        style={{ width: '100%', padding: '10px 12px', background: '#0f1117', color: '#e2e8f0', border: '1px solid #2a2f3d', borderRadius: 6, fontSize: 14, marginBottom: 16, boxSizing: 'border-box' }}
      />

      <div style={{ marginBottom: 16 }}>
        <TurnstileWidget
          ref={turnstileRef}
          onVerify={setCaptchaToken}
          onExpire={() => setCaptchaToken(null)}
          onError={() => setCaptchaToken(null)}
          action="claim"
        />
      </div>

      <button
        onClick={() => { void submit() }}
        disabled={state === 'sending' || !captchaToken}
        style={{
          background: captchaToken ? GOLD : '#3a3a3a',
          color: captchaToken ? '#1a1a1a' : '#777',
          border: 'none', borderRadius: 6, padding: '11px 20px',
          fontSize: 14, fontWeight: 700, width: '100%',
          cursor: captchaToken && state !== 'sending' ? 'pointer' : 'not-allowed',
        }}>
        {state === 'sending' ? 'Sending…' : 'Email me a setup link'}
      </button>
      {!captchaToken && (
        <p style={{ color: '#777', fontSize: 11, margin: '8px 0 0', textAlign: 'center' }}>
          Complete the check above to continue
        </p>
      )}

      <p style={{ color: '#888', fontSize: 12, margin: '16px 0 0', lineHeight: 1.6 }}>
        Not added by your property yet?{' '}
        <a href={registerHref} style={{ color: GOLD }}>Register here →</a>
      </p>
    </Shell>
  )
}


export function Shell({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main style={{ minHeight: '100vh', background: '#0f1117', color: '#e2e8f0', fontFamily: 'Arial, sans-serif', padding: '40px 20px' }}>
      <div style={{ maxWidth: 460, margin: '0 auto' }}>
        <h1 style={{ color: GOLD, fontSize: 22, fontWeight: 800, margin: '0 0 4px' }}>{title}</h1>
        {subtitle && <p style={{ color: '#aaa', fontSize: 14, fontWeight: 600, margin: '0 0 20px' }}>{subtitle}</p>}
        <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 12, padding: 22, marginTop: subtitle ? 0 : 16 }}>
          {children}
        </div>
      </div>
    </main>
  )
}

