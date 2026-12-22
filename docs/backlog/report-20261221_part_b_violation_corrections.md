# Part B — correct a violation without voiding it: read-only report

**Dec 21, 2026 · branch `violation-corrections-part-b` · nothing built, nothing applied, nothing pushed to main.**

Everything below was measured against the production database and the
working tree today, not inferred from migrations. Where a fact can only
come from the live catalog, it is marked 🔶 **Jose must run the query** —
the repo is not the audit surface for RLS.

---

## 1. Where each field is stored

`public.violations` has **51 columns**. The four correctable groups:

| Group | Column(s) | Type | Set on (of 275 rows) | Length seen |
|---|---|---|---|---|
| Reason / type | `violation_type` | TEXT, **no CHECK constraint** | 275 / 275 | code strings |
| Vehicle details | `vehicle_make`, `vehicle_model`, `vehicle_color` | TEXT | 245 / 244 / 244 | 3–11, 1–13, 3–10 |
| Location / space | `location` | TEXT, free text | **53 / 275** | 1–40 |
| Notes | `notes` | TEXT | 96 / 275 | 8–81 |

Out of scope by decision 4 and confirmed present: `plate`, `property`,
`observed_at` (+ `observed_at_corrected_at`), and the photo tables.

🔴 **There is no space column and no FK to `spaces`.** "Location / space"
is the one free-text `location` column. Sample values are human phrases,
not identifiers: `"Building A rear lot"`, `"Visitor spot 7"`,
`"Mailroom curb"`, `"Reserved row 12"`.

### The reason vocabulary is NOT per-company

The GO asks that a new reason "come from the company's own violation-type
list." **That list does not exist, by an explicit standing decision.**
`app/lib/tow-reasons.ts` says so in its header, signed off 2026-06-22:

> CURATED. NOT EDITABLE. NOT EXTENSIBLE PER COMPANY. Adding a
> non-standard reason is a legal-counsel question, not a product feature.
> The list is hardcoded to Chapter 2308 alignment on purpose; no admin UI
> to add reasons, no per-company customization. This is a COMPLIANCE
> POSTURE, firmer than a deferral.

So the only correct validation is: **the new reason must be one of the 17
canonical codes in `TOW_REASONS`** (16 reasons + `other`). I have assumed
that reading and will build to it unless the Architect says otherwise.

Good news on the legacy shape. The file warns that old rows hold freetext
labels (`'Fire Lane'`) while new rows hold codes (`'fire_lane'`), with
`displayTowReason()` falling back to the raw value. **Measured today: all
275 rows already carry a canonical code; zero legacy freetext.** So
"correcting a legacy row re-vocabularises it" is not a live hazard. It is
a snapshot, not a guarantee, so the RPC should still accept the row as it
finds it and only validate the *new* value.

### 🔴 `other` collides with add-only notes

`other` is a code whose human description is stored **in `notes`**, with a
minimum of 10 characters, and that text **prints on the tow ticket**
(`app/driver/page.tsx:1406`, `OTHER_NOTE_MIN_LENGTH`). Two consequences:

- Correcting a type **to** `other` must also require a note. Since notes
  are add-only, an appended note satisfies it — compatible, but the RPC
  has to enforce it or `other` lands with no description.
- Correcting a type **away from** `other` leaves the old description in
  `notes`, and add-only means it cannot be removed. The ticket then
  carries an explanation for a reason no longer claimed. **Decision
  needed** (§7).

---

## 2. How "a tow ticket exists" is detected

Three candidate signals exist. They disagree, and the disagreement
decides whether decision 3 actually holds.

| Signal | Rows |
|---|---|
| `tow_ticket_generated = true` | **35** |
| `tow_ticket_generated_at IS NOT NULL` | 35 |
| `status = 'tow_ticket'` | 30 |
| 🔴 flag true **but** status is not `tow_ticket` | **5** (4 `resolved`, 1 `disputed`) |
| status `tow_ticket` but flag not true | **0** |
| stamp set but flag not true | **0** |

