import { NextRequest, NextResponse } from 'next/server'
import { inviteOrigin } from '../../../lib/invite-origin'
import { createSupabaseServiceClient } from '../../../lib/supabase-admin'
import { verifyTurnstile } from '../../../lib/turnstile-verify'
import { guardEmail } from '../../../lib/email-guard'
import { escapeIlikeValue } from '../../../lib/supabase-query-escape'

// ════════════════════════════════════════════════════════════════════
// Phase B.1 — the claim step
// ════════════════════════════════════════════════════════════════════
// A resident whose record already exists but who has no login asks for
// a setup link. Built out of parts that already work:
//
//   inviteUserByEmail  →  /auth/accept?type=invite  (public, OTP
//                         fallback)  →  /reset-password-required  →
//                         session  →  /consent (portal layout gate)  →
//                         the resident portal, their vehicles already
//                         there
//
// 🔴 WHY NOT /api/register/create-user. That route hands a token_hash to
// the BROWSER, which verifyOtps it into a session — the email is never
// verified. Safe for a brand-new address, which owns nothing. NOT safe
// for a records-bearing one: on 2026-10-15 a canary proved it minted a
// session on a resident's record, and for a manager canary the session
// returned get_my_role() = 'manager'. That route now refuses any email
// with a residents or user_roles row, which is precisely why this one
// exists. inviteUserByEmail sends the token to the MAILBOX, so only
// the person who controls the address proceeds.
//
// 🔴 THE RESPONSE IS BYTE-IDENTICAL IN EVERY CASE BUT ONE. Record found
// and invited, record found but already has a login, a staff role, no
// record at all, a failed or short read — all return the same body.
// Otherwise this form is an oracle for "is this person a resident at
// this property", which is a worse disclosure than the dead end it
// replaces.
//
// 🔴 THE ONE EXCEPTION (2026-12-20, ruled): an address with a PENDING
// resident record AT THIS PROPERTY is told its registration is waiting
// for the office. This is a deliberate, scoped reopening of that oracle
// and it should be read as one: a caller who gets that message has
// learned the address is on file here. The ruling accepts that for the
// pending set — today 71 rows — because a pending resident who follows
// their QR link currently gets "check your email" and then nothing ever
// arrives, which is a false assurance with no recovery.
//
// What keeps the hole the size of the ruling and no larger:
//   • It fires ONLY where the old code returned `no_match`. No existing
//     branch changed, so nothing that said SAME_ANSWER yesterday says
//     anything else today.
//   • It requires status='pending' AND the same property. A pending row
//     at another property is not this property's business.
//   • A staff role on the address still wins and still says nothing.
//   • It sends NO invite and creates NO user_roles row — see below.
//   • It still pays the response floor, so the new branch does not also
//     become a timing oracle.
//   • It is audited as its own outcome, so the disclosure is countable.
//
// 🔴 ON DEMAND ONLY. Nothing here is triggered by a load or a batch.
// The resident asks, one address at a time.
//
// ── WHAT DEFENDS THIS ENDPOINT ──────────────────────────────────────
// Three things, and they are the whole list:
//
//   1. TURNSTILE, PER REQUEST, checked before any lookup. A bot cannot
//      probe at all without solving one. This is the per-request cost.
//   2. THE BYTE-IDENTICAL ANSWER. What defeats enumeration — a caller
//      learns nothing from the response in any branch.
//   3. THE uid CHECK. Caps unsolicited invites at ONE PER ADDRESS,
//      EVER: once an auth user exists this route sends nothing more.
//      Bounded by construction rather than by a counter.
//
// 🔴 THERE IS NO RATE-LIMIT COUNTER, DELIBERATELY. One was written and
// removed on 2026-10-15 because it counted the wrong thing: it counted
// audit rows, which exist only after a SUCCESSFUL invite, so a caller
// probing unknown addresses wrote none and was never throttled. It
// capped legitimate repeats — already capped by (3) — and did nothing
// about abuse. A control that does not work is worse than a missing
// one, because it stops anyone looking. Its own gate caught it: the
// ceiling assertion passed because (3) short-circuited first.
//
// If the claim screen ever becomes a bare public form rather than
// something reached through a property QR link and a Turnstile solve,
// a REQUEST-counting store becomes necessary — see
// docs/backlog/claim-rate-limit-counts-successes.md. Not before.

