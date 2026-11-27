// B66.5 commit 4.3 — shared portal account-state gating helper.
//
// Encapsulates the standard mount-time gating pattern used by the 3
// customer portals (driver/manager/resident). The CA portal does NOT
// use this helper — its existing companies SELECT at /company_admin
// mount logic is integrated with the billing tab data + uses a slightly
// different SELECT shape; extension lives inline there for parity with
// the established CA pattern.
//
// Pattern enforced:
//   1. SELECT companies row by name (authenticated session client per
//      audit-pass Item 6 — companies RLS Policy 2 permits SELECT to any
//      authenticated user for is_active=true rows).
//   2. Defensive null-check: if the companies row is missing AND the read
//      returned NO error, fail CLOSED — redirect to /account-cancelled.
//      That is the genuine-orphan case: a cancelled company with
//      is_active=false (legacy soft-delete) whose RLS SELECT returns no
//      rows, or a user_roles.company matching nothing.
//
//      🔴 2026-11-26 — a READ ERROR is NOT that case and no longer
//      lands here. The read used to discard its error, so a 42501 on an
//      expiring token was indistinguishable from "no such company" and
//      an active subscriber was told their account was cancelled (A1's
//      main CA, fixed by a hard refresh). A failed read now refreshes
//      the session, retries once, and on a second failure routes to
//      /account-unverified — never the cancelled screen, never a
//      signOut. See app/lib/account-state-read.ts.
//   3. Call gateAccountState — if 'redirect', navigate + signal caller.
//   4. If 'allow_with_banner' (past_due variant only — suspended is now
//      a redirect per the 4.3 era-shift), return banner props for the
//      caller to render <PastDueBanner /> above main portal content.
//   5. If 'allow', return clean.
//
// Caller pattern:
//   const result = await evaluatePortalGate(user.email, roleRow.company)
//   if (result.redirected) return  // helper already navigated
//   // ... continue with portal mount logic
//   // ... render result.pastDueBanner if non-null

import { supabase } from '../supabase'
import {
  gateAccountState,
  type AccountState,
} from './account-state'
import type { PastDueBannerProps } from '../components/PastDueBanner'
import { readCompanyGateRow, unverifiedHref, type GatePortal } from './account-state-read'

/**
 * Which portal is asking, for the failure count. The helper is called
 * from three portals and `userRole` is what distinguishes them; a
 * leasing agent rides the manager portal, so it maps there. Anything
 * unrecognised reports as 'manager' rather than inventing a portal —
 * the count is for locating failures, and a wrong-but-plausible label
 * is worse than the nearest true one.
 */
function portalOf(userRole?: string): GatePortal {
  if (userRole === 'driver') return 'driver'
  if (userRole === 'resident') return 'resident'
  if (userRole === 'company_admin') return 'company_admin'
  return 'manager'
}

export type PortalGateResult =
  | { redirected: true }
  | {
      redirected: false
      pastDueBanner: PastDueBannerProps | null
    }

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://shieldmylot.com'
const UPDATE_PAYMENT_URL = `${APP_URL}/company_admin?tab=billing`

// B66.5.1: userRole threaded through so PastDueBanner can role-gate
// the Update Payment CTA (CA + admin see button; non-CA see CA mailto).
// CA email resolved here via a single lookup so the helper centralizes
// the dunning UI surface infra (each portal would otherwise duplicate
// the SELECT). Fallback to undefined when no CA found — banner handles
// the support@ fallback inline.
export async function evaluatePortalGate(
  companyName: string,
  userRole?: string,
): Promise<PortalGateResult> {
  // 🔴 2026-11-26 — THROUGH readCompanyGateRow, WHICH CAPTURES THE
  // ERROR. The old shape discarded it, so a failure to read became a
  // verdict of cancelled for whichever portal hit it. Same defect as
  // the CA gate, same fix, one implementation.
  const read = await readCompanyGateRow(
    supabase, companyName, portalOf(userRole),
    'id, name, display_name, account_state, past_due_grace_until',
  )

  // We could not establish the state. Neutral page, never the cancelled
  // screen, never a sign-out — the session is what the retry needs.
  if (read.kind === 'unverified') {
    if (typeof window !== 'undefined') {
      window.location.href = unverifiedHref(portalOf(userRole))
    }
    return { redirected: true }
  }

  const companyRow = read.kind === 'row' ? read.row : null

  // Genuinely absent with NO error — fail CLOSED, unchanged. Covers:
  //  • Orphaned user_roles (company name matches no companies row)
  //  • cancelled companies hidden by RLS on is_active=false
  //  • a race between the cron transition and the portal mount
  if (!companyRow || !companyRow.account_state) {
    if (typeof window !== 'undefined') {
      window.location.href = '/account-cancelled'
    }
    return { redirected: true }
  }

  const gate = gateAccountState(companyRow.account_state as AccountState)

  if (gate.kind === 'redirect') {
    if (typeof window !== 'undefined') {
      window.location.href = gate.href
    }
    return { redirected: true }
  }

  // Deactivation arc — effective-active chain check. The company gate
  // above covers the top of the chain (companies.account_state). This
  // call covers everything below: user_roles.is_active,
  // residents.is_active, properties.is_active, and per-property
  // PM-assignment. Helper returns boolean; reason for false is
  // chain-point-agnostic at this layer (the escalation screen
  // surfaces the right contact path based on userRole).
  //
  // RPC failure → fail closed (same posture as the company gate).
  // RPC returns false → redirect to /deactivated with role param so
  // the page can show role-scoped escalation messaging.
  const { data: effectiveActive, error: effErr } = await supabase.rpc('get_my_effective_active')
  if (effErr) {
    if (typeof window !== 'undefined') {
      window.location.href = '/deactivated?reason=rpc_error'
    }
    return { redirected: true }
  }
  if (effectiveActive !== true) {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams()
      if (userRole) params.set('role', userRole)
      window.location.href = `/deactivated?${params.toString()}`
    }
    return { redirected: true }
  }

  if (gate.kind === 'allow_with_banner' && gate.banner === 'past_due') {
    // Compute days remaining from past_due_grace_until; floor at 0 for
    // cron-lag edge cases where grace_until is in the past but cron
    // hasn't transitioned to suspended yet.
    const daysRemaining = companyRow.past_due_grace_until
      ? Math.max(
          0,
          Math.ceil(
            (new Date(companyRow.past_due_grace_until).getTime() - Date.now()) /
              (24 * 60 * 60 * 1000),
          ),
        )
      : 0

    const displayName = companyRow.display_name ?? companyRow.name

    // B66.5.1: resolve CA email for the non-CA mailto fallback. Defensive
    // lookup — single CA per company is canonical (multi-CA uses first
    // by email order); orphan companies (zero CAs) leave caEmail undefined
    // and the banner's support@shieldmylot.com fallback kicks in.
    let caEmail: string | undefined
    if (userRole && userRole !== 'company_admin' && userRole !== 'admin') {
      const { data: caRow } = await supabase
        .from('user_roles')
        .select('email')
        .ilike('company', companyRow.name)
        .eq('role', 'company_admin')
        .order('email', { ascending: true })
        .limit(1)
        .maybeSingle()
      caEmail = caRow?.email as string | undefined
    }

    return {
      redirected: false,
      pastDueBanner: {
        companyName: displayName,
        daysRemainingUntilSuspension: daysRemaining,
        updatePaymentUrl: UPDATE_PAYMENT_URL,
        companyId: companyRow.id,
        userRole,
        caEmail,
      },
    }
  }

  // gate.kind === 'allow' — normal flow, no banner
  return { redirected: false, pastDueBanner: null }
}
