# The stamp failed for a legitimate driver — 2026-12-21

**Status: confirmed, root cause found, fix NOT applied (waiting on a go).**

## (a) What happened, from the row and the RPC

Violation **666**, `Test Legacy Property`, created `17:32:02Z`
(11:32 CST), `driver_name = NULL`, `observed_at = NULL`, still a draft.

The `drivers` row for `legacy-driver@test.shieldmylot.com` is **id 81,
`name = NULL`**, active, assigned to that property.

`set_violation_observed_at` matches the issuing driver by comparing
`violations.driver_name` to `drivers.name`, and refuses when **either**
side is blank — that guard exists because two NULLs compare EQUAL under
`IS DISTINCT FROM`, which would let any unnamed driver stamp any
unnamed violation. Both sides were blank here, so it returned
`issuing_driver_unknown`.

Reproduced directly: a fresh draft with `driver_name = NULL` at that
property, stamped as that driver, returns

```
{"error":"issuing_driver_unknown"}
```

So the refusal was correct by its own rules, and wrong as a product
outcome.

### Why the message was useless

`issuing_driver_unknown` had **no entry in `OBSERVED_ERROR_COPY`**, so it
fell through to the generic line Jose saw. It was not alone — **six**
reachable refusal keys had no copy at all:

`already_set`, `stamp_window_closed`, `driver_record_not_found`,
`issuing_driver_unknown`, `not_the_issuing_driver`, `no_change`

All six now have copy, and `verify:observedtime` asserts the **count** of
mapped keys so an unmapped one cannot reappear. Negative-controlled:
removing one line turns the gate red and names the key.

## (b) Every active A1 driver

Read-only. A1 Wrecker llc has **two** active drivers:

| id | name | resolves as issuing driver? |
|---|---|---|
| 83 | `Jose Rosales` | ✅ yes |
| 84 | `Prince fair` | ✅ yes |

**Neither would be refused today.** Also checked:

- **No duplicate `drivers` rows per email** anywhere (the lookup takes
  `ORDER BY id LIMIT 1`, so a second row with a different name would
  silently decide identity).
- Across the last 212 violations on their properties, **0** have a blank
  `driver_name`.
- 11 carry `Alexsandra hidalgo`, who is **driver 85, `is_active =
  false`** — a deactivated driver cannot sign in, so those are historical
  and not a live refusal.
- Across **every company**, exactly one active driver has a blank name:
  **id 81, Test-LEGACY** — the account Jose used.

So A1 is not currently exposed. The mechanism is still wrong, for the
reason below.

## Why the name match is fragile

It is not drift. `app/driver/page.tsx:1471` writes
`driver_name: driver?.name` — the *same* `drivers.name` the stamp later
compares against, so in the normal flow the two match by construction.
The fragility is that **`drivers.name` is nullable**, and the optional
chain quietly turns a missing profile into `null`. One nullable column
decides whether a driver can stamp at all.

The same NULL breaks something else: the driver's own violation list
filters `.eq('driver_name', driver.name)`
([driver/page.tsx:613](app/driver/page.tsx#L613),
[:1863](app/driver/page.tsx#L1863)). With a blank name that matches
nothing, so driver 81 also sees an empty list. Same root cause, a
different symptom.

Underneath both: **`violations` records no issuer.** Its only
identity-bearing columns are `driver_name`, `driver_license` and
`voided_by_email`. Measured, not inferred.

## (c) Proposed fix — key on the user, not the name

**1. `violations.created_by_user_id UUID`, populated by a BEFORE INSERT
trigger**, not by the create RPC.

On the table, so it covers every insert path — the create RPC, the
driver client's fallback insert, a CA's direct insert — by construction
rather than by remembering to edit each one. This is the same reasoning
that put the `observed_at` range check on the table.

🔴 **Not the create RPC itself.** `driver_create_violation_with_snapshot`
has a 17-key allowlist in a body that cannot be read from a build
session, is defined across three migrations with a fourth referencing
it, and every violation on every surface goes through it. It is the
highest-blast-radius edit available.

🔴 **One assumption to verify before shipping, not assume:** that
`current_setting('request.jwt.claims')` still carries the *caller's*
JWT inside a `SECURITY DEFINER` function. `SECURITY DEFINER` changes
`current_user`, not session GUCs, so it should — but if it does not, the
trigger would record the owner for every RPC-created violation and the
fix would be worse than the bug. A canary insert through the real create
RPC settles it in one call.

**2. The stamp compares `v_row.created_by_user_id = auth.uid()`** and
drops the name comparison entirely.

**3. No name-based fallback.** This is the part that makes it safe: the
stamp already refuses anything more than 10 minutes after creation
(`stamp_window_closed`), so once the trigger is live, **every row the
stamp can reach has the column populated**. Rows predating the migration
are already outside the window. A fallback would be the hole re-opened
for no benefit — so a NULL issuer refuses with its own key
(`issuer_not_recorded`), which is diagnosable rather than silent.

**4. Keep refusing an unidentified caller.** Jose's requirement is that
the stamp never fail for a *legitimate* driver. Under user-id keying a
legitimate driver is always identified, so the refusal stops being
reachable by honest use — which is the right way to satisfy that
requirement, rather than loosening the check.

**5. Separately: `drivers.name` should not be nullable** (and id 81 wants
a name regardless). That fixes the empty-violation-list symptom, which
the user-id work does not touch.

### Cost

One column, one trigger, one comparison swapped in one RPC, plus a gate
that creates a violation through the real create path and asserts the
issuer was recorded. No change to the create RPC's body. Both the
history list and the stamp stop depending on a free-text name.
