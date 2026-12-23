# GO-ready plan — `violations.created_by_user_id`

**Dec 21, 2026 · approved in principle by Jose on Dec 21 ("Yes, build it… separate step after today's batch, not blocking").**

🔴 **DEFERRED by Jose, Dec 23, 2026.** Not scheduled. Nothing built.

🔴 **Apply window, when it is scheduled: 06:00–10:00 Houston — the standing rule
for any database change.** The earlier note scheduling this "alongside the
pipeline overnight session" is **struck**; it was wrong for this tenant. A1's
drivers work nights: of their 219 violations, **158 (72%) were written between
20:00 and 03:00**, peaking 21:00–23:00 (85 tickets). The 06:00–10:00 window
holds **2 tickets in the entire dataset** (06:00 = 0, 07:00 = 2, 08:00 = 0,
09:00 = 0). Step 1 puts a BEFORE INSERT trigger on the table drivers write in
the field, so the apply hour is a safety property, not a convenience.

---

## The defect, in one line

Two RPCs decide "are you the driver who wrote this ticket?" by comparing
**name strings**, so a driver whose `drivers.name` is blank can never
stamp or annotate their own work.

The exact predicate, from `set_violation_observed_at` and mirrored in
`add_violation_photo`:

```sql
IF COALESCE(trim(v_row.driver_name), '') = ''
   OR COALESCE(trim(v_driver.name), '') = '' THEN
  RETURN jsonb_build_object('error', 'issuing_driver_unknown');
END IF;
IF lower(trim(v_row.driver_name)) <> lower(trim(v_driver.name)) THEN
  RETURN jsonb_build_object('error', 'not_the_issuing_driver');
END IF;
```

This is what Jose hit in production on Dec 21 at 11:32 as
`legacy-driver@test.shieldmylot.com`: "The observed time could not be
saved." The account's `drivers.name` is NULL, so the first branch fired.

### What was measured, and what it rules out

Read-only survey across every company, Dec 21:

- **A1 Wrecker llc has exactly two active drivers** — id 83 `Jose Rosales`
  and id 84 `Prince fair`. **Both resolve correctly today.** Driver 85
  `Alexsandra hidalgo` is `is_active = false`, which also explains the 11
  violations whose `driver_name` matches no active driver row.

  🔴 **Correction, Dec 23 (Jose):** those 11 violations are **not**
  un-annotatable. An earlier report claimed no one could add photos to
  them; that was wrong. The driver-identity branch gates the **driver**
  path only. `add_violation_photo` allows "a company admin in the same
  company at any time; super-admin always" (its own COMMENT), and the CA's
  own creation path writes `violation_photos` directly. The CA can add
  photos to all 11 today. What is lost is only the *driver's* ability to
  annotate their own older work.
- **No company has duplicate `drivers` rows for one email.**
- Across the whole database, **the only active driver with a blank name
  was id 81** (Test-LEGACY).

So this is **not** currently breaking A1. It is a latent fragility: the
check is keyed on a display string that nothing forces to be present,
unique, or stable. A1 renaming a driver, or onboarding one without a
name, breaks the stamp for that person with no error anyone would connect
to the cause.

### It does **not** close B27

