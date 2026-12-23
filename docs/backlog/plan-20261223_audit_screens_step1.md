# Plan — Audit screens, step 1: make them tell the truth

**Dec 23, 2026 · ordered by Jose Dec 23. Client-only, no SQL, no migration.**

✅ **BUILT AND SHIPPED Dec 23, 2026.** One commit. Gate `npm run verify:audit`
(55 checks) green, `verify:readcap` baseline still 0, `verify:routes` green,
`npm run build` clean.

**Jose's amendments on approval, all applied:**

1. 🔴 **Sort by `created_at` AND `id`.** Offset paging has the same tie problem
   keyset paging does if there is only one sort key — the server may order tied
   rows differently between two requests, so one is skipped and another repeats
   across the page edge. Both keys are now in the query, and the gate asserts it.
2. **The search box only sees loaded entries, and says so.** When the cap was
   reached and nothing matched: *"No match in entries back to <date>. Load older
   to keep looking."* — not "No results".
3. **No super-admin session, and no test super-admin account.** The gate runs the
   fetch as the service role; Jose checks the rendered admin screen himself.

**One correction to this plan's own spec:** page size is **500, not 1,000**.
`verify:readcap` classifies a `.range()` window of 900 or more as a near-ceiling
read and would have put the new code on a debt baseline standing at 0. The cost
is visible rather than hidden: one page reaches ~2 days back with visitor-TOS
rows hidden, so the Dec 20 rows land on page 2 — which is what "Load older" and
the coverage line are for. Measured: 766 non-TOS rows sit above the Dec 20
vehicle add, so the named test needs exactly 2 pages, and the gate asserts it.

The larger `audit_logs.company_id` arc
(`docs/backlog/audit-view-company-scoping-arc.md`, ruled Oct 12) **stays
deferred**. `RULING_audit_tab_oct23_2026.md` is not in this project and is not
being chased further; this plan works from the Oct 12 file.

---

## What this closes

Jose searched the manager and admin audit screens for plate `YDB1306` on Dec 22
and saw only a `plate_lookup`. Five rows for that plate were in `audit_logs` the
whole time, all written Dec 20:

| Row | Table / record | Written (Houston) | Actor |
|---|---|---|---|
| `MANAGER_ADD_VEHICLE_FOR_RESIDENT` | vehicles / 8563 | Dec 20 15:51:06 | `bmaravilla@willowbridgepc.com` |
| `VEHICLE_STATE_CHANGE` | vehicles / 8563 | Dec 20 15:51:06 | `bmaravilla@willowbridgepc.com` |
| `MANAGER_ADD_VEHICLE_RPC` | vehicles / 8563 | Dec 20 15:51:06 | `bmaravilla@willowbridgepc.com` |
| `ADD_VIOLATION` | violations / 614 | Dec 20 04:52:32 | `fairprince@ymail.com` |
| `VIOLATION_CONFIRMED` | violations / 614 | Dec 20 04:54:01 | `fairprince@ymail.com` |

All five carry `YDB1306` **inside `new_values`**, which every screen's search box
already matches. **The search was never the problem.** Two separate things were:

1. **Depth.** At the moment Jose looked, the vehicle rows sat ~970 deep and the
   violation rows ~1,029 deep in newest-first order. Admin fetches 100; manager
   and CA fetch 200. The windows reached ~11 and ~15 hours back. The date tab
   filters *what was fetched*, so it never saw them.
2. **Scope.** The manager and CA screens read **only rows the viewer authored**
   (measured below). The vehicle add was written by the property manager and the
   violation by a driver, so no limit of any size would have surfaced them there.
   The `plate_lookup` was visible because Amanda wrote it herself **and** it was
   19 minutes old.

🔴 **The harm is the silence, not the truncation.** No screen says it truncated,
and the manager tab is labelled as a log of the property's activity when it is a
log of the viewer's own recent clicks. That is what let a screen showing twenty
plausible rows support the conclusion that no vehicle add had been recorded.
Same class as the absence-must-not-be-the-failure-output rule already on record.

## Measured, Dec 23 2026 09:21–09:40 CST

Read-only, production. Row scope per role, from real sessions (test tenants):

