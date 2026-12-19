# Should a granted visitor pass outrank a pending registration?

**Logged 2026-12-19 · open question, deliberately not decided in the lookup-precedence fix.**

## The question

In both `pm_plate_lookup` and `app/lib/plate-verdict.ts` the order is

```
… → pending → plate_under_review → guest_authorized → visitor → …
```

so a vehicle with `is_active=false, status='pending'` plus a **live
visitor pass** reads REGISTRATION PENDING, not VISITOR PASS. Live today:
SYF4481 at Orleans at Fannin Station.

## Why it was left alone

Both states are protective (`isDoNotTow` is true for each) and neither
invites a tow, so the choice is cosmetic for enforcement. The argument
for flipping it is that a pass is a **granted** authorization while
pending is an **undecided** one, and the stronger fact should lead.

The argument for not flipping it inside the Dec 19 commit is that the
order has to be answered for the SQL and the two clients **together**.
Changing it on the client alone would have re-created the exact drift
that commit exists to close, on the first commit after the one that
closed it — and `verify:plateverdict` section A2 would fail immediately,
which is the gate working.

## What changing it would take

1. A migration altering `pm_plate_lookup`'s branch order (branch 2 and
   branch 5 swap rank).
2. `VERDICT_ORDER` and `RPC_CASCADE_EQUIVALENT` updated to match.
3. The `COMMENT ON FUNCTION` cascade line updated — A1 of the gate parses
   it, so a mismatch is caught.
4. Fixture `pending vehicle + live pass` in `verify-plate-verdict.ts`
   flipped from `pending` to `visitor`.

Needs a DB change, so it needs its own ruling.
