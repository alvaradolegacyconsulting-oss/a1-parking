# 68 vehicles are `is_active=false` with `status='active'`

**Logged 2026-12-19 · report only, no repair, per the Architect's ruling on the lookup-precedence fix.**

## What was measured

The 79380DLR wrongful-verdict incident turned on this row:

```
id=1401  plate=79380DLR  property='Esperanza @ Queenston'
is_active=false  status='active'
deactivated_at=NULL  deactivation_reason=NULL  deactivated_by=NULL
```

Something flipped `is_active` without setting `status`, `deactivated_at`,
`deactivation_reason` or `deactivated_by`. Across the whole table:

| `is_active=false` AND status = | rows |
|---|---:|
| `pending` | 114 |
| `deactivated` | 102 |
| `declined` | 84 |
| **`active`** | **68** |
| `expired` | **0** |
| `under_review` | 0 |

`status='expired'` being zero is the other half of the story: the driver
and CA cascades labelled every unrecognised inactive row "PERMIT
EXPIRED", so that headline had never once described a real expired
permit.

## Why it mattered

`branchInactiveVeh` (driver) and the CA equivalent exclude
`status='deactivated'` so deactivated vehicles fall through to
"not authorized". These 68 rows **dodge that exclusion** — they are
deactivated in effect but not in status, so they were picked up as
headline-eligible and, before e62ed25, outranked a live visitor pass.

## Why it is no longer urgent

e62ed25 makes them harmless on every surface: an inactive row can only
be a verdict when `status='pending'`, and everything else is history.
The 68 rows now render as "Inactive record" under the verdict. The
manager path (`pm_plate_lookup`) never matched them at all.

## What is still open

Find the write path. Candidates not yet checked:

- the resident-side vehicle removal/edit flows
- `residents_deactivate_*` triggers and the cascading-deactivation arc
- bulk onboarding / import-batch approval
- any direct dashboard edit

Then decide whether to repair the 68 rows. **Do not repair before the
path is found** — a backfill that sets `status='deactivated'` would hide
the evidence of whatever is still producing them.

## Related

- `app/lib/plate-verdict.ts` — the shared order that made these rows safe
- `scripts/verify-plate-verdict.ts` — the gate
- Violation #605 (79380DLR, Esperanza, 2026-12-19) — for A1 to review and void