**`tow_ticket_generated` is the superset and the only safe gate.** A
towed violation moves on to `resolved` or `disputed` later, so gating on
`status = 'tow_ticket'` would leave **5 genuinely towed violations
correctable**. The flag and the timestamp agree exactly (35 = 35), so
either works; the flag is what the rest of the codebase already uses.

This also closes the open question in my notes about the
`tow_ticket_generated` ↔ `status='tow_ticket'` pairing: they are not
equivalent, the flag is authoritative, and status is a lifecycle value
that advances past it.

**Precedent to copy verbatim:** `app/lib/tow-reference.ts`'s
`canSetTowReference()` already encodes exactly this rule — refuse on
`voided_at`, refuse on `tow_ticket_generated === true` — with the comment
that the client gate is a courtesy and the RPC re-checks. Part B should
add `canCorrectViolation()` beside it in the same shape.

---

## 3. What the create form accepts for location and notes

Asked for explicitly in the GO. The answer is: **almost nothing is
enforced.**

- `location` — `app/driver/page.tsx:3355`. A plain text input. **No
  `maxLength`, no `required`, no pattern.** Placeholder only:
  `"e.g. Space A-14, North lot"`.
- `notes` — `:3483`, a bare `<textarea>`. No `maxLength`. The only rule
  is the conditional ≥10 characters when the type is `other`.
- `vehicle_color` / `vehicle_make` — plain inputs, placeholders only.

So "follows whatever the create form accepts today" means *anything,
including empty*. Since corrections are the one path that edits an
evidence record, I propose the RPC be **stricter than the create form**:
trim, reject empty-after-trim for a field being set, and cap length. The
observed maximum is 40 characters for `location`; I suggest a 120-char
cap for `location` and the vehicle fields and no cap on an appended note
beyond a sane 1,000. **Decision needed** (§7) — this is deliberately
tighter than today's form and that is a product choice, not mine.

---

## 4. Design: amendment columns vs a table

### What the observed-time correction did, and why

Step 3 of the Dec 20 batch used **both** mechanisms, and its header
explains the split. Quoted because the reasoning transfers directly:

> One nullable timestamp on the row makes the marker a field read … a
> list card would need a second query across `audit_logs` per render, and
> `audit_logs` is one of the tables where a PostgREST read silently stops
> at 1,000 rows — so the marker would quietly stop appearing on the
> **oldest** corrections first, which is the opposite of how a tamper
> marker should fail.

So: a marker **column** for "was this corrected", and `audit_logs` for
"what changed". The audit side then cost us a live bug the same week —
`audit_logs.record_id` is TEXT, so the history reader raised
`42883 text = bigint` on every call until step 3b cast it. `audit_logs`
also has no FK or cascade, so its rows outlive deleted violations.

### Recommendation: a dedicated table **plus** one marker column

**`public.violation_corrections`** — append-only, one row per corrected
field per correction:

```
id              BIGSERIAL PK
violation_id    BIGINT NOT NULL REFERENCES violations(id) ON DELETE CASCADE
field           TEXT NOT NULL      -- 'violation_type' | 'location' | 'vehicle_make' | ... | 'notes_appended'
old_value       TEXT               -- NULL only for notes_appended
new_value       TEXT NOT NULL
reason          TEXT NOT NULL
corrected_by    TEXT NOT NULL      -- email, as the other tables store actor
corrected_at    TIMESTAMPTZ NOT NULL DEFAULT now()
```

plus **one** marker column on `violations`:

```
corrected_at    TIMESTAMPTZ        -- NULL = never corrected; written only by the RPC
```

Why this over the alternatives:

- **vs. amendment columns per field** (`violation_type_corrected_at`,
  `location_corrected_at`, …): four more columns on a 51-column table,
  and they still cannot hold *history* — only "the last time this
  changed". The GO requires the full history with old and new values, so
  a table is needed regardless; adding per-field columns on top is
  duplicate state to keep in step.
- **vs. `audit_logs` alone** (the observed-time shape): inherits the
  TEXT `record_id` cast, the missing cascade, and the 1,000-row cap. A
  per-violation read filtered by `violation_id` on a dedicated table is
  bounded and cheap, and the FK means corrections die with their
  violation instead of becoming orphans.
