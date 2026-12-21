# `removeVehicle()` writes no deactivation stamp

**Found:** 2026-12-20, by the cascade-stamp gate, while fixing the four
resident-cascade sites. **Not fixed** — the fix needs one product decision.

[app/manager/page.tsx:3129](app/manager/page.tsx#L3129) — the manager portal's direct
**Remove this vehicle?** button:

```ts
await supabase.from('vehicles').update({
  is_active: false,
  status:    'deactivated',
}).eq('id', id)
```

It is **not** the bare-flip defect the four cascade sites had: it writes `status` alongside
`is_active`, so it does not produce the `status='active' + is_active=false` pair. But it writes
**no `deactivated_at`, no `deactivated_by` and no `deactivation_reason`**, so a vehicle removed
this way is indistinguishable from one removed any other way, and nobody can tell who did it.

## Why it was not fixed with the cascades

`deactivated_at` and `deactivated_by` are facts and could be added safely. **The reason cannot.**
That button has no reason UI at all — a bare `confirm()` — and the code already says so:

> this legacy Remove button is a bare `confirm()` with no reason UI. Route consolidation would
> need a separate UX pass.

Writing `'other'` to satisfy the column would stamp a meaningless reason on real rows and make the
`deactivation_reason` vocabulary less informative than leaving it null. `'other'` already has 7 rows
and means something closer to "the user picked Other from a list".

It is also outside the 2026-12-20 ruling, which named the cascade sites.

## The smallest correct fix

Route the button through `deactivate_vehicle(p_vehicle_id, p_reason, p_note)` — the RPC that
already writes all five columns, enforces authority, and is what the non-legacy path uses. That
means giving the button the reason picker the rest of the product has, which is the UX pass the
comment anticipates. Adding `deactivated_at`/`deactivated_by` to the direct update in the meantime
is strictly better than today and costs nothing, if a partial stamp is acceptable.

The gate `verify:cascadestamp` excludes this site **by name** (`NOT_A_CASCADE`) so it does not go
red on a known, filed gap — and so removing that name is what makes it visible again.
