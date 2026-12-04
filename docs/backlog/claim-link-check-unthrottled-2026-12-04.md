# /claim link check writes an audit row per bad load, unthrottled

**Filed:** 2026-12-04, alongside the link-resolution fix
**Priority:** low — a log-growth question, not a security hole
**Status:** not started

## What

`resolveClaimLink()` writes one `RESIDENT_CLAIM_LINK_CHECK` audit row
every time `/claim` loads with a property that does not resolve. That
happens on **page load**, before any Turnstile has run — the captcha
guards the email submit, not the render.

So `GET /claim?property=<anything>` in a loop writes a row per request.

## Why it was built this way anyway

The rows are the point. Two hand-typed links reached A1 residents on
2026-12-04 and we only knew because someone mentioned it; the counts
(`active_matches`, `inactive_matches`) are what will tell a typo from a
deactivated property for the rest of the rollout. A limiter that
suppressed rows would have hidden the thing we just spent a session
finding.

Mitigations already in place:
- the raw param is clipped to `MAX_RAW` (200 chars) before storage, so a
  5 MB param cannot become a 5 MB row — asserted by `verify:claimlink`
  E8;
- a **resolved** link writes nothing, so normal traffic adds no rows
  (asserted, A5);
- a missing/blank property writes nothing and never reaches the resolver
  (asserted, D3);
- there is no GET API endpoint to hit — resolution happens inside the
  server component, so a crawler walking `/claim` once writes one row,
  the same as a person.

## What to do if it becomes a problem

In rough order of cost:

1. **Measure first.** Count `RESIDENT_CLAIM_LINK_CHECK` rows per day
   before building anything. During a rollout the expected volume is a
   handful; if it is thousands, that is itself a finding.
2. Collapse repeats: skip the write when an identical
   `(raw_property, raw_company)` row exists within the last N minutes.
   Cheapest real fix, and it keeps one row per distinct bad link.
3. Per-IP ceiling on the write (not on the page — the refusal screen
   must always render).
4. Only if this becomes abuse rather than noise: a request-counting
   store, which `docs/backlog/claim-rate-limit-counts-successes.md`
   already wants for the claim POST. Do them together, not separately.

## Related

- `app/lib/claim-link-resolve.ts` — the writer, and its own note on this
- `scripts/verify-claim-link-gate.ts` — A5 / D3 / E8 are the assertions
  that keep the mitigations honest
- `docs/backlog/claim-rate-limit-counts-successes.md` — the sibling want