B27 ("Replace `driver_name` with `driver_id` FK", deferred until A1
driver #7) is a different and larger change. `driver_name` is **printed
on the tow ticket** — it is evidence text, not a join key. This plan adds
an authoritative actor column for *authorisation checks only* and leaves
`driver_name` exactly as it is. B27 stays deferred.

---

## The design

### Phase 1 — capture (no behaviour change)

```sql
ALTER TABLE public.violations ADD COLUMN created_by_user_id UUID;

CREATE FUNCTION public.violations_stamp_created_by() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  -- Only ever sets it on INSERT, never overwrites, never on UPDATE.
  NEW.created_by_user_id := auth.uid();
  RETURN NEW;
END $$;

CREATE TRIGGER violations_stamp_created_by_trigger
  BEFORE INSERT ON public.violations
  FOR EACH ROW EXECUTE FUNCTION public.violations_stamp_created_by();
```

No column grant, so nothing but the trigger writes it. Phase 1 changes no
decision anywhere — it only starts recording.

### Phase 2 — switch the comparisons

In `set_violation_observed_at` and `add_violation_photo`, replace the
name comparison with:

```sql
IF v_row.created_by_user_id IS NULL THEN
  RETURN jsonb_build_object('error', 'issuing_driver_unknown');
ELSIF v_row.created_by_user_id <> v_uid THEN
  RETURN jsonb_build_object('error', 'not_the_issuing_driver');
END IF;
```

🔴 **The NULL branch is explicit and comes first, on purpose.**
`NULL <> v_uid` evaluates to UNKNOWN, and an `IF` on UNKNOWN takes the
ELSE path — so a single `IF v_row.created_by_user_id <> v_uid THEN
refuse` would **admit** every pre-trigger row instead of refusing it.
That is the same shape as the `NULL IN (list)` scope-gate bypass already
written down in this project's notes, and the reason it gets its own
branch rather than a clever one-liner.

### No backfill

The only way to backfill `created_by_user_id` on the 275 existing rows is
to match `driver_name` against `drivers.name` — the very comparison being
replaced, applied to the rows most likely to be wrong. **So: no backfill**,
consistent with the Dec 20 ruling on the cascade. Existing rows keep
NULL, and the NULL branch above decides what that means per surface:

| Surface | Reach | Effect of NULL |
|---|---|---|
| `set_violation_observed_at` | drafts **< 10 minutes old** (`c_stamp`) | None in practice. Every row it can reach will have been written by the trigger. |
| `add_violation_photo` | reaches **older** violations | A driver cannot add a photo to a pre-trigger violation of their own. **Decision needed.** |

**Open decision for Jose:** for `add_violation_photo` on a NULL row,
either (a) refuse with `issuing_driver_unknown` — strict, and a driver
loses the ability to add a photo to their own older tickets, or (b) fall
back to the name comparison **only when the column is NULL** — keeps
today's behaviour for old rows and the new behaviour for everything
written from Phase 1 onward, at the cost of carrying both predicates for
a while. My recommendation is **(b)**, with the fallback marked for
deletion once the oldest NULL row is beyond any practical photo-add
window.

---

## 🔴 Canary first — the assumption that has to be proven

Everything above rests on one unproven claim: **that `auth.uid()` returns
the caller's id inside a BEFORE INSERT trigger, when the INSERT comes
from a `SECURITY DEFINER` function called over PostgREST.**

Violations are not inserted directly. They are written by
`driver_create_violation_with_snapshot`, a DEFINER function. `auth.uid()`
reads `request.jwt.claims`, a GUC rather than a role, and a GUC should
survive the DEFINER boundary — but "should" is exactly the word that
produced the `audit_logs.record_id` TEXT bug, which passed five source
gates and failed on the first real call.

So Phase 1 is applied and then **canaried with a real driver session
before Phase 2 is written**, not after:

1. Create the column and trigger (Phase 1 only).
2. Mint a real session for a Test-LEGACY driver — `sessionAs()`, the same
   way the UAT does, not the service role. 🔴 **The service role must not
   be used for this canary**: it carries no JWT claims, so `auth.uid()`
   would be NULL and the canary would "fail" for a reason that has
   nothing to do with the question.
3. Create a violation through the real create path
   (`driver_create_violation_with_snapshot`), not a raw INSERT.
4. Read `created_by_user_id` back and compare it to that session's
   `userId`.

| Outcome | Meaning | Action |
|---|---|---|
| Equals the session's user id | The assumption holds. | Proceed to Phase 2. |
| NULL | `auth.uid()` is empty in that context. | **Stop.** Phase 2 as written cannot work; fall back to passing the actor in as a parameter from the DEFINER function, which has its own spoofing question to answer. |
| A different id | Something else is supplying claims. | **Stop and report.** This is worse than NULL. |

A raw-INSERT canary would pass in all three cases and prove nothing,
because the DEFINER boundary is the whole question.

**There is no precedent to lean on.** `auth.uid()` appears in several
applied migrations, but a search of `migrations/` finds it used inside a
**trigger function nowhere** — every existing use is in a DEFINER RPC
body called directly. So this would be the codebase's first
`auth.uid()`-in-a-trigger, which is why it gets a canary rather than an
assumption.

---

## Apply table

| # | Step | Kind | Gate |
|---|---|---|---|
| 1 | Column + trigger + COMMENTs | DDL | executing verification: column exists, trigger present and BEFORE INSERT, no column grant, UPDATE does not overwrite |
| 2 | **Canary** with a real driver session | script, Test-LEGACY only | the table above; a NULL result stops the arc |
| 3 | Patch `set_violation_observed_at` | live body patch | 🔴 `body_md5` pre-flight against Jose's backup first |
| 4 | Patch `add_violation_photo` | live body patch | 🔴 `body_md5` pre-flight; plus the NULL-row decision from §Phase 2 |
| 5 | UAT additions | script | see below |

Steps 3 and 4 patch live function bodies, so each gets the pre-flight
shape that worked for step 9 on Dec 21: a read-only `SELECT` returning
`READY` / `ALREADY_APPLIED` / `BLOCKED_*` plus `body_md5` and
`body_chars`, so a mismatch is found before an apply, not by one.

## UAT additions

The existing fixtures already cover both branches and should be reused
rather than rebuilt:

- **drivers id 81** (`legacy-driver@…`) — the blank-name case.
- **drivers id 127** (`legacy-driver2@…`, "Test Driver 3") — the named
  colleague added Dec 21, which is what made `not_the_issuing_driver`
  measurable instead of assumed.

New checks: the issuing driver can stamp **even with a blank
`drivers.name`** (the defect this closes — it must flip from
`issuing_driver_unknown` to `{"ok":true}`), the named colleague still
cannot, and a pre-trigger NULL row behaves per the §Phase 2 decision.

🔴 The blank-name check is the one that proves the whole arc, and it is
currently asserted the *other* way round in
`scripts/verify-observed-time.ts` and `scripts/verify-photo-add-hide.ts`
— both assert that the nameless driver gets `issuing_driver_unknown`.
**Those assertions must be inverted in the same commit as Phase 2**, or
the gates will go red on the fix and read as a regression.