export const runtime = 'nodejs'

/** The body every branch but one returns. */
const SAME_ANSWER = {
  ok: true,
  message:
    'Check your email. If your property set you up, your setup link arrives within a few minutes.',
}

// 🔴 THE ONE OTHER BODY. `status` is the discriminator the client
// branches on; the copy is the ruling verbatim and lives here, on the
// server, rather than in the client, so that the client cannot render
// the pending screen on its own guess about who is on file.
const PENDING_ANSWER = {
  ok: true,
  status: 'pending_approval' as const,
  message:
    "Your registration is waiting for your office's approval. You'll get an email once it's approved.",
}

// 🔴 A RESPONSE FLOOR, BECAUSE THE BRANCHES DO DIFFERENT AMOUNTS OF
// WORK. A records-bearing address costs a residents read, an auth
// lookup, a role insert and an invite over the network; an unknown one
// costs the read and stops. That difference is measurable, and a timing
// difference is an oracle just as surely as a different message.
//
// 🔴 THIS IS A FLOOR, NOT CONSTANT TIME, and the distinction matters:
// every branch takes AT LEAST this long, so the fast paths stop being
// distinguishable — but a slow invite can still exceed it. Constant
// time would mean capping the slow path too, which would mean
// abandoning sends. The floor is the honest 80%; it is not a promise of
// indistinguishability under careful measurement.
const FLOOR_MS = 900
const answer = async (startedAt: number, body: object = SAME_ANSWER) => {
  const elapsed = Date.now() - startedAt
  if (elapsed < FLOOR_MS) await new Promise(r => setTimeout(r, FLOOR_MS - elapsed))
  return NextResponse.json(body)
}

const ACTION = 'RESIDENT_CLAIM_INVITE'

// ════════════════════════════════════════════════════════════════════
// done() — ONE audit row per call, carrying the outcome
// ════════════════════════════════════════════════════════════════════
//
// 🔴 WHY. Before 2026-11-16 this route audited ONLY the success path, so
// its three no-op branches — no matching record, a staff role on the
// address, an address that already has a login — left no trace at all.
// The screen tells the visitor "we have emailed you a link", and for an
// address that already has a login we deliberately send nothing. That
// combination is a false assurance, and it was unmeasurable: the 30 days
// to 11-16 carried 15 refusals from the /register precheck, 12 of them
// from people who already had a login, and ZERO claim rows — which could
// equally mean nobody pressed the button or everybody who pressed it hit
// a silent branch. Those two must stop being the same reading.
//
// Same rule as issue_visitor_pass: exactly one row per call, carrying
// the outcome. One write site, and the gate asserts no bare
// `return answer(` survives, so a branch added later cannot be unlogged.
//
// The write happens BEFORE answer(), so the response floor absorbs its
// latency rather than adding to it — every branch pays the same cost,
// which is what keeps the branches indistinguishable by timing.
//
// Never throws: a failed audit must not turn a successful invite into an
// error, and must not change the single response body.
type ClaimOutcome =
  | 'invite_sent'
  | 'already_has_login'
  | 'staff_role'
  | 'no_match'
  // 🔴 A PENDING RECORD IS NOT A NO-MATCH (2026-12-20). Split out of
  // no_match so the one branch that answers differently is the one
  // branch that can be counted, and so "how often do we disclose
  // membership" has an answer that is a number.
  | 'pending_approval'
  | 'residents_read_failed'
  // 🔴 A PARTIAL READ IS NOT AN ANSWER (2026-12-07). Distinct from
  // no_match on purpose: no_match says "there is no such record", and
  // this says "we did not see the whole table, so we cannot tell."
  // Collapsing the two is the bug that cost 277 Orleans residents their
  // setup link for a day. See the residents read below.
  | 'residents_read_truncated'
  | 'roles_read_failed'
  | 'auth_lookup_failed'
  | 'role_row_failed'
  | 'invite_failed'