| Role | Rows visible | Distinct actors in them |
|---|---|---|
| `manager` | 330 | **1 — itself** |
| `company_admin` | 97 | **1 — itself** |
| `driver` | 18 | 1 — itself |
| `resident` | 0 | — |
| `anon` | refused, `42501 permission denied for table audit_logs` | — |
| `admin` (super) | unrestricted (reads every actor's rows) | 34 in the newest 200 |

Volume: **250–520 rows/day** over the last ten days. **`VISITOR_TOS_ACCEPTED` is
103 of the newest 200 rows — 51.5%**, all with `user_email = null`. Half the
super-admin's window is spent on visitor TOS clicks.

🔴 One drift from the Oct 12 file, recorded so it is not re-measured later: that
file says RLS returns "**0 of 4,924 rows** to a `company_admin` and to a
`manager`". That is no longer what happens — each reads its own authored rows.
Either the policy changed after Oct 12 or the original actor had authored
nothing. `pg_policy` is unreadable over PostgREST, so **the policy text itself
is unverified** and this plan does not depend on it.

---

## The three screens today

| | **Manager** | **Company admin** | **Admin (super)** |
|---|---|---|---|
| Fetch | `app/manager/page.tsx:4040` `fetchActivityLogs()` | `app/company_admin/page.tsx:1170` `fetchCompanyAuditLogs()` | `app/admin/page.tsx:187` `fetchAuditLogs()` |
| Query | `select('*').order('created_at',desc).limit(200)` | `select('*').order('created_at',desc).limit(200)` | `select('*').order('created_at',desc).limit(100)` |
| Row limit | 200 | 200 | **100** |
| Date floor in the query | none | none | none |
| Date tabs | Today / This Week / All, default **week** | Today / This Week / Month / All, default **week** | Today / This Week / Month / All, default **week** |
| Extra post-fetch filter | property-name substring on `manager.name` across `new_values`, `old_values`, `notes` | `companyUsers` email list **OR** company-name substring on `new_values` | none |
| Search matches | `user_email`, `action`, `new_values` | `user_email`, `action`, `new_values` | `user_email`, `action`, `table_name`, `new_values` |
| Search does **not** match | `table_name`, `old_values`, `notes`, `record_id` | `table_name`, `old_values`, `notes`, `record_id` | `old_values`, `notes`, `record_id` |
| RLS scope | own authored rows | own authored rows | unrestricted |
| Says when cut off | **no** | **no** | **no** |
| Empty state | "No activity for this period" | "No activity for this period" | "No audit entries for this period" |

The date tab is **not** a cause: default `week` floors at Dec 16, and Dec 20
passes it. It was correct and useless, because the rows were never fetched.

---

## The change

### 1. The date floor goes into the query, and the ceiling is pinned

Today the tab filters after a 100/200-row cut. Instead, send the selected tab's
floor as `.gte('created_at', floor)` and fetch within it.

🔴 **Pin an upper bound at the first fetch** — `.lte('created_at', ceiling)`,
where `ceiling` is captured once when the tab or search changes — and page
within that pinned set. Without it, a row arriving between page 1 and page 2
shifts every offset and the next page silently repeats or skips a row. A pinned
ceiling makes offset paging exact no matter what arrives, and a **Refresh**
control re-pins. This is the same pin-the-clock rule already on record.

🔴 **Do not switch to keyset paging (`.lt('created_at', oldestSeen)`).** It looks
tidier and it is wrong here: `created_at` ties. Two of the five rows in this very
case share `2026-12-20T21:51:06.238078+00:00` exactly, so a `lt` cursor drops the
tied sibling. The pinned-ceiling + offset design has no such hole.

### 2. A real cap, with the coverage stated

- **Page size 1,000** — the PostgREST ceiling, so each round trip is maximal and
  nothing silently caps below it. One page is ~2 days of admin traffic with
  visitor TOS hidden, ~4 days without.
- A **"Showing entries back to <date>"** line above the list, computed from the
  **oldest row actually fetched**.
- A **"Load older"** button that fetches the next page within the pinned
  ceiling. When a short page comes back, the range is exhausted and the line
  becomes **"Showing all entries since <floor>"**.
- "All" keeps no floor but is still capped per page, so a long range never pulls
  the table.

🔴 **The coverage line reports what was fetched, never what survived the
filters.** On the manager and CA screens a property- or company-name filter runs
after the fetch, so "back to Dec 20" plus an empty list is an honest pair:
the range was covered, nothing in it matched. The two statements must not be
merged into one.

### 3. Four states, not two

Loading · has results · **empty-but-range-covered** ("No entries match in this
range" — distinct from a blank) · **failed-to-load** (say the read failed; never
render a read error as emptiness). This is item 5 of the Oct 12 ruling, applied
to all three screens instead of only the CA.

### 4. Hide `VISITOR_TOS_ACCEPTED` by default on the admin screen

Default off, with a **visible switch** that says what it is hiding:

> `103 visitor TOS acceptances hidden in this range · Show`

🔴 **The filter must be in the query** (`.neq('action','VISITOR_TOS_ACCEPTED')`),
not applied after the fetch. Filtering after the fetch would still spend half the
cap on TOS rows and buy no window at all — it would only shorten the list, which
is the current bug wearing a different hat.

The count beside the switch needs its own `head:true` count over the same range,
or the switch becomes one more silent filter. One extra metadata round trip, no
row data.

Admin screen only. These rows carry `user_email = null`, so they never reach the
manager or CA screens under the measured scope.

### 5. "Your recent activity" wherever the viewer sees only their own rows

The manager and CA tabs get **"Your recent activity"**, with a one-line
subtitle naming the limit: *"Entries you created. Other people's actions at this
property are not shown."* The admin screen keeps "Audit Log" — its scope is
genuinely unrestricted.

🔴 **These labels are only true while the scope is self-only.** If the October
arc later widens it, the labels become a lie in the direction of under-promising.
The gate below asserts the pairing so the two cannot drift apart.

### 6. Search `notes` and `record_id` too

Add both to the matched fields on all three screens. `record_id` is how Jose
searched in the first place ("record 8563"), and `notes` carries the plate in
plain text on two of the five rows.

🔴 **Extract the predicate into one shared pure function** —
`matchesAuditSearch(log, q)` — imported by all three screens. Not three parallel
copies, and not a re-implementation inside the gate: the gate must exercise the
same function the UI runs, or it is a validator that does not match render
output, which is already a named failure in this project.

---

## Apply table

| # | Step | Kind | Gate |
|---|---|---|---|
| 1 | `matchesAuditSearch()` extracted to a shared module; three screens import it | client | unit assertions on the predicate, incl. `record_id` and `notes` |
| 2 | Pinned-ceiling + floor-in-query + 1,000-row paging, all three screens | client | `verify:readcap` stays at 0; new gate below |
| 3 | Coverage line, Load older, four states | client | gate below, plus a forced read failure renders the failed state |
| 4 | `VISITOR_TOS_ACCEPTED` default-hidden + switch + count | client, admin only | gate below |
| 5 | Labels: "Your recent activity" on manager + CA | client | label/scope pairing check |

No SQL, no migration, no RPC, nothing applied by Jose. One commit per step or
one commit for all five; either is fine since none of it touches the database.

## Gate — `scripts/verify-audit-screens.ts`

Executing, not a source read. Real sessions, test tenants for the scoped roles.

**The named test (Jose, Dec 23):** searching `YDB1306` on the admin screen with a
date range that includes Dec 20 **finds records 8563 and 614**.

Concretely:

1. Fetch with the admin screen's own fetch path, range floor `2026-12-19`,
   ceiling pinned past Dec 20.
2. Apply `matchesAuditSearch(log, 'ydb1306')` — the shared function, imported.
3. Assert the surviving rows include `record_id = '8563'` **and**
   `record_id = '614'`.
4. 🔴 Assert **all five** rows survive, including **both** rows stamped
   `2026-12-20T21:51:06.238078+00:00`. The tie is the regression a `lt` cursor
   would reintroduce, and it is the reason this assertion is on the count and not
   just on the two record ids.
5. Assert the rows arrived **without** needing "Load older" at page size 1,000
   with TOS hidden — i.e. the default view reaches three days back. If this fails
   the page size is wrong, and the gate should say which.

**Negative control:** the same search with a floor of `2026-12-21` returns
neither record. A range that excludes the rows must exclude them.

**Positive control:** a search for a string present in the range
(`alden park at kingsland`) returns a non-zero count. A fetch that returns
nothing passes every negative test — the Oct 12 ruling says so explicitly and it
applies here.

**Coverage-line honesty:** with a floor older than the first page can reach, the
line reads "Showing entries back to <oldest fetched>" and **not** "all entries
since <floor>". Assert the two strings are not interchangeable.

**TOS switch:** with the switch off, no `VISITOR_TOS_ACCEPTED` row is in the
result **and** the hidden count is > 0 and equals a `head:true` count over the
same range. With it on, the rows are present. A switch that hides rows without
counting them fails.

**Label/scope pairing:** for each of manager and CA, mint a real session, read
`audit_logs`, and assert the distinct `user_email` count is 1. If it is > 1 the
scope has widened and the "Your recent activity" label must change in the same
commit — the gate fails and says so. 🔴 This is the check that keeps step 5 from
rotting silently if the `company_id` arc ships later.

**Failure state:** point the fetch at a refused read and assert the screen
renders the failed-to-load state, not the empty one.

---

## Out of scope, deliberately

- `audit_logs.company_id`, the population trigger, the backfill, and
  `get_company_audit_logs()` — the Oct 12 arc, **still deferred**. It is the only
  thing that makes a manager or CA see another actor's rows, and no client change
  substitutes for it. Step 1 buys honesty, not reach.
- The manager's property-name and the CA's company-name substring filters stay
  as they are. Deleting them is the arc's job (ruled: "deleted, not narrowed").
- `app/admin_console/page.tsx:400` is not an audit screen — it reads `audit_logs`
  only as a `head:true` count for the error-rate tile. Untouched.
