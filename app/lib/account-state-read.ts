// ════════════════════════════════════════════════════════════════════
// account-state-read — read the gate row, and never guess when it fails
// ════════════════════════════════════════════════════════════════════
//
// 🔴 THE INCIDENT THIS CLOSES. On 2026-11-26 A1's main company admin
// landed on /account-cancelled. A hard refresh fixed it; the other A1
// company admin and a manager signed in normally, and A1's
// account_state was 'active' throughout. The cause was eight lines in
// the gate:
//
//     const { data: companyRow } = await supabase            // error DISCARDED
//       .from('companies').select(...).ilike('name', co).maybeSingle()
//     if (!companyRow || !companyRow.account_state) {
//       window.location.href = '/account-cancelled'           // fail closed
//     }
//
// Proven by execution 2026-11-26: a request carrying no usable token
// gets `42501 permission denied for table companies` — data null, and
// the error thrown away — so a failure to READ became a verdict of
// CANCELLED. That a hard refresh cured it is itself the evidence: the
// second read succeeded, so the first failed for a reason a refreshed
// token fixes.
//
// 🔴 The fail-closed branch never signed the user out, which is why the
// refresh worked at all — the session was still there. So the recovery
// the admin performed by hand is the recovery this performs itself.
//
// Nothing here is cached. account_state is never written to
// localStorage, sessionStorage or any service worker (there is none);
// the only cached company values are tier/name/logo/support fields, and
// the gate does not read them.
//
// WHAT IS DELIBERATELY UNCHANGED (Jose, 2026-11-26): a row that is
// genuinely absent with NO error still routes to /account-cancelled.
// That covers the orphaned user_roles and legacy soft-delete cases, and
// it is not what happened here.

import type { SupabaseClient } from '@supabase/supabase-js'

export interface CompanyGateRow {
  id: number
  name: string
  display_name: string | null
  account_state: string | null
  past_due_grace_until: string | null
  bulk_onboarding_enabled?: boolean | null
}

export type AccountStateRead =
  /** The row was read. Gate on account_state exactly as before. */
  | { kind: 'row'; row: CompanyGateRow }
  /** No row and no error: a real orphan. Terminal, as ruled. */
  | { kind: 'absent' }
  /** The read FAILED. Not a verdict — we do not know the state. */
  | { kind: 'unverified'; code: string }

/** Which portal asked, so a counted failure says where it happened. */
export type GatePortal = 'company_admin' | 'manager' | 'driver' | 'resident'

export const ACCOUNT_UNVERIFIED_PATH = '/account-unverified'

/** Neutral destination. Carries the portal so its retry can come back. */
export function unverifiedHref(portal: GatePortal): string {
  return `${ACCOUNT_UNVERIFIED_PATH}?from=${encodeURIComponent(portal)}`
}

/**
 * 🔴 Best-effort, and it has a known blind spot worth naming: the write
 * needs a working session, which is exactly what a read failure may
 * mean we lack. Verified 2026-11-26 that `authenticated` may INSERT
 * into audit_logs and `anon` is refused with 42501 — so this lands
 * whenever the retry recovered the session (the common case) and may
 * not when the failure was total. It never throws, because a failed
 * count must not become a failed login.
 */
async function countFailure(
  supabase: SupabaseClient,
  portal: GatePortal,
  code: string,
  recovered: boolean,
  email?: string | null,
): Promise<void> {
  try {
    await supabase.from('audit_logs').insert({
      user_email: email ?? null,
      action: 'ACCOUNT_STATE_READ_FAILED',
      table_name: 'companies',
      new_values: { portal, code, retried: true, recovered },
      notes: recovered
        ? `Account-state read failed (${code}) in the ${portal} portal and SUCCEEDED on retry after refreshSession. The user was not shown the cancelled screen.`
        : `Account-state read failed (${code}) in the ${portal} portal and failed again after refreshSession. The user was sent to ${ACCOUNT_UNVERIFIED_PATH}, not the cancelled screen.`,
    })
  } catch (e) {
    console.error('[account-state] could not record the read failure:', (e as Error).message)
  }
}

/**
 * Read the company's gate row, distinguishing a failure to read from an
 * answer. On error: refresh the session and retry ONCE.
 *
 * `columns` is passed in because the CA portal rides
 * bulk_onboarding_enabled along on this same query.
 */
export async function readCompanyGateRow(
  supabase: SupabaseClient,
  companyName: string,
  portal: GatePortal,
  columns: string,
  email?: string | null,
): Promise<AccountStateRead> {
  const attempt = () =>
    supabase.from('companies').select(columns).ilike('name', companyName).maybeSingle()

  const first = await attempt()
  if (!first.error) {
    return first.data
      ? { kind: 'row', row: first.data as unknown as CompanyGateRow }
      : { kind: 'absent' }
  }

  // 🔴 A read error is not an answer. Refresh and ask once more — this
  // is the hard refresh the admin did by hand on 11-26.
  const firstCode = first.error.code ?? 'unknown'
  try {
    await supabase.auth.refreshSession()
  } catch (e) {
    console.error('[account-state] refreshSession threw:', (e as Error).message)
  }

  const second = await attempt()
  if (!second.error) {
    await countFailure(supabase, portal, firstCode, true, email)
    return second.data
      ? { kind: 'row', row: second.data as unknown as CompanyGateRow }
      : // 🔴 Recovered the session and the row is genuinely not there.
        // That is the orphan case and it is terminal, as ruled.
        { kind: 'absent' }
  }

  const code = second.error.code ?? firstCode
  await countFailure(supabase, portal, code, false, email)
  return { kind: 'unverified', code }
}