async function done(
  db: ReturnType<typeof createSupabaseServiceClient>,
  startedAt: number,
  outcome: ClaimOutcome,
  detail: Record<string, unknown>,
  notes?: string,
  // The response body. Defaults to SAME_ANSWER, so a branch added later
  // is identical unless it says otherwise on purpose.
  body: object = SAME_ANSWER,
) {
  try {
    await db.from('audit_logs').insert({
      user_email: 'resident-claim',
      action: ACTION,
      table_name: 'residents',
      record_id: typeof detail.email === 'string' ? detail.email : null,
      new_values: { outcome, ...detail },
      notes: notes ?? `Claim request: ${outcome}.`,
    })
  } catch (e) {
    console.error('[register/claim] outcome audit failed:', (e as Error).message)
  }
  return answer(startedAt, body)
}

export async function POST(req: NextRequest) {
  const t0 = Date.now()
  let body: { email?: unknown; property?: unknown; captchaToken?: unknown }
  try { body = await req.json() } catch {
    return NextResponse.json({ ok: false, error: 'bad_request', message: 'The request could not be read.' }, { status: 400 })
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const property = typeof body.property === 'string' ? body.property.trim() : ''
  const captchaToken = typeof body.captchaToken === 'string' ? body.captchaToken.trim() : ''

  // Shape errors are NOT part of the identical-answer rule: they say
  // nothing about whether a record exists, and a user who typed a bad
  // address needs to be told.
  if (!email || !property) {
    return NextResponse.json({ ok: false, error: 'bad_request', message: 'Please enter your email address.' }, { status: 400 })
  }
  const guarded = guardEmail(email)
  if (!guarded.ok) {
    return NextResponse.json({ ok: false, error: 'email_rejected', message: guarded.message }, { status: 400 })
  }

  // Public ingress, so the captcha is checked here and server-side —
  // before any lookup, so a bot cannot use this endpoint to enumerate
  // at all, identical answer or not.
  const remoteIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
  const verify = await verifyTurnstile(captchaToken, remoteIp === 'unknown' ? undefined : remoteIp)
  if (!verify.ok) {
    return NextResponse.json(
      { ok: false, error: 'captcha_failed', message: 'CAPTCHA verification failed. Please try again.' },
      { status: verify.reason === 'missing_token' ? 400 : verify.reason === 'network_error' ? 503 : 403 },
    )
  }

  const db = createSupabaseServiceClient()
  const norm = (v: unknown) => String(v ?? '').trim().toLowerCase()

  // ── is there a live record for this address AT THIS PROPERTY? ────
  //
  // 🔴 NARROWED ON EMAIL, AND THE READ IS COUNT-ASSERTED (2026-12-07).
  // THE INCIDENT: this was an UNFILTERED full-table select, matched in
  // Node. PostgREST caps an unfiltered select at 1,000 rows and
  // `residents` had grown to 1,376, so the route silently received 1,000
  // and never saw the other 376. Truncation is in PHYSICAL order, so the
  // rows dropped are the most recently inserted — i.e. the newest bulk
  // batch. Orleans at Fannin Station (batch 76, loaded the evening
  // before) was 0 of 277 visible, and every resident who followed their
  // setup link got `no_match`: the same answer a stranger gets. Alden
  // (62) and Nantucket (20) were partially affected and nobody noticed,
  // because most of each batch happened to fall inside the window.
  // 359 of 1,262 active residents could not claim.
  //
  // WHY EMAIL AND NOT PROPERTY. Narrowing on property would also work
  // today (278 rows), but it scales with the property and would break
  // again at a 1,000-resident property. Email narrows to at most 4 rows
  // — the most any one address holds — so the read size no longer
  // depends on how big A1 gets. It also leaves the PROPERTY comparison
  // in Node on lower(trim(...)), which matters because `property`
  // arrives from a hand-typed QR link and ILIKE is whitespace-strict;
  // the tolerant comparison stays where the tolerant input is.
  //
  // 🔴 escapeIlikeValue IS LOAD-BEARING, not decoration. `_` is a LIKE
  // wildcard, guardEmail does NOT block it, and it is ordinary in real
  // addresses — 44 on file today. Unescaped, `a_b@x.com` would also
  // match `aXb@x.com`, which on this endpoint means matching a DIFFERENT
  // person's record. ILIKE still gives the case-insensitivity the old
  // Node-side lower() provided.
  const { data: residents, error: resErr, count: residentsCount } = await db
    .from('residents')
    .select('id, email, name, unit, property, company, is_active, status', { count: 'exact' })
    .ilike('email', escapeIlikeValue(email))
  if (resErr) {
    console.error('[register/claim] residents read failed:', resErr)
    return done(db, t0, 'residents_read_failed', { email, property, ip: remoteIp })
  }
  // 🔴 THE ASSERTION THAT MAKES THE ABOVE UNREPEATABLE. A short read must
  // never fall through to the matcher, because a matcher over part of the
  // table answers "no such record" when the truth is "we did not look at
  // all of it". Fail loud and audited instead; the response body is still
  // SAME_ANSWER, so the caller learns nothing either way.
  const rowsRead = (residents ?? []).length
  if (residentsCount !== null && rowsRead !== residentsCount) {
    console.error('[register/claim] residents read TRUNCATED —', rowsRead, 'of', residentsCount)
    return done(db, t0, 'residents_read_truncated', {
      email, property, ip: remoteIp, rows_read: rowsRead, rows_expected: residentsCount,
    })
  }
  const match = (residents ?? []).find(r =>
    norm(r.email) === email && norm(r.property) === norm(property)
    && r.is_active === true && r.status === 'active')

  // ── the ONE branch that answers differently ──────────────────────
  //
  // 🔴 THIS SITS INSIDE THE OLD no_match PATH ON PURPOSE. Everything
  // above is untouched: an active record still gets the invite, a staff
  // role still gets silence, a failed or short read still fails closed.
  // The only calls that can reach here are the ones that used to get
  // `no_match`, so no branch that was identical yesterday stopped being
  // identical today.
  //
  // WHAT IT IS FOR. A resident whose office has not approved them yet
  // follows the property QR link, is told "check your email", and then
  // nothing ever arrives — there is no approval email on that path and
  // no way for them to tell waiting from broken. 71 rows are in that
  // state today, all of them is_active=false.
  //
  // 🔴 NO INVITE AND NO ROLE ROW, AND THIS RETURNS BEFORE BOTH. A
  // pending resident is one the office has NOT approved. The invite path
  // below writes user_roles.role='resident' and sends a setup link; doing
  // that here would hand portal access to someone whose approval is the
  // thing they are being told to wait for, and would make the approve
  // button meaningless. The message is the entire change.
  //
  // 🔴 status='pending' ONLY, not `!is_active`. All 71 pending rows are
  // is_active=false today, but 43 rows are status='active' with
  // is_active=false (the resident-deactivation cascade — see
  // docs/backlog/report-20261220_addon2_two_red_gates_and_the_68_rows.md),
  // and a departed resident must NOT be told their registration is
  // waiting for approval. Keying on the status is keying on the fact;
  // keying on is_active would be keying on a correlation.
  if (!match) {
    const pending = (residents ?? []).find(r =>
      norm(r.email) === email && norm(r.property) === norm(property)
      && norm(r.status) === 'pending')

    if (pending) {
      // 🔴 A STAFF ROLE STILL WINS, AND STILL SAYS NOTHING. One address
      // can hold a staff role beside a resident record — amandacanchol
      // held a dead manager role next to a live resident record for two
      // months. The active path refuses that case; so does this one,
      // rather than confirming a property to an address that carries
      // staff authority.
      const { data: pendingRoles, error: pendingRoleErr } = await db
        .from('user_roles').select('role')
        .ilike('email', escapeIlikeValue(pending.email as string))

      // 🔴 FAIL CLOSED, AND "DON'T KNOW" IS NOT "NO". A read error here
      // means we cannot tell whether this address carries staff
      // authority, which is not the same as knowing it does not. The
      // generic answer is the safe direction for a disclosure, so an
      // unreadable roles table costs this person the better message and
      // nothing else.
      if (pendingRoleErr) {
        console.error('[register/claim] user_roles read failed on the pending path:', pendingRoleErr)
        return done(db, t0, 'roles_read_failed', { email, property, ip: remoteIp, path: 'pending' })
      }

      const pendingStaff = (pendingRoles ?? []).filter(r => String(r.role) !== 'resident')
      if (pendingStaff.length > 0) {
        console.warn(`[register/claim] ${email} is pending at ${property} but carries a staff role — generic answer`)
        return done(db, t0, 'staff_role', {
          email, property: pending.property, resident_id: pending.id, ip: remoteIp,
          staff_roles: pendingStaff.map(r => String(r.role)), path: 'pending',
        }, `Claim: ${email} has a pending record but carries a staff role, so the generic answer was returned.`)
      }

      return done(db, t0, 'pending_approval', {
        email, property: pending.property, unit: pending.unit ?? null,
        resident_id: pending.id, ip: remoteIp,
      }, `Claim: ${email} has a PENDING record at ${pending.property}${pending.unit ? ` unit ${pending.unit}` : ''}, so the waiting-for-approval message was shown. No invite sent and no role row created. 🔴 This response discloses that the address is on file at this property.`,
        PENDING_ANSWER)
    }

    return done(db, t0, 'no_match', { email, property, ip: remoteIp })
  }

  // 🔴 A STAFF ROLE ON THIS ADDRESS → SEND NOTHING. One address can
  // hold a resident record AND a staff role; amandacanchol@gmail.com
  // held a dead manager role beside a live resident record for two
  // months. A claim link must never mint or invite on an address that
  // carries staff authority, even when a matching resident record
  // exists — the claim path writes role:'resident', and a second row is
  // impossible anyway under user_roles_lower_email_uidx, so the attempt
  // would either fail or shadow a staff identity. Refused with the
  // identical answer.
  // escapeIlikeValue (2026-12-07): same lookup, same wildcard exposure as
  // the residents read above. Unescaped, a record whose address contains
  // `_` would be checked for staff authority against a PATTERN, so
  // `a_b@x.com` would pull in `aXb@x.com`'s roles too — refusing a
  // legitimate claim as `staff_role` on a different person's role, or
  // missing one. Latent rather than live: 44 addresses on file contain
  // `_` and 0 collide today. Fixed with the incident because it is the
  // same mistake in the same file.
  const { data: anyRole, error: roleErr } = await db
    .from('user_roles').select('role')
    .ilike('email', escapeIlikeValue(match.email as string))
  if (roleErr) {
    console.error('[register/claim] user_roles read failed:', roleErr)
    return done(db, t0, 'roles_read_failed', { email, property, ip: remoteIp })
  }
  const staff = (anyRole ?? []).filter(r => String(r.role) !== 'resident')
  if (staff.length > 0) {
    console.warn(`[register/claim] ${email} holds a staff role (${staff.map(r => r.role).join(', ')}) — no invite sent`)
    return done(db, t0, 'staff_role', {
      email, property: match.property, resident_id: match.id, ip: remoteIp,
      staff_roles: staff.map(r => String(r.role)),
    }, `Claim refused: ${email} carries a staff role, so no invite was sent.`)
  }

  // 🔴 Already has a login → send nothing. inviteUserByEmail would fail
  // for an existing user anyway, and re-inviting someone who can
  // already sign in is how an account gets a surprise password reset.
  // They go to /login or /forgot-password; the answer does not say so,
  // because saying so would confirm the address.
  const { data: uid, error: lookErr } = await db.rpc('get_auth_user_id_by_email', { p_email: email })
  if (lookErr) {
    console.error('[register/claim] auth lookup failed:', lookErr)
    return done(db, t0, 'auth_lookup_failed', { email, property: match.property, ip: remoteIp })
  }
  if (uid) {
    console.info(`[register/claim] ${email} already has a login — no invite sent`)
    // 🔴 The screen has just told this person an email is coming, and
    // nothing will arrive. That is the case this outcome exists to make
    // countable; the deferred mailbox notice is the fix.
    return done(db, t0, 'already_has_login', {
      email, property: match.property, unit: match.unit ?? null,
      resident_id: match.id, ip: remoteIp,
    }, `Claim no-op: ${email} already has a login, so no setup link was sent. The screen still promised one.`)
  }

  // ── the role row, BEFORE the invite ─────────────────────────────
  // 🔴 ALL 35 of the current claim population have NO user_roles row
  // (measured 2026-10-15). get_my_role() returns NULL without one, so
  // claiming the account alone would land every one of them in a blank
  // portal — they would set a password and see nothing.
  //
  // Created BEFORE the invite on purpose: an inert row whose invite
  // later failed is harmless and is reused by the next attempt, whereas
  // an accepted invite with no role row is the blank portal. Every
  // value is derived from the residents row — nothing is invented, the
  // same discipline as the amandacanchol one-off.
  //
  // Not through insert_user_role(): that RPC is granted to
  // `authenticated` and carries its own caller-role guard, which a
  // service_role call does not satisfy.
  const existingRole = anyRole ?? []
  if (existingRole.length === 0) {
    const ins = await db.from('user_roles').insert({
      email: match.email,
      role: 'resident',
      company: match.company,
      property: [match.property],
      is_active: true,
    }).select('id').single()
    if (ins.error) {
      // 23505 = someone claimed concurrently and won the unique index.
      // That is fine: the row exists, which is all this step wanted.
      if (ins.error.code !== '23505') {
        console.error(`[register/claim] could not create the resident role row for ${email} — refusing to invite into a blank portal:`, ins.error)
        return done(db, t0, 'role_row_failed', {
          email, property: match.property, resident_id: match.id, ip: remoteIp,
          code: ins.error.code ?? null,
        })
      }
    }
  }

  // ── the invite ──────────────────────────────────────────────────
  // The vehicle COUNT, never a plate. Enough for the recipient to
  // recognise the record as theirs; nothing a wrong recipient could use.
  const { count: vehicleCount } = await db
    .from('vehicles').select('*', { count: 'exact', head: true })
    .ilike('resident_email', match.email as string).eq('is_active', true)

  // 🔴 Never new URL(req.url).origin — see app/lib/invite-origin.ts.
  // This route was the one of four invite senders that fell back to the
  // request, which on a preview deployment puts a preview URL in a
  // resident's inbox.
  const origin = inviteOrigin()
  const { error: invErr } = await db.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${origin}/reset-password-required`,
    // 🔴 PROPERTY AND UNIT, NEVER A PLATE. If the customer typo'd the
    // address this email reaches a stranger, and they must be able to
    // tell it is not theirs — while learning nothing about a vehicle.
    // The typo risk is an attestation risk, accepted; this is what
    // bounds it.
    // 🔴 These render only once the shared Invite template carries a
    // conditional block for them — see the report. Until then the
    // email is the standard invite and these are inert metadata, which
    // is a cosmetic gap and not a functional one.
    data: {
      claim_property: match.property,
      claim_unit: match.unit ?? null,
      claim_vehicle_count: vehicleCount ?? 0,
    },
  })
  if (invErr) {
    console.error(`[register/claim] invite failed for ${email}:`, invErr)
    return done(db, t0, 'invite_failed', {
      email, property: match.property, resident_id: match.id, ip: remoteIp,
    })
  }

  return done(db, t0, 'invite_sent', {
    email, property: match.property, unit: match.unit ?? null,
    resident_id: match.id, ip: remoteIp,
    role_row: (existingRole ?? []).length === 0 ? 'created' : 'already_present',
  }, `Setup link sent to ${email} for ${match.property}${match.unit ? ` unit ${match.unit}` : ''}. Requested from ${remoteIp}.`)
}