- The marker column is kept **because** the list cards need it as a field
  read, for exactly the reason quoted above. One shared `corrected_at`
  rather than four, with the table saying which fields.

**An audit row is still written per correction** (`VIOLATION_CORRECTED`,
flat `old_values` / `new_values`, reason in `notes`) because the GO asks
for it and because the global trail should show the action alongside
every other one. The table is the queryable history; the audit row is the
trail entry.

### Functions

Mirroring the observed-time precedent exactly:

- `correct_violation_fields(p_violation_id BIGINT, p_violation_type TEXT,
  p_location TEXT, p_vehicle_make TEXT, p_vehicle_model TEXT,
  p_vehicle_color TEXT, p_append_note TEXT, p_reason TEXT)` — DEFINER,
  CA-only, NULL means "leave this field alone", refuses by
  `RETURN jsonb_build_object('error', '<key>')`.
- `get_violation_corrections(p_violation_id BIGINT)` — DEFINER reader for
  the history panel.

One function for all fields, so a multi-field correction is one audit
event with one reason, which is what a CA fixing a mis-tapped form
actually does.

---

## 5. B178 — what is actually open

**B178 was implemented on 2026-06-11**, not deferred.
`migrations/20260611_b178_evidence_field_lockdown.sql` added
`AND is_confirmed = false` to the `USING` of all four UPDATE policies
(admin / company_admin / driver / manager), deliberately leaving
`WITH CHECK` without the clause so the confirm transition still passes.
Its header records the reasoning for choosing drafts-only RLS over
column-level grants: under column grants, `is_confirmed` must stay
writable, so a tenant role could un-confirm a row and then edit it.

The 2026-07-03 RLS performance sweep rewrote all four policies — and
**preserved the clause in every one**. Nothing after 2026-07-03 touches a
`violations` policy in this repo.

Corroborating evidence from the application side, measured today:

- **No client-side `.update()` on `violations` anywhere.** The only
  direct writes are 8 `.delete()` calls, all draft discards, which F10
  already gates to drafts.
- **No API route writes `violations` at all** — nothing under `app/api`
  inserts, updates or deletes it, so the service-role bypass is not in
  play.
- The entire write surface is **13 DEFINER RPCs**.

So the honest status is: **B178 appears closed, and Part B does not need
to change a policy — it needs to prove the claim.** What is missing is a
catalog read, because dashboard edits never enter the repo:

🔶 **Jose runs this (read-only), and it becomes step 0's pre-flight:**

```sql
SELECT polname,
       CASE polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT'
                   WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE'
                   WHEN '*' THEN '🔴 ALL' END AS command,
       pg_get_expr(polqual,      polrelid) AS using_clause,
       pg_get_expr(polwithcheck, polrelid) AS with_check
  FROM pg_policy
 WHERE polrelid = 'public.violations'::regclass
 ORDER BY polcmd, polname;
```

Three things to read off it, and the step is BLOCKED unless all three hold:

1. Every `UPDATE` policy's `using_clause` contains `is_confirmed = false`.
2. **No policy has command `ALL`** — a `FOR ALL` policy would grant
   UPDATE with no `is_confirmed` clause and silently reopen B178. The
   B40 capture file did create `admin_all_violations` as `FOR ALL`; the
   B155.2 F10 sweep was supposed to replace it with per-command policies.
   That replacement is exactly the kind of thing to confirm rather than
   assume.
3. The policy set matches the four roles and nothing unexpected.

---

## 6. Display surface

Every view that renders a corrected value needs the marker. Counted
today:

- `violation_type` renders through `displayTowReason()` at **30 call
  sites across 13 files** (the helper's own header says every render must
  go through it). The marker has to live next to the helper's output, not
  be bolted onto each site, or the 31st site will be missed.
- `app/components/PostConfirmationEditModal.tsx` (396 lines) is the
  natural UI home. It already: displays all four field groups read-only,
  re-queries on open, refuses edits on voided violations, and renders
  `· corrected` for `observed_at_corrected_at` at line 241 — the exact
  marker vocabulary to reuse.
