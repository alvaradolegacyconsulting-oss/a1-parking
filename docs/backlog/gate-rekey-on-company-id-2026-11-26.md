# Hardening — re-key the account-state gate on `companies.id`, not `ILIKE(name)`

**Filed:** 2026-11-26 · **Ruled explicitly OUT of the 11-26 gate fix commit** (Jose)
**Priority:** hardening, not a known live defect
**Status:** not started

## What

Both account-state gates resolve the company by name:

```ts
supabase.from('companies').select(...).ilike('name', companyName).maybeSingle()
```

`companyName` is `user_roles.company`, a text column. The gate should key on
`companies.id`.

## Why it is worth doing

A name-keyed lookup has one failure mode and it lands on the fail-closed
branch: if the name does not match, there is no row, there is no error, and
the gate routes to `/account-cancelled`. That is an active, paying company
being told its account is cancelled — the same user-visible outcome as the
11-26 incident, reached by a different route.

The 11-26 fix does **not** cover this. It separates "could not read" from
"no row". A name mismatch is genuinely "no row", so it stays terminal, and
correctly so under the current ruling.

This repo has already been bitten by exactly this class once: the CA logo
write path was keyed on `ILIKE(name)`, silently matched nothing on
whitespace drift, and audited "OK" while `companies.logo_url` stayed NULL.
It was re-keyed on `companies.id` on 2026-07-09 — see the comment at
`app/company_admin/page.tsx` above the `bootstrapCompanyId` read. The gate
is the same shape, one layer up, and with a worse failure mode.

Known triggers for name drift:
- trailing/leading whitespace in `companies.name` or `user_roles.company`
  (there is a DB-trigger trim on write now, but rows predating it exist)
- a company rename that updates `companies.name` and not `user_roles.company`
- `%` or `_` in a company name reaching `.ilike` unescaped — a wildcard in
  the *stored* value, so latent rather than user-driven

## What it would take

1. `user_roles` has no `company_id`. Either add one (FK, backfilled from the
   current ILIKE match, with a mismatch report first) or resolve id once at
   login and carry it.
2. The CA portal already has `getCachedCompanyId()`, populated by
   company-bootstrap from the same fetch. That is a head start for the CA
   gate but **not** a substitute: the cache is populated by a read that can
   itself fail, so the gate must handle a null id without inventing a
   verdict — same lesson as the fix it would sit next to.
3. Count the mismatches BEFORE changing the key. If any company admin's
   `user_roles.company` does not resolve to exactly one `companies` row
   today, that person is already one hard refresh away from the cancelled
   screen and that is the real finding.

## Related

- `app/lib/account-state-read.ts` — the 11-26 fix, and the header that
  records what it does and does not cover
- `scripts/verify-account-state-gate.ts` — gate; its A2/A5 assertions are
  what pin "absent is terminal", and they would need revisiting here
- the 2026-07-09 logo-write re-key, as prior art in this codebase
