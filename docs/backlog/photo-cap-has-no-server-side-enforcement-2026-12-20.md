# The per-violation photo cap has never been enforced server-side

**Filed 2026-12-20, during the add/hide-photos build. Not fixed — fixing
it would add a second copy of a number this project has already been
bitten by keeping in two places.**

## What is true

`MAX_PHOTOS_PER_VIOLATION` lives in `app/lib/tier-config.ts`:

| tier | cap |
|---|---|
| Starter | 3 |
| Growth | 10 |
| Enforcement-only / Legacy | −1 (unlimited) |
| every PM tier | 3 (present but dead — PM has no enforcement) |

It is read in exactly one place: `app/driver/page.tsx`, in the create
form, before upload. There is **no SQL mirror**. `violation_photos` has
no trigger, no CHECK and no RPC that counts rows against a tier, and
`get_company_property_limit` — the one tier-limit function in SQL — was
neutered to `RETURN -1` in June.

So the cap is a form control, not a limit. Anything that writes
`violation_photos` by another route ignores it, which today includes the
CA create flow (it has never read the cap at all) and, from this GO,
`add_violation_photo`.

## Why it has never mattered

- Every live company is on `legacy` or is a test tenant. `legacy`'s cap
  is −1, so the cap binds on **no live tenant**.
- The busiest violation in production carries **17 photos**, against a
  Growth cap of 10. The cap has demonstrably never been load-bearing.

## Why `add_violation_photo` does not enforce it

Enforcing it server-side means mirroring the tier CASE into SQL. This
project has paid for that shape twice already — `enforce_property_limit`'s
tier CASE went stale and let new-model tiers fall through to unlimited,
and B34 is the standing note that the tier limits live in both
`tier-config.ts` and SQL and drift. Adding a third copy at 2am, for a
number that currently binds on nobody, trades a theoretical limit for a
certain future drift bug.

## The smallest correct fix, when it is ruled

Not a second CASE. One of:

1. **A tier-limits table** read by both sides — `tier_limits(tier,
   limit_key, limit_value)` — seeded from `tier-config.ts` by a
   generator, with a gate that fails when the table and the TS disagree.
   This also retires the existing B34 drift rather than adding to it.
2. **A single DEFINER function** `get_tier_limit(company, key)` that the
   client calls too, so there is one implementation and the client stops
   carrying its own table.

Either way the add-photo RPC then gains:

```sql
IF v_cap >= 0 AND (
     SELECT count(*) FROM violation_photos
      WHERE violation_id = p_violation_id
        AND removed_at IS NULL AND hidden_at IS NULL
   ) >= v_cap
THEN RETURN jsonb_build_object('error', 'photo_cap_reached');
```

counting **visible** photos, so hiding one does not free a slot in a way
that could be used to churn evidence.