- 🔴 **It is mounted exactly once, in `app/company_admin/page.tsx`** — so
  the UI is already CA-only in practice. But its `EditableRole` prop type
  admits `manager` and `admin`, and `app/manager/page.tsx:5913` carries a
  B182 comment explaining that PMs were deliberately denied media
  authority. **The CA gate must sit inside the component on
  `userRole === 'company_admin'`, not on the single call site**, or a
  future manager mount inherits field editing silently. This is the
  leasing-agent write-expansion trap in a new place.
- Also to cover per the GO: CA list and detail, manager list and
  `get_pm_ticket_summary`, the driver's own list, the public ticket
  (`get_violation_by_view_token`), and CSV export
  (`app/lib/tow-log-export.ts` and the export paths in `manager/page.tsx`,
  `history/page.tsx`, `admin/page.tsx`).

🔴 The public ticket reader projects **an explicit key list**, not
`to_jsonb(v.*)` — that is what hid `observed_at` from it until yesterday.
Any new column Part B adds must be added to that projection by hand, and
the verification must call the function, not read its source.

---

## 7. Decisions I need before building

1. **Reason vocabulary** — confirm the validation is "one of the 17
   canonical `TOW_REASONS` codes", since no per-company list exists.
2. **Correcting away from `other`** — the old ≥10-char description stays
   in `notes` forever under add-only. Leave it (and accept a stale
   explanation on the ticket), or allow this one case to mark it
   superseded?
3. **Correcting to `other`** — require an appended note of ≥10 chars in
   the same call? (Recommended: yes, refuse `other_requires_note`.)
4. **Validation stricter than the create form** — trim, reject
   empty-after-trim, cap `location` and vehicle fields at 120 chars?
5. **Notes mechanics** — append into `violations.notes` with a separator
   *and* record the appended text in the table (recommended), or keep
   `notes` untouched and render the appended notes from the table?
6. The GO's own open item: a CA adding a note after a tow ticket exists
   is currently blocked by decision 3. Left blocked.

---

## 8. Proposed apply table

Nothing here exists yet. Each verification is self-contained and
executes, not just reads source. Steps are numbered for the hand-off.

| # | Step | File | Pre-flight | Applies to |
|---|---|---|---|---|
| 0 | B178 catalog read — the query in §5 | `wip-partb_step0_b178_policy_preflight.sql` | is itself the pre-flight | read-only |
| 1 | `violation_corrections` table + RLS + grants + `violations.corrected_at` | `wip-partb_step1_corrections_table.sql` | — | DDL |
| 2 | `correct_violation_fields` DEFINER function | `wip-partb_step2_correct_fields_rpc.sql` | — | new function |
| 3 | `get_violation_corrections` DEFINER reader | `wip-partb_step3_corrections_reader.sql` | — | new function |
| 4 | Project `corrected_at` into the two ticket readers | `wip-partb_step4_ticket_readers.sql` | 🔴 body md5 pre-flight, both functions | patches live bodies |
| 5 | UI — modal field editing + markers + history panel | code only | — | after 1–4 |
| 6 | UI — list markers, PM summary, driver list, exports | code only | — | after 4 |

Steps 1–3 create new objects, so they need no body guard. **Step 4 patches
two live function bodies and gets a pre-flight that prints `body_md5` for
comparison against Jose's backup**, in the shape that worked for step 9
yesterday.

---

## 9. Risk notes

- **Medium risk, as the GO says, because it edits the evidence record.**
  The mitigations that matter: append-only history with the original
  always recoverable, one DEFINER function as the only writer, and the
  tow-ticket block gated on `tow_ticket_generated` rather than `status`.
- The error-copy count gate from Dec 21 applies: every refusal key gets
  user-facing copy in a `VIOLATION_CORRECTION_ERROR_COPY` map, and the
  gate asserts the **count** of keys the SQL can return against the map,
  the way the 20 observed-time keys are asserted now.
- UAT runs on Test-LEGACY only, with the sentinel cleanup pattern fixed
  yesterday — `bail()` throws so cleanup runs, canaries are deleted by
  `violation_id`, and the run checks afterwards that nothing is left.
