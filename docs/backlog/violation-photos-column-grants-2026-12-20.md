# violation_photos has row-level UPDATE policies and no column grants

**Filed 2026-12-20, during the add/hide-photos build. Not fixed — out of that GO's scope.**

## What is true

`violation_photos` carries three UPDATE policies from
`20260516_violation_media_softdelete_commit_c1.sql`:

- `violation_photos_manager_update`
- `violation_photos_company_admin_update`
- `violation_photos_driver_update_preconfirm`

plus `violation_photos_admin_all`. None of them carries a column list,
because RLS cannot express one. They gate **which rows** a role may
write, never **which columns**.

So after the hide feature ships, a manager or a driver can write
`hidden_at`, `hidden_by` and `hidden_reason` directly through PostgREST,
without `hide_violation_photo`, without a reason, and without an audit
row. The same is true of `added_by_email`, `added_by_name` and
`added_after_submit` — a photo can be relabelled as someone else's, or
as an original rather than a later addition.

`violations` does not have this problem: `20260904_violations_column_
grant_tightening.sql` revoked the table-wide grant and replaced it with a
positive 19-column allowlist, so a column added there is closed until
someone opens it deliberately. `violation_photos` never got that
treatment.

## What it does not allow

- No DELETE. Those roles have no DELETE policy on the table, and the
  parent `violations` DELETE policies gate `is_confirmed = false`.
- The storage object is untouched either way.
- It is **detectable**. The RPCs write an audit row; a direct write does
  not. `VQ.P5` in
  `wip-20261220_violation_photos_add_and_hide_verification.sql` counts
  hidden photos against `VIOLATION_PHOTO_HIDDEN` audit rows and raises,
  naming the offending ids, if hidden exceeds audited.

## Why it was not fixed in that commit

Giving `violation_photos` the same positive column allowlist means a
pre-flight against every writer of the table — the driver create flow,
the CA create flow, `MediaRemovalDialog`, `regenerate_tow_ticket`'s
carry-forward INSERT, the B113 bulk paths and the demo seeder — because
a column-grant denial surfaces as a relation-level `42501` whose
Postgres HINT tells the reader to re-grant the whole table. Getting that
list wrong breaks photo upload for everyone, silently, on the next
violation.

That is its own commit with its own pre-flight, not a rider on this one.

## The smallest correct fix, when it is ruled

1. Enumerate every writer of `violation_photos` and the exact columns
   each one names. The two create flows name `violation_id, photo_url`
   and nothing else today.
2. `REVOKE INSERT, UPDATE ON public.violation_photos FROM authenticated`.
3. `GRANT INSERT (violation_id, photo_url) ON public.violation_photos TO
   authenticated` — the create flows.
4. `GRANT UPDATE (removed_at, removed_by_email, removed_by_role,
   removal_reason) ON public.violation_photos TO authenticated` — the
   pre-confirm discard, which must keep working.
5. Grant **nothing** on `hidden_*` or `added_*`: the RPCs are DEFINER and
   run as the owner, for whom column grants do not apply.
6. Pair it with a verification that reads `pg_attribute.attacl` — not
   `information_schema.column_privileges`, which under-reports in this
   project — and asserts the exact column set.

Same shape as `20260904`, one table over.
