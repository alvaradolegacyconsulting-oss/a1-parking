import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { Barlow, Barlow_Condensed, IBM_Plex_Mono } from 'next/font/google'

// ════════════════════════════════════════════════════════════════════
// /residents — public resident-facing explainer (2026-12-14)
// ════════════════════════════════════════════════════════════════════
//
// The resident counterpart to /operators: the link A1 and its property
// managers send when they introduce ShieldMyLot to a community. Static
// content only — no form, no state, no data read, nothing to submit.
//
// 🔴 SERVER COMPONENT, deliberately, and this is the one place it
// diverges from /operators. /operators is a client component because it
// carries the lead form, which costs it two things this page cannot
// afford to lose:
//
//   1. It cannot `export const metadata`, so it silently inherits the
//      root layout's "Texas Parking Enforcement Platform" title and OG
//      block. That is the right title for an operator landing page and
//      the wrong one for a resident who was sent a link by their
//      leasing office.
//   2. Its copy only exists after hydration. That already bit it once:
//      useSearchParams() forced a Suspense bailout and the page came
//      back to a crawler as a 200 with an empty shell. Rendering on the
//      server is why the route-exposure gate can assert this page's
//      COPY rather than its status code.
//
// 🔴 PHONE IS THE PRIMARY VIEW. Most residents open this from a text or
// an email, so every grid is `auto-fit` with a minmax floor — it
// collapses to one column on its own rather than waiting for a media
// query, and there is no fixed width anywhere that can force a
// horizontal scroll at 390px.
//
// 🔴 NO QR CODE AND NO /claim LINK. Claim links are property-specific
// (/claim?property=…&company=…) and a resident gets theirs from their
// own property's flyer. A generic link here would send every reader to
// a door that cannot resolve a property, which is exactly the
// "incomplete or out of date" dead end the claim-link gate exists to
// catch. Step 01 points at the flyer, on purpose.
//
// Fonts are next/font/google rather than the comp's <link>: Next
// self-hosts them at build time, so a resident on a phone makes no
// request to fonts.googleapis.com and sees no flash of fallback text.

const barlow = Barlow({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--rz-sans',
  display: 'swap',
})
const barlowCondensed = Barlow_Condensed({
  subsets: ['latin'],
  weight: ['600', '700'],
  variable: '--rz-cond',
  display: 'swap',
})
const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['500'],
  variable: '--rz-mono',
  display: 'swap',
})

const NAVY = '#0E2434'
const NAVY_PANEL = '#16354B'
const GOLD = '#BA9233'
const GOLD_LIGHT = '#D9AE45'
const CREAM = '#F4F2EC'
const INK = '#2B3F4E'

// Indexable, like /operators: no noindex, and app/robots.ts already
// allows this path under its '/' rule.
export const metadata: Metadata = {
  title: 'ShieldMyLot for residents',
  description: 'Register your vehicles, create visitor passes and manage your parking from your phone.',
  openGraph: {
    title: 'ShieldMyLot for residents',
    description: 'Register your vehicles, create visitor passes and manage your parking from your phone.',
    url: 'https://shieldmylot.com/residents',
    siteName: 'ShieldMyLot',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ShieldMyLot for residents',
    description: 'Register your vehicles, create visitor passes and manage your parking from your phone.',
  },
}

// Two cards carry an asterisk because the feature is tier- or
// property-gated (spaces, guest authorizations). The footnote under the
// grid is what keeps this page from promising a resident something
// their community has not bought.
const CAPABILITIES: [string, string][] = [
  [
    'Register your vehicles',
    'Add each car you park at home: plate, make, model and color. Your office approves it, and you can see whether it’s pending, approved or declined.',
  ],
  [
    'Visitor passes',
    'Having someone over? Create a pass for their car in a minute. Your community sets how often the same car can visit, so visitor parking stays fair for everyone.',
  ],
  [
    'Update a plate',
    'Got new plates or a temporary tag? Update the plate on your vehicle. Your old plate stays valid while the office reviews the change.',
  ],
  [
    'Request a parking space*',
    'If your community assigns spaces, such as carports or garages, request one and see your assigned space once it’s approved.',
  ],
  [
    'Longer-stay guests*',
    'Family staying for a while? Request an authorized guest for their car and the dates they’ll be here. Your office approves it.',
  ],
  [
    'See where things stand',
    'Your vehicles, passes, space and requests in one place, with their status. No more wondering whether the office got your form.',
  ],
]

const STEPS: [string, string, string][] = [
  [
    '01',
    'Scan the code',
    'Scan the “Set Up Your Login” QR code posted at your community, or use the link your leasing office sent you.',
  ],
  [
    '02',
    'Enter your email',
    'Use the email your leasing office has on file. We’ll send you a setup link within a few minutes. Check your spam folder if you don’t see it.',
  ],
  [
    '03',
    'Set your password',
    'Open the link, choose a password, and check that your vehicles are listed correctly. That’s it, you’re set up.',
  ],
]

