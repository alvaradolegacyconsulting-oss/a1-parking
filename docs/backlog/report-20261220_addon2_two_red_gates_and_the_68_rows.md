# Add-on 2 — report only, no changes

Three questions. Answers measured against production on 2026-12-20, not inferred.

---

## 1. Why `verify:platestate` is red — the gate is stale, the code is right

Two assertions fail, both in the gate's first four lines:

```
❌ the shared list is 50 states + DC (52)  — DC present
❌ no territories, Canada or MX yet (ruled)
```

`PLATE_STATES` in [app/lib/us-states.ts:48](app/lib/us-states.ts#L48) is **52** entries: 50 states,
DC, and **`MX`**. The gate asserts `=== 51` and separately that `MX` is absent.

`MX` was added **on purpose**, after the gate was written. The file carries a spelled-out label
for it (`PLATE_STATE_LABELS = { MX: 'Mexico (MX)' }`, with the comment "a bare MX in a list of
states reads as a typo") and sorts it after the state block rather than into it. Nothing about
the list is broken; the gate simply encodes the ruling as it stood before `MX`.

Everything the gate exists to catch is still green: all 11 distinct `vehicles.state` values in
production render, the old 10-state list is still demonstrated to lose 6 of them, a save does not
rewrite a stored value, and no surface defines its own list.

**Not fixed tonight, deliberately.** Relaxing an assertion is how a gate stops measuring, and the
right new wording is a ruling, not a guess: the gate should assert **52**, that `MX` **is** present
(it is a supported value now, so its absence would be the regression), and that
`PR / VI / GU / AS / MP / ON / QC / BC` are still absent. That keeps the "one code, deliberately"
boundary the file's header describes. One line of yours and I'll make it that.

---

## 2. Why `verify:prohibitions` is red — this one is a real defect

Two assertions fail:

```
❌ PATH issue_visitor_pass (resident) refused              — NO ERROR
❌ PATH issue_visitor_pass (service_role = /visitor route) refused  — NO ERROR
```

My first instinct — "the visitor-pass trigger never got applied" — is **wrong**, and I checked
rather than wrote it down. A probe on the test tenant shows the trigger is live and fires on both
paths:

```
DIRECT INSERT visitor_passes -> REFUSED: P0001 plate_prohibited
issue_visitor_pass           -> error: plate_prohibited
```

So why does the gate see nothing? Because of the sequence it uses, which is the realistic one:
it creates a **live pass first**, then prohibits the plate, then re-requests. Reproduced:

```
pre-existing live pass id: 6523
issue_visitor_pass -> NO ERROR, data: {"ok":true,"action":"double_tap","pass_id":6523, …}
```

### The mechanism

`issue_visitor_pass` has a double-tap branch (2026-10-17 renewal work). Inside the advisory lock:

```sql
SELECT * INTO v_last FROM visitor_passes vp
 WHERE property/plate/unit match
 ORDER BY vp.id DESC LIMIT 1;

IF v_last.id IS NOT NULL AND v_last.created_at > now() - DOUBLE_TAP_WINDOW THEN
  v_outcome := 'double_tap';
  v_report  := v_last;          -- returns the row; creates nothing
```

**No `is_active` test and no `expires_at` test.** It asks "did this same request just happen",
and the Oct 17 comment says so explicitly — the question deliberately stopped being "is one live".

Two consequences, and the second is the one that matters:

1. The branch **writes no row**, so `visitor_passes_plate_prohibition_trigger` — a
   `BEFORE INSERT OR UPDATE` trigger — never runs. A trigger cannot refuse a write that does not
   happen. The prohibition's other three paths (`request_my_vehicle`, the bulk-invite direct
   insert, `guest_authorizations`) all still refuse correctly, as the gate shows.
2. The row it hands back can be one that has since been **revoked**. Adding a prohibition revokes
   the live pass (the gate confirms `is_active:false`). For the next 2 minutes, an identical
   request returns that revoked pass with `ok: true` and its **original expiry** — so the guest
   is told they are covered until tomorrow, by a pass that was cancelled seconds ago, for a plate
   the manager has just prohibited.

### Why it is worth your attention

The window is only 2 minutes, but it is exactly the 2 minutes after a manager prohibits a plate —
which they do *because the car is on the lot right now*, with the driver standing at the kiosk.
And it is not specific to prohibitions: **any** revocation inside that window is resurrected by
the next identical request, including a manual revoke and a resident's own removal.

### The narrow fix (NOT applied — report-only per the GO)

One predicate. The double-tap branch should accept `v_last` only while it is still live:

```sql
IF v_last.id IS NOT NULL
   AND v_last.created_at > now() - DOUBLE_TAP_WINDOW
   AND v_last.is_active IS TRUE
   AND v_last.expires_at > now() THEN
```

A revoked or expired last row then falls through to the INSERT path, where the limit trigger and
the prohibition trigger both get their say — which is the behaviour the gate is asserting. This is
a DB change, so it stops here with your name on it.

Note the gate's two lines stay red until that lands. They are **correctly** red: the gate is
measuring the right thing and the product is wrong, which is the opposite of question 1.

---

## 3. What produces the 68 `is_active = false, status = 'active'` rows

**The resident-deactivation cascade.** Three sites, all the same shape — a bare
`.update({ is_active: false })` that touches neither `status` nor any deactivation stamp:

| Site | Function |
|---|---|
| [app/lib/manager-crm-writes.ts:326](app/lib/manager-crm-writes.ts#L326) | `trimDepartedResidentVehicles()` |
| [app/manager/page.tsx:4015](app/manager/page.tsx#L4015) | `cascadeVehiclesIfUnitVacant()` |
| [app/admin/page.tsx:686](app/admin/page.tsx#L686) | the unit cascade inside `addUser()` |

### How I know it is these and not the others

All 68 rows, read with an asserted exact count (68 of 68 — PostgREST caps at 1,000):

- `deactivation_reason`, `deactivated_at`, `deactivated_by` — **null on all 68**. Every
  deactivation RPC (`deactivate_vehicle`, `deactivate_my_vehicle`, the prohibition revoker) stamps
  those three. None of them touched these rows.
- The `.update({ is_active: false, status: 'declined' })` sites in the same file are ruled out by
  the status itself; so are the `status: 'pending'` ones.
- **Every one of the 5 properties involved is still `is_active = true`**, which rules out the
  property cascade at [app/api/admin/property-active/route.ts:328](app/api/admin/property-active/route.ts#L328)
  — the one site that does the same bare update at property scope.
- **66 of 68 have a resident at the same property who is inactive**; 1 has an active resident and
  1 has no resident row at all. That is the unit-vacancy cascade's signature.

Spread: Esperanza @ Queenston 28, Green Acres 27, Alden Park at Kingsland 7, Test Legacy Property
5, Nantucket at Fannin Station 1. 63 A1, 5 test. Created 2026-07-27 → 2026-12-14 — so this is
ongoing, not a historical batch. The `status` column DEFAULT was flipped to `'pending'` on
2026-06-28, before the whole range, so no default is involved: `status` simply keeps whatever it
had, and for an approved resident's vehicle that is `'active'`.

### What it means, and what it does not

The pair is not corruption. Enforcement reads `is_active`, so these vehicles are correctly
**not** authorized — the two surfaces just disagree about how to say it, because `status` still
reads `'active'` on anything that displays status. That disagreement is precisely what the
Dec 19 lookup-precedence fix surfaced as its own UI state, and what **Add-on 1** lets the
violation snapshot finally record by name instead of filing as `vehicle_expired`.

Worth deciding separately (not tonight): whether the cascade should write
`status = 'deactivated'` and stamp a reason like every RPC does. I would not backfill the 68
either way — same reasoning as Add-on 1, the enforcement decision on each was made against what
the screen said at the time.
