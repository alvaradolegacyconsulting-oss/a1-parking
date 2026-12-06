# Manager-portal sibling fetches discard `error` — a failed read renders a confident 0

**Filed** 2026-12-06, by ruling, along`fb468e5` (the residents property-switch fix).
**Status** OPEN — needs its own ruling before any code.
**Explicitly NOT in `fb468e5`:** the ruling said don't copy the residents behaviour
outward in that commit.

## The defect

Three fetches in `app/manager/page.tsx` destructure only `data`:

| Function | Writes |
|---|---|
| `fetchVehicles` | `setPendingVehicles`, `setVehicles`, `stats.total_vehicles` |
| `fetchPasses` | `setPasses`, `stats.active_passes` |
| `fetchPendingSpaceRequests` | `setPendingSpaceRequests` |

Each is shaped `const { data } = await supabase…` then `data || []`.

supabase-js returns `{data: null, error: <Error>}` on a real failure. So a transport
error, an expiring token, or a SQL fault sets `data = null`, `data || []` turns that
into an empty array, and the portal renders **0 vehicles / 0 passes / 0 requests** with
no indication anything went wrong. The manager cannot tell "this property has no
vehicles" from "we could not find out."

This is the same class as the **2026-08-01 silent-read reveal**, which fixed exactly
this shape — but only in `fetchResidents`. The siblings were never brought along.

## Why it is worse than the bug just fixed

The Dec 6 residents bug was loud: a red banner, and stale rows the manager could see
were stale. This one is silent and confident. A zero is the most plausible-looking
wrong answer a parking portal can give, and
`feedback_fail_closed_needs_a_third_outcome.md` is the general case: discarding the
error collapses "none" and "don't know", and the surviving branch asserts a falsehood.

## Why it is NOT simply the residents fix, pasted

🔴 **Do not copy `fetchResidents` wholesale.** Its preserve-prior-state behaviour is
load-bearing for residents because an RLS denial there means scope drift on a list of
*people*, and blanking destroys the manager's only evidence. The siblings may want a
different answer — a per-section "couldn't load" state rather than preserved rows —
because:

- `stats.total_vehicles` and `stats.active_passes` are **counters**, and a preserved
  counter under a new property's header is the Dec 6 bug in miniature. If prior state
  is preserved, these need the same property-tag treatment
  (`app/lib/residents-read-state.ts`).
- `fetchVehicles` feeds `buildCrmResidents`, so preserved vehicle rows would attach to
  residents by email and could render another property's vehicle under a resident who
  does not own it. That is an attribution error, not just a stale view.
- Visitor passes expire. A preserved pass list ages into claims that are false by the
  clock, not just by scope — see
  `feedback_visitor_pass_liveness_both_predicates.md`.

## What a fix would need to settle

1. Per-section error state, or one shared "this property's data is partly unavailable"
   banner? The driver portal already chose the latter (`partialFailure`), and there is
   precedent worth reusing rather than inventing a fourth pattern.
2. Preserve-or-clear for each of the three, answered separately, with the
   property-tag question answered wherever the answer is preserve.
3. Whether `stats` should carry `null` rather than `0` for "unknown", which is the
   honest shape and touches every reader of `stats`.

## Scope

Three fetches, plus `stats` if (3) goes that way, plus a gate. Decide (1)–(3) first;
the code is small once the shape is ruled, and wrong on all three counts if it isn't.
