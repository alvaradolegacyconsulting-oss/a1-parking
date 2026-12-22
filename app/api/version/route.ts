import { NextResponse } from 'next/server'

// ════════════════════════════════════════════════════════════════════
// /api/version — WHICH COMMIT IS VERCEL ACTUALLY SERVING?
// ════════════════════════════════════════════════════════════════════
//
// The commit SHA, and nothing else. No branch, no build time, no env
// name, no package version. Each of those is a thing someone would have
// to decide whether to trust; the SHA is the only field that answers the
// question this route exists for.
//
// WHY IT EXISTS
// -------------
// Three sessions in a row ended with a deploy that could not be proven.
// The work was on auth-gated pages (/company_admin, /driver, /manager),
// so no anonymous request renders any of it: a string sweep over the
// chunks that '/', '/login' and '/help' reference finds nothing, which
// is the same answer it gives when the deploy has not landed at all. The
// behavioural probe (scripts/verify-partb-deploy.ts) exercises the
// public ticket surface, which is real verification of that surface but
// passes identically on the previous build — a regression check, not a
// this-commit proof.
//
// 🔴 That is the recurring defect class in this codebase, again: the
// healthy result and the broken result produce IDENTICAL output. One
// request here separates them.
//
// WHY 200 WITH null RATHER THAN AN ERROR STATUS
// ---------------------------------------------
// Outside Vercel (local `next start`, a self-hosted build) there is no
// VERCEL_GIT_COMMIT_SHA, and the route is working correctly when it says
// so. The honest answer is "I do not know which commit this is", which
// is a different thing from "deployed" and from "stale" — so it is
// stated explicitly as `null` rather than an omitted key, an empty
// string, or a 5xx that a caller would read as the site being down.
//
// 🔴 The THIRD OUTCOME lives in the caller, not here. A deploy check
// must treat null as CANNOT MEASURE and exit 2 — never as a pass
// (nothing was compared) and never as a mismatch (nothing was read).
// scripts/verify-deployed-commit.ts does exactly that; if you write
// another consumer, it owes the same three-way split.
//
// EXPOSURE
// --------
// Anonymous by design — a deploy check runs before anyone can log in,
// and a gate that needs a session cannot answer "is the login page
// itself current?". It is MACHINE-read, so per the rule in middleware.ts
// it belongs in the matcher exclusion rather than in publicPaths: there
// is no session for the guard to decide anything about, and the
// exclusion skips the auth.getUser() round-trip every matched request
// pays. robots.txt already disallows /api/ (prefix match), so no crawler
// is invited.
//
// A commit SHA on a private repository is not a credential and grants
// nothing: it names a revision only someone with repository access can
// resolve. Keep it that way — do not add the branch name, the deploy
// URL, the author, or anything read out of the environment.

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  // Read at request time, not module scope: `force-dynamic` keeps this
  // out of the prerender, so there is no build-time snapshot to go
  // stale, and no CDN copy of one deploy's SHA answering for the next.
  const commit = process.env.VERCEL_GIT_COMMIT_SHA ?? null

  return NextResponse.json(
    { commit },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  )
}
