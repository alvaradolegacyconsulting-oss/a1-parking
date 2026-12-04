// ════════════════════════════════════════════════════════════════════
// /claim — the separate door for a bulk-loaded property
// ════════════════════════════════════════════════════════════════════
// Ruled 2026-10-15. The normal QR /register flow is UNCHANGED for
// everyone, and its tokenless-card handoff stays as the safety net for
// anyone who arrives there instead. This is an ADDITIONAL entry point
// the CA prints as its own flyer for a property it bulk-loaded.
//
// ── WHY ?property= AND NOT A TOKEN ──────────────────────────────────
// 🔴 No property token exists in this codebase. Every property QR link
// today is /register?property=<name>&company=<name> (manager/page.tsx,
// company_admin/page.tsx). This page reuses that exact shape so the
// CA's existing QR generator can emit it, and so the "Register here →"
// fallback lands on the SAME property the flyer was for.
//
// A token would add nothing to the EMAIL side: the form returns one
// answer to every address and mails no unknown one, so guessing a
// property name buys an attacker the same blank screen. What a token
// WOULD buy is revokeability of a printed flyer, which is a real but
// separate want — reported, not assumed.
//
// ── 🔴 SERVER COMPONENT SINCE 2026-12-04 ────────────────────────────
// It was a client component that read the param with useSearchParams
// and handed it straight to the claim route. Two hand-typed links
// arrived during the A1 rollout as `Nantucket$20 ats20Fannins20Station`
// and `Nantucket520`; neither names a property, and the claim route's
// `no_match` branch returns the same "check your email" body as a
// success. Those residents were told a link was coming and waited.
//
// The link is now resolved HERE, before anything renders, for three
// reasons a client-side check could not give:
//   • the HTML on the wire is already right — no blank frame, and no
//     flash of a form the visitor is not going to be allowed to use;
//   • no JavaScript is needed to see the refusal;
//   • no new public endpoint, so nothing new to rate-limit and no
//     property-name oracle reachable by anything but this page.
// `verify:flyer` is what caught the client-side version: it asserts the
// property name appears in the SERVER-RENDERED html, which a useEffect
// cannot satisfy.

import { ClaimForm, Shell } from './ClaimForm'
import { resolveClaimLink } from '../lib/claim-link-resolve'

export const runtime = 'nodejs'
// The param decides what renders, so there is nothing to cache.
export const dynamic = 'force-dynamic'

const GOLD = '#C9A227'

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''))

export default async function ClaimPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  // Next 16 — searchParams is a Promise. Always await.
  const sp = await searchParams
  const rawProperty = one(sp.property).trim()
  const rawCompany = one(sp.company).trim()

  // A flyer printed without the property is a broken flyer, and the
  // claim route would answer it with "Please enter your email address" —
  // advice the visitor cannot act on. Say the real thing instead. This
  // screen predates the resolver and keeps its own wording, because
  // "missing" and "does not match anything" are different mistakes for
  // whoever printed it.
  if (!rawProperty) {
    return (
      <Shell title="This setup link is incomplete">
        <p style={{ fontSize: 13, margin: '0 0 14px', lineHeight: 1.6 }}>
          This link is missing its property, so we cannot tell which community you are
          setting up for. Check the flyer or QR code from your property, or ask the
          office to send it again.
        </p>
        <p style={{ fontSize: 13, margin: 0, lineHeight: 1.6 }}>
          You can also <a href="/register" style={{ color: GOLD }}>register here →</a>
        </p>
      </Shell>
    )
  }

  const link = await resolveClaimLink(rawProperty, rawCompany)

  // 🔴 THE LINK DOES NOT NAME ONE ACTIVE PROPERTY. Ruled 2026-12-04.
  // No email form, and deliberately NO "Register here →": every other
  // branch offers it, but forwarding a garbled property into /register
  // just moves the dead end one page along. The QR code at the office is
  // the only instruction that actually recovers this.
  if (link.kind === 'bad_link') {
    return (
      <Shell title="Setup link not recognized">
        <p style={{ fontSize: 13, margin: 0, lineHeight: 1.6 }}>
          This setup link is incomplete or out of date. Please scan the &ldquo;Set Up Your
          Login&rdquo; QR code at your leasing office.
        </p>
      </Shell>
    )
  }

  // `resolved` → the canonical name from the database.
  // `unverified` → our read failed, which is not a verdict about their
  // link. Behave exactly as before this check existed and let them
  // submit; the claim route is already safe for a name it cannot match.
  return (
    <ClaimForm
      property={link.kind === 'resolved' ? link.property : rawProperty}
      company={link.kind === 'resolved' ? link.company : rawCompany}
    />
  )
}
