// ════════════════════════════════════════════════════════════════════
// IS THE COMMIT I AM LOOKING AT THE ONE THE SITE IS SERVING?
// ════════════════════════════════════════════════════════════════════
//
// Usage:  npx tsx scripts/verify-deployed-commit.ts [sha]
//         DEPLOY_CHECK_URL=https://… npx tsx scripts/verify-deployed-commit.ts
//
// Exit 0  the served commit matches (deployed)
//      1  the site serves a DIFFERENT commit (not deployed, or behind)
//      2  COULD NOT MEASURE — nothing was compared
//
// 🔴 2 IS NOT A PASS AND NOT A FAILURE. The whole reason this file
// exists is that those three outcomes kept collapsing into two. Part B
// shipped on auth-gated pages; the only available check was a string
// sweep over the chunks an anonymous page references, and "the string
// is absent" is the identical answer for "the deploy has not landed"
// and for "this page never references that code". A check that cannot
// tell those apart has to say so out loud, not pick one.
//
// WHAT IT CANNOT DO
// -----------------
// It cannot prove anything about a deploy that predates /api/version
// itself. On an older build the route does not exist, so the request
// comes back 404 — or a login redirect, because the old middleware
// matcher still matches the path. Both are reported as CANNOT MEASURE
// with that explanation, which is the honest reading: the endpoint is
// evidence from its own commit forward, and the first thing it ever
// proves is that it answers at all.

import { execSync } from 'child_process'

const BASE = process.env.DEPLOY_CHECK_URL ?? 'https://shieldmylot.com'
const URL_ = `${BASE.replace(/\/$/, '')}/api/version`

const cannot = (why: string, ...extra: string[]): never => {
  console.log(`\n🟡 COULD NOT MEASURE — nothing was compared.\n   ${why}`)
  extra.forEach(l => console.log(`   ${l}`))
  process.exit(2)
}

function git(cmd: string): string | null {
  try { return execSync(`git ${cmd}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }
  catch { return null }
}

async function main() {
  const expected = process.argv[2] ?? git('rev-parse HEAD')
  if (!expected) cannot('no SHA to compare against: `git rev-parse HEAD` failed and none was passed as an argument.')

  console.log(`expecting  ${expected}`)
  console.log(`asking     ${URL_}`)

  let res: Response
  try {
    res = await fetch(URL_, { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(15000) })
  } catch (e) {
    cannot(`the request failed: ${(e as Error).message}`, 'The site may be down, or DNS//network is in the way. That is not a deploy verdict.')
  }

  const loc = res!.headers.get('location')
  if (res!.status !== 200) {
    cannot(
      `${URL_} answered ${res!.status}${loc ? ` → ${loc}` : ''}, not 200.`,
      res!.status === 404 || loc
        ? 'A 404 or a login redirect here almost certainly means the running build PREDATES /api/version:'
        : 'Nothing about which commit is live can be read from this response.',
      res!.status === 404 || loc
        ? 'the route is not in it, or its middleware matcher still gates the path. Deploy this commit, then re-run.'
        : '',
    )
  }

  const body = await res!.text()
  let parsed: { commit?: unknown }
  try { parsed = JSON.parse(body) } catch {
    cannot(
      `200, but the body is not JSON (${body.length} bytes).`,
      'An HTML body here means a page was served in place of the endpoint.',
    )
  }

  // 🔴 The third outcome, in the only place that can own it. The route
  // returning null is the route WORKING on a build with no
  // VERCEL_GIT_COMMIT_SHA (local `next start`, a self-hosted build). It
  // is not a pass — nothing was compared — and not a mismatch —
  // nothing was read.
  const served = parsed!.commit
  if (served === null || served === undefined) {
    cannot(
      'the endpoint answered, and reports no commit (`commit: null`).',
      'That is the route working correctly on a build with no VERCEL_GIT_COMMIT_SHA —',
      'a local `next start` or a self-hosted build. Point DEPLOY_CHECK_URL at a Vercel deploy.',
    )
  }
  if (typeof served !== 'string' || !/^[0-9a-f]{7,40}$/.test(served)) {
    cannot(`the endpoint returned a commit that is not a SHA: ${JSON.stringify(served)}`)
  }

  console.log(`serving    ${served}`)

  const short = (s: string) => s.slice(0, 7)
  const matches = served.startsWith(expected) || expected.startsWith(served)
  if (matches) {
    const dirty = git('status --porcelain')
    console.log(`\n✅ DEPLOYED — ${BASE} is serving ${short(served)}.`)
    if (dirty) {
      console.log('   ⚠️  The working tree has uncommitted changes, so the files you are')
      console.log('       looking at are NOT all in the commit that is live.')
    }
    process.exit(0)
  }

  // Mismatch: say WHICH WAY, because "behind" and "unrelated" need
  // different actions and a bare "mismatch" prompts the wrong one.
  const known = git(`cat-file -t ${served}`) === 'commit'
  // Both sides have to be placeable before any "newer/older" claim is
  // made. A SHA passed on the command line need not be in this clone
  // (checking a deploy built from someone else's branch is legitimate,
  // and the string comparison above is still valid) — but then the
  // ordering is unknowable, and saying "diverged" would be inventing
  // one. This script's own control run printed exactly that for a SHA
  // that was simply not a commit here.
  const expectedKnown = git(`cat-file -t ${expected}`) === 'commit'
  // `--is-ancestor` exits 0 / 1, so git() returns '' when true and null
  // when false. Both directions are asked: a live build can be BEHIND
  // the commit you are holding (the ordinary not-deployed-yet case) or
  // AHEAD of it (you checked out something older, or passed an older
  // SHA). Reporting the second as "diverged" sends you looking for a
  // branch problem that is not there — it did exactly that in this
  // script's own control run.
  const behind = known && expectedKnown && git(`merge-base --is-ancestor ${served} ${expected}`) !== null
  const ahead = known && expectedKnown && git(`merge-base --is-ancestor ${expected} ${served}`) !== null
  console.log(`\n❌ NOT DEPLOYED — ${BASE} is serving ${short(served)}, not ${short(expected)}.`)
  if (!expectedKnown) {
    console.log(`   ${short(expected!)} is not a commit in this clone, so which of the two is newer`)
    console.log('   cannot be worked out here. The SHAs differ; that is the whole finding.')
  } else if (!known) {
    console.log(`   ${short(served)} is not a commit in this clone: the live build is from another`)
    console.log('   branch, or from a commit that was never fetched here. Nothing local matches it.')
  } else if (behind) {
    const n = git(`rev-list --count ${served}..${expected}`)
    console.log(`   The live build is BEHIND by ${n ?? '?'} commit(s) — an ancestor of what you have.`)
    console.log('   Either the deploy is still building, or it failed. Check the Vercel deployment.')
  } else if (ahead) {
    const n = git(`rev-list --count ${expected}..${served}`)
    console.log(`   The live build is AHEAD by ${n ?? '?'} commit(s) — it CONTAINS the commit you asked`)
    console.log('   about. Nothing is wrong with the deploy; you are holding something older.')
  } else {
    console.log('   The live commit is not an ancestor of yours: the branches have diverged.')
  }
  process.exit(1)
}

main()
