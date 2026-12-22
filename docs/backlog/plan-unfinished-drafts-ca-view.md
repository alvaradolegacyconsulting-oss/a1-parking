# Proposal — a CA "Unfinished drafts" view

**Filed 2026-12-22 at Jose's request. Not built. Not scheduled.**

## The problem

Violation creation is two steps (B18 Commit B): INSERT with
`is_confirmed = false`, review screen, confirm. Abandon the review
screen and the row persists forever. Every list filters
`is_confirmed = true`, so a draft appears on no operator surface.

The only recovery surface is the driver's resume banner
(`loadUnconfirmedDrafts`, `app/driver/page.tsx`), and it is bounded
three ways:

```ts
if (!driver?.name) { setUnconfirmedDrafts([]); return }   // bails before querying
  .eq('driver_name', driver.name)                          // keys on a nullable column
  .gte('created_at', since)                                // 24 hours
```

Past 24 hours, nobody can reach the row — not the driver who wrote it,
not the CA, not support. 6 such rows sit on A1 properties today
(394, 509, 511, 532, 600, 762). See
`unconfirmed-violation-drafts-2026-12-22.md`.

## Shape

A CA-portal view listing `is_confirmed = false` rows for the
company's properties, with the age, the property, the plate, the
reason, and who created it. Two actions, both through a SECURITY
DEFINER RPC — no client `.update()` or `.delete()` on `violations`,
same rule the correction panel follows.

**Discard** — soft, not a DELETE. A reason is required, as with
voiding. `VIOLATION_DRAFT_DISCARDED` to `audit_logs` with the actor,
the role and the reason. A DELETE would make the row and the question
of what happened to it vanish together, which is the thing this view
exists to stop.

**Hand back to the driver** — re-arms the draft so the resume banner
shows it again regardless of the 24h window, and tells the driver it
is waiting. The person who stood in front of the car is the one who
can finish it.

## 🔴 One thing to decide before building: "Complete"

Jose's note said "complete or discard". Completing a draft means
flipping `is_confirmed = true` — an attestation that a violation was
observed. The CA was not there. Confirming on a driver's behalf puts
the company's name on an observation nobody in the room made, and the
confirmed row is what a tow ticket and a dispute are built from.

Recommendation: **ship Discard and Hand-back first, and leave Complete
out of v1.** If A1 asks for it, it needs its own decision — at minimum
the audit row and the record must show the CA completed it from the
record rather than from observation, so a dispute six months later does
not read the confirmation as the driver's. That is the same boundary as
`vehicle_removals`: a log is a log, and it erodes one reasonable field
at a time.

## Dependencies and gotchas

- **Attribution.** `driver_name` is `driver?.name` at insert and is NULL
  whenever the `drivers` row has no name — the exact case that made
  #666/#667 unreachable. This view cannot reliably say who created a
  draft until `created_by_user_id` lands
  (`plan-20261221_created_by_user_id.md`). Build that first, or accept
  "unattributed" rows in the list.
- **Discoverability.** A view nobody opens reproduces the bug in a new
  place. It needs a count badge on the CA nav when drafts exist, and it
  should read zero most of the time.
- **Scope the query by company through `property`** — `violations` has
  no `company` column.
- **Gate:** the list must never show a confirmed, voided or
  ticket-bearing row, and the RPC must refuse one. Assert that a draft
  with a `view_token` or `tow_ticket_generated` cannot be reached here
  at all; neither should be possible, which is why it is worth asserting.
- Not a Part B regression. Predates it by months.

## What it is not

Not a fix for why the row exists before confirmation. Inserting only on
confirm would remove the class, but a row that exists is evidence, and
losing one to a crashed tab is worse than keeping a draft — the Mateo
lock ("a physical tow happens regardless of software"). The draft model
stays; this view is the small fix that makes drafts reachable.