const GOOD_TO_KNOW: [string, string][] = [
  [
    'Your privacy',
    'Tow drivers checking the lot see a plate and whether it’s authorized. They never see your name, unit number or contact details.',
  ],
  [
    'Nothing to download',
    'ShieldMyLot works in your phone’s web browser. Sign in at shieldmylot.com from any phone or computer.',
  ],
  [
    'Forgot your password?',
    'Tap “Forgot password” on the sign-in page. Open the reset email right away, on the same phone or computer you requested it from.',
  ],
  [
    'Questions?',
    'Your leasing office manages your parking account, so they’re the best people to help with approvals, spaces and anything else.',
  ],
]

export default function ResidentsPage() {
  return (
    <main
      className={`${barlow.variable} ${barlowCondensed.variable} ${plexMono.variable}`}
      style={{
        background: NAVY,
        color: '#FFFFFF',
        fontFamily: 'var(--rz-sans), system-ui, sans-serif',
        minHeight: '100vh',
      }}
    >
      <style>{`
        .rz-wrap { max-width: 1280px; margin: 0 auto; padding-left: clamp(20px,6vw,80px); padding-right: clamp(20px,6vw,80px); box-sizing: border-box; }
        .rz-section { padding-top: 72px; padding-bottom: 72px; }
        .rz-cond { font-family: var(--rz-cond), 'Barlow Condensed', system-ui, sans-serif; font-weight: 700; text-transform: uppercase; }
        .rz-kicker { font-family: var(--rz-mono), ui-monospace, monospace; font-weight: 500; text-transform: uppercase; }
        .rz-h1 { font-size: clamp(48px,7vw,88px); line-height: 0.92; max-width: 900px; margin: 22px 0 0; }
        .rz-h2 { font-size: clamp(36px,4.5vw,52px); line-height: 1; margin: 0; }
        .rz-lede { font-size: clamp(18px,2vw,23px); line-height: 1.5; }
        /* auto-fit + a minmax floor collapses to one column on a phone
           without a media query, and cannot overflow 390px. */
        .rz-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(280px,1fr)); gap: 24px; margin-top: 36px; }
        .rz-steps { display: grid; grid-template-columns: repeat(auto-fit,minmax(240px,1fr)); gap: 28px; margin-top: 36px; }
        .rz-card { background: #FFFFFF; border-top: 5px solid ${GOLD}; padding: 26px 24px 28px; }
        .rz-card-plain { background: #FFFFFF; padding: 24px; }
        .rz-card-h { font-size: 28px; line-height: 1.05; }
        .rz-body { margin-top: 10px; font-size: 18px; line-height: 1.5; color: ${INK}; }
        .rz-btn { display: inline-flex; align-items: center; min-height: 54px; letter-spacing: 0.04em; text-transform: uppercase; text-decoration: none; }
        /* NavBar is sticky top:0 for a SIGNED-IN resident, so an anchor
           jump would otherwise land the heading underneath it. Costs an
           anonymous reader nothing — they get no nav bar at all. */
        #features, #start { scroll-margin-top: 80px; }
      `}</style>

      {/* Masthead: shield + wordmark, linked home — the same single mark
          /operators uses. Not a nav bar. */}
      <div
        className="rz-wrap"
        style={{
          paddingTop: 22,
          paddingBottom: 22,
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          borderBottom: '1px solid #1E3E54',
        }}
      >
        {/* next/link, not a bare <a>: the masthead points at an
            in-app route, and @next/next/no-html-link-for-pages is an
            eslint ERROR. /operators trips exactly this rule today. */}
        <Link href="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 12, textDecoration: 'none', color: 'inherit' }}>
          {/* /brand/shieldmylot-shield.png — the platform shield. NOT
              /logo.jpeg, which is A1 Wrecker's lion, a customer's mark.
              The comp's /icon512.png is a placeholder and does not exist
              in public/. Intrinsic ratio is 148x160. */}
          <Image src="/brand/shieldmylot-shield.png" alt="ShieldMyLot" width={37} height={40} priority style={{ height: 40, width: 'auto', display: 'block' }} />
          <span className="rz-cond" style={{ fontSize: 24, lineHeight: 1 }}>
            ShieldMyLot<span style={{ fontSize: 10, verticalAlign: 'super' }}>&trade;</span>
          </span>
        </Link>
      </div>

      {/* ── Hero ──────────────────────────────────────────────────── */}
      <div className="rz-wrap" style={{ paddingTop: 72, paddingBottom: 76 }}>
        <div className="rz-kicker" style={{ fontSize: 13, letterSpacing: '0.16em', color: GOLD_LIGHT }}>
          For residents
        </div>
        <h1 className="rz-cond rz-h1">
          Your parking, <span style={{ color: GOLD_LIGHT }}>handled from your phone.</span>
        </h1>
        <p className="rz-lede" style={{ margin: '28px 0 0', color: '#D3DFE8', maxWidth: 760 }}>
          Your community uses ShieldMyLot to manage resident and visitor parking. Register your vehicles,
          give your guests a pass, and see where everything stands, without calling the office or filling
          out paper forms.
        </p>
        <div style={{ marginTop: 36, display: 'flex', flexWrap: 'wrap', gap: 14 }}>
          <a className="rz-btn rz-cond" href="#start" style={{ padding: '0 30px', background: GOLD, color: NAVY, fontSize: 23 }}>
            How to get started
          </a>
          <a
            className="rz-btn rz-cond"
            href="#features"
            style={{ padding: '0 26px', border: '2px solid #5A7A90', color: '#FFFFFF', fontSize: 21, fontWeight: 600 }}
          >
            What you can do
          </a>
        </div>
      </div>

      {/* ── What you can do ───────────────────────────────────────── */}
      <div id="features" style={{ background: CREAM, color: NAVY }}>
        <div className="rz-wrap rz-section">
          <h2 className="rz-cond rz-h2">What you can do</h2>
          <p style={{ margin: '14px 0 0', fontSize: 20, lineHeight: 1.45, color: INK, maxWidth: 720 }}>
            All from your phone&rsquo;s browser, any time of day.
          </p>
          <div className="rz-grid">
            {CAPABILITIES.map(([heading, body]) => (
              <div key={heading} className="rz-card">
                <div className="rz-cond rz-card-h">{heading}</div>
                <div className="rz-body">{body}</div>
              </div>
            ))}
          </div>
          <p style={{ margin: '22px 0 0', fontSize: 16, lineHeight: 1.45, color: '#4A5D6B' }}>
            * Available if your community offers it.
          </p>
        </div>
      </div>

      {/* ── Getting started ───────────────────────────────────────── */}
      <div id="start" className="rz-wrap rz-section">
        <h2 className="rz-cond rz-h2">Getting started</h2>
        <div className="rz-steps">
          {STEPS.map(([num, heading, body]) => (
            <div key={num} style={{ borderTop: `3px solid ${GOLD}`, paddingTop: 20 }}>
              <div className="rz-cond" style={{ fontSize: 46, lineHeight: 1, color: GOLD_LIGHT }}>{num}</div>
              <div className="rz-cond" style={{ marginTop: 12, fontSize: 25 }}>{heading}</div>
              <div style={{ marginTop: 8, fontSize: 18, lineHeight: 1.5, color: '#E8EEF3' }}>{body}</div>
            </div>
          ))}
        </div>
        {/* The dead end this paragraph exists for is real and measured:
            on Dec 7 three Orleans residents asked for a setup link and
            got nothing back, because the address the office had on file
            was not the one they typed. Telling them to ask the office,
            or to register fresh, is the only route out of it that does
            not require somebody to notice on their behalf. */}
        <div style={{ marginTop: 36, background: NAVY_PANEL, padding: '22px 26px', fontSize: 18, lineHeight: 1.5, color: '#E8EEF3', maxWidth: 900 }}>
          <span style={{ fontWeight: 600, color: '#FFFFFF' }}>No setup email?</span> Your office may have a
          different email on file for you. Ask them to check it, or register as a new resident from the same
          page and your office will approve you.
        </div>
      </div>

      {/* ── Good to know ──────────────────────────────────────────── */}
      <div style={{ background: CREAM, color: NAVY }}>
        <div className="rz-wrap rz-section">
          <h2 className="rz-cond rz-h2">Good to know</h2>
          <div className="rz-grid">
            {GOOD_TO_KNOW.map(([heading, body]) => (
              <div key={heading} className="rz-card-plain">
                <div className="rz-kicker" style={{ fontSize: 12, letterSpacing: '0.14em', color: '#8A6A1F' }}>{heading}</div>
                <div className="rz-body">{body}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* One outbound link, in the footer, as designed. */}
      <div
        className="rz-wrap"
        style={{
          paddingTop: 30,
          paddingBottom: 30,
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          borderTop: `4px solid ${GOLD}`,
        }}
      >
        <div className="rz-kicker" style={{ fontSize: 12, letterSpacing: '0.1em', color: '#9FB3C2' }}>
          ShieldMyLot&trade; &middot; Parking management for Texas communities
        </div>
        <a
          className="rz-cond"
          href="https://shieldmylot.com"
          style={{ fontSize: 22, fontWeight: 600, letterSpacing: '0.03em', textDecoration: 'none', color: GOLD_LIGHT }}
        >
          shieldmylot.com
        </a>
      </div>
    </main>
  )
}
