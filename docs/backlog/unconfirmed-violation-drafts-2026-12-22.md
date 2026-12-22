# Unconfirmed violation drafts — what #666/#667 were, and the 11 others

**2026-12-22.** Jose asked why #666 and #667 were `status='new'` with no
observed time and absent from the CA, manager and driver lists, and
whether they were "half-submitted drafts from this morning's stamp
failure". They were half-submitted drafts. Not from this morning, and
not a stamp failure.

## What they were

| | #666 | #667 |
|---|---|---|
| created | 2026-12-21 11:32:02 CST | 2026-12-21 11:32:40 CST |
| property | Test Legacy Property | Test Property for Driver |
| plate | `TEST` | `TEST` |
| `is_confirmed` | false | false |
| `driver_name` | NULL | NULL |
| `observed_at` | NULL | NULL |
| photos / videos / corrections | none | none |

Both on company `Test-LEGACY`, `companies.company_env = 'test'`. #666
carries an `ADD_VIOLATION` audit row from
`legacy-driver@test.shieldmylot.com`; #667 has none.

**Removed 2026-12-22** after a pre-flight asserting test env, draft
state, no tow ticket and no `view_token`, with read-backs: both gone,
no orphans in `violation_photos` / `violation_videos` /
`violation_context_records` / `violation_corrections`, total 276 → 274.
The audit row was **deliberately left**: the action did happen, and an
audit log that gets tidied up alongside the thing it describes is not
an audit log.

## Why nothing showed them

Violation creation is two steps by design (B18 Commit B): INSERT with
`is_confirmed = false`, then the review screen, then
`.update({ is_confirmed: true })` on confirm. Close the tab at the
review screen and the draft stays.

🔴 **Every list filters `is_confirmed = true`.** That is correct — a
draft is not a violation yet. The one surface built to recover drafts is
the driver's resume banner (`loadUnconfirmedDrafts`), and it is defeated
twice over for these two rows:

```ts
if (!driver?.name) { setUnconfirmedDrafts([]); return }   // bails entirely
  .eq('driver_name', driver.name)                          // and keys on it
  .gte('created_at', since)                                // 24h window
```

`drivers.id = 81` (`legacy-driver@test.shieldmylot.com`) has
**`name: null`**. The insert writes `driver_name: driver?.name`, so the
column was NULL; and the banner returns before it queries. A draft from
that account is unreachable from the moment it is written.

## The missing observed time is not a stamp failure

`observed_at` is not part of the INSERT. It is a separate
`set_violation_observed_at` call made after it, and only when the picker
holds a value (`if (newV && observedPicked)`). The prefill that puts
"now" in the picker shipped in `6ee2326`, 2026-12-21 **11:16 CST** — 16
minutes before these rows. A tab still running the pre-11:16 bundle had
an empty picker, so `observedPicked` was null and the RPC was never
called. #668, submitted at 11:35 after a reload, stamped fine. (A picker
cleared by hand produces the same row; either way the absence is that
build behaving as written, not a failed stamp.)

## 🔴 What is still open: 11 more drafts, 6 of them on real properties

13 rows had `is_confirmed = false` before today's removal, the oldest
from 2026-07-30. Eleven remain, and these are **not** test rows:

| id | created | property | plate | driver_name |
|---|---|---|---|---|
| 394 | 2026-09-20 | Green Acres | RMY7655 | Prince fair |
| 509 | 2026-11-15 | Esperanza @ Queenston | YMN2678 | Prince fair |
| 511 | 2026-11-17 | Esperanza @ Queenston | YJG8151 | Prince fair |
| 532 | 2026-11-24 | Green Acres | WFV5054 | Prince fair |
| 600 | 2026-12-17 | Esperanza @ Queenston | YMN2678 | Prince fair |
| 762 | 2026-12-22 | Edge at Independence Heights | 12345 | Jose Rosales |

(The other five — 315, 337, 363, 416, 537 — are test-tenant rows of the
same shape, left alone because nobody asked for a sweep.)

**Nothing here was touched.** Two things worth a decision:

1. **The resume window is 24 hours.** A draft not resumed within a day
   becomes permanently invisible while still being a row. These six
   are past it. A driver who abandoned one cannot get back to it, and
   no operator surface lists it.
2. **#762 is today's, on a production property, with a plate and a
   real driver name.** A physical tow does not wait for software. If
   that vehicle was removed, the evidence row for it is sitting in
   draft state where no list will ever show it. Worth asking Jose
   before anything else here.

Neither is a bug in Part B. Both predate it by months.
