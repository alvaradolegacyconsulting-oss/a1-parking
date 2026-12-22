# Part B — correct a violation without voiding it: hand-off

**Branch `violation-corrections-part-b`. Dec 21, 2026.**
Database half built and fixture-verified. **Nothing applied to production. Nothing pushed to main.**
Read [report-20261221_part_b_violation_corrections.md](report-20261221_part_b_violation_corrections.md) first — this file assumes it.

---

## Apply table

Apply in order. Run each step's verification before the next. 🔴 marks a step that touches something already live.

| # | Apply | Then verify with | Notes |
|---|---|---|---|
| **0** | `wip-partb_step0_b178_policy_preflight.sql` | — it *is* the check | **Read-only.** B178 proof. Verdict must be `✅ READY`. **Stop and report** on `BLOCKED_FOR_ALL_POLICY_PRESENT` or `BLOCKED_RLS_DISABLED`, per the ruling. Also prints the grant state. |
| **1** | `wip-partb_step1_corrections_table.sql` | `wip-partb_step1_corrections_table_verification.sql` | New table + `violations.corrected_at`. Creates only; a second apply fails on "already exists", which is correct. |
| **1b** | `wip-partb_step1b_observed_at_comment_truth.sql` | re-run step 1's verification — VC.6 flips to ok | **Comment only.** Corrects a false claim on `observed_at`'s live COMMENT. Does not block step 2. |
| **2** | `wip-partb_step2_correct_fields_rpc.sql` | `wip-partb_step2_correct_fields_rpc_verification.sql` | The single audited writer. New function. |
| **3** | `wip-partb_step3_corrections_reader.sql` | `wip-partb_step3_corrections_reader_verification.sql` | CA-only history reader. New function. |
| **4a** | `wip-partb_step4a_public_correction_view.sql` | covered by step 4b's `CV.1` | New helper. Granted to **nobody** on purpose. Nothing to check on its own beyond existence. |
| **4b pre** | `wip-partb_step4b_ticket_readers_preflight.sql` | — it *is* the pre-flight | 🔴 **Read-only. Run before 4b.** Prints `body_md5` per reader — compare against your backups. Both must say `✅ READY`. |
| **4b** | `wip-partb_step4b_ticket_readers.sql` | 🔴 `wip-partb_step4b_ticket_readers_verification_v2.sql` | 🔴 **Patches two live bodies** — the motorist ticket and the PM summary. **Use v2**; v1 reported a false failure (below). |

**Code ships after step 4b, not before** — the UI reads keys that step 4b adds.

### 🔴 v1 of 4b's verification reported a false failure — use v2

v1's CV.4 asserted `corrections_view` at the **top level** of
`get_violation_by_view_token`'s payload and failed with
*"carries NO corrections_view key. Keys present: photos, violation."*

The patch was fine; the check was wrong. That reader returns a **nested**
payload — `{violation: {...}, photos: [...]}` — which
`app/ticket/view/[token]/page.tsx:94` has always destructured that way.
The patch anchors on `observed_at`, which lives *inside* the violation
object, so `corrections_view` landed beside it, which is where it
belongs. `get_pm_ticket_summary` returns a **flat** object, so its key
genuinely is top level. v2 resolves the container first and prints which
shape it found.

The "20 keys and no observed_at" measurement from Dec 21 that shaped v1
was taken on that inner object and then carried forward as though it were
the whole payload. That is where the error came from.

### On `body_md5` and this morning's backups

The pre-flight's md5 will **not** match a backup taken before Dec 21,
because the Dec 20 batch's step 5 rewrote both readers that day. Fresh
backups taken immediately before 4b are the right reference, which is
what Jose did.

### Two things to know before you start

🔴 **Steps 4a and 4b must both be applied, in that order.** 4b patches both readers inside one `DO` block: if either is already patched the block raises and Postgres rolls back the patch it just made to the other. That makes a double apply safe (nothing changes) but means 4b **cannot repair a mixed state**. The pre-flight reports a verdict per function so a mixed state is visible first. One `READY` and one `ALREADY_APPLIED` → stop and report.

🔴 **Step 0 is a real gate, not a formality.** If it returns anything but READY, Part B's premise — confirmed violations change only through the DEFINER function — is false, and steps 1–4 would be built on it.

---

## What each step does

**0** reads `pg_policy` for `violations` and returns one verdict row. It looks hardest for a surviving `FOR ALL` policy (which grants UPDATE with no `is_confirmed` clause and reopens B178 while all four named UPDATE policies still read correctly) and for row security being disabled (under which a policy listing looks identical). It also prints `relacl`/`attacl` so the grant claims in step 1's comments are measured rather than trusted.

**1** creates `violation_corrections` — append-only, one row per corrected field per correction, with a real FK and `ON DELETE CASCADE` — plus `violations.corrected_at` as the list marker. RLS on with **zero policies** and no grant to `anon` or `authenticated`: the DEFINER functions are the only access path.

**1b** rewrites one COMMENT. The old text claimed `observed_at` "carries no column grant, so nothing else can set it". Measured false on a throwaway Postgres: a column-level `REVOKE` cannot narrow a table-level grant — it is accepted, changes nothing, and leaves no catalog trace — and `violations` carries exactly such a grant. What actually protects the column is B178 (no UPDATE on confirmed rows) plus the one-shot stamp window. Only the explanation was wrong.

**2** `correct_violation_fields()`. CA + admin, reason ≥ 5 chars, `NULL` means leave the field alone, no way to clear a field in v1. Refuses: voided, `tow_ticket_generated IS TRUE`, a reason outside the 17 canonical codes, `other` without a ≥10-char description, a description without a correction to `other`, >120-char values, >1000-char notes, whitespace-only values, and a no-op. Writes one history row per changed field, exactly one audit row (`VIOLATION_CORRECTED`, flat old/new, reason in `notes`), and stamps the marker.

**3** `get_violation_corrections()` — the full history, **CA + admin only**, matching both existing history readers (the observed-at and tow-reference ones both refuse managers). Always returns a `corrections` array, empty when there are none, so "never corrected" is distinguishable from "the read failed".

**4a** `violation_correction_public_view()` — the reduced view for everyone else: field, old, new, when, plus the `other` description and a flag saying the reason was corrected *away* from `other`. **No `corrected_by`, no `reason`.** Granted to nobody; its callers are DEFINER functions that run as the owner.

**4b** adds one key, `corrections_view`, to each ticket reader by calling 4a. One insertion per body instead of four.

---

## Decisions I made that you have not seen

Three, all flagged rather than buried:

1. **The full history is CA-only; other surfaces get the original value without the actor or the reason.** The ruling says tapping shows "the original value and the full history" on every view including the public ticket. A motorist page listing a CA's email beside "driver tapped the wrong reason" discloses staff identity and internal process to anyone holding a ticket link, so the public and manager surfaces get the fact of the correction and the value it replaced, and the CA keeps who and why. Say the word and I will widen it.

2. **The `other` description resolves from two places, by one rule.** A row *created* as `other` keeps its description in `notes` (unchanged create-form behaviour); a row *corrected to* `other` keeps it on the correction row (your ruling). The single rule everywhere is **"latest correction to `other`, else `notes`"**, and it lives in 4a so no surface re-derives it.

3. **The notes label needs two conditions, not one.** "Corrected away from `other`" is not sufficient to label `notes` as the original description: a row created as `fire_lane`, corrected to `other` and then back, never had a description in `notes` — its description lived on the correction row — so labelling its notes "Original description (reason corrected from Other)" would relabel an ordinary note. The flag is therefore *original reason was `other`* **and** *current reason is not*. Found on a fixture, after the first version got it wrong.

---

## What is NOT built yet

- **UI** — field editing inside `PostConfirmationEditModal` with the CA gate **inside the component** on `userRole === 'company_admin'` (per your ruling), the `Corrected` markers, the history panel, and the manager / driver / export surfaces.
- **`scripts/verify-violation-corrections.ts`** — including the gate that parses **both** the SQL code list and `app/lib/tow-reasons.ts` and asserts they are equal. The 17 codes are duplicated in SQL because SQL cannot read TypeScript; that is the B34 drift shape and this gate is its mitigation.
- **UAT steps B2, B3, B4** on Test-LEGACY. The SQL verifications say plainly what they cannot prove: every function resolves the caller, and the SQL Editor has no JWT, so the role matrix, the tow-ticket block, the Other rules and append-only notes are **not** verified by a green PASS there.

---

## How it was tested

Every file was applied to a throwaway Postgres 16 against a fixture of `violations`, `properties`, `companies`, `audit_logs` and stubs for `auth.jwt()`, `get_my_role()` and `get_my_company()`, then exercised:

- **All 9 input refusals** and **all 7 role/row-state refusals** returned the right key.
- **Happy paths**: single field, multi-field, correcting to `other`, and two note appends — the original note survived both, blank-line separated, and the history recorded the appended text rather than the concatenation.
- **Six history rows**, `other_description` only on the reason row, a NULL previous value preserved as JSON null, one audit row per call with the reason verbatim.
- **Step 0** against all five of its branches (ready / `FOR ALL` / ungated UPDATE / RLS off / no UPDATE policy).
- **Step 1's verification** against four negative controls — dropped CHECK, added policy, granted role, and the comment in both states.
- **Step 4b** applied, re-apply refused, pre-flight correct before and after, and `CV.4` executed the motorist reader end to end: `corrections_view` **present**, count 0 on a fresh canary, no actor or reason, `observed_at` intact, canary removed and read back.

Three real bugs were caught this way and would not have been caught by reading:

- `v_changed || 'location'` resolves to array-concat, so Postgres tried to read the untyped literal as an array and the **happy path only** died with `malformed array literal: location` — a message that names a column and sounds like a data problem.
- `other_description` survived a later correction away from `other`, so a ticket reading "Fire Lane" carried a description of something else.
- The notes label fired for rows whose notes never held a description (decision 3 above).

All fixture containers removed.

---

## UI + UAT — 2026-12-21, evening

**Deploy state: NOT DEPLOYED.** `main` is at `a533c44` (the Dec 20 ship
record) and Vercel serves that. Part B's code is `076e012` on
`violation-corrections-part-b`, pushed, unmerged. Nothing in this
section is live. Per the GO I do not merge to `main` myself.

### Green

| Gate | Result |
|---|---|
| `npm run verify:corrections` | all green — 7 sections |
| `npx tsc --noEmit` | exit 0 |
| `npm run build` | compiles |
| `npm run uat -- --step B2` | **PASS, 35 checks** |
| `npm run uat -- --step B3` | **PASS, 8 checks** |
| `npm run uat -- --step B4` | **PASS, 10 checks** |

Run on Test-LEGACY only. Test tenant read back clean after: 0 `ZZ%`
canaries, 0 `violation_corrections` rows, 0 `VIOLATION_CORRECTED` audit
rows.

### What B4 is for

Both ticket readers resolve the caller — `get_pm_ticket_summary` by role
row, `get_violation_by_view_token` by token — so **neither is callable
from the SQL Editor**, and the step 4b verification says so itself. B4
calls one through a real manager session and the other through a real
anonymous client. It is the only executed proof that 4b's patch landed
in a branch either reader actually reaches.

### 🔴 Two defects B4 found that nothing else would have

**1. The Corrected marker on both ticket pages read `v.corrected_at`,
which those readers do not project.** 22 keys under `violation` on the
motorist's ticket, 25 on the manager's; `corrected_at` is in neither.
It compiled, it type-checked, and it was `undefined` on every ticket.
This is the same defect as `observed_at` going missing from the motorist
ticket for a day — same two functions, three weeks later, because both
project an explicit key list. Fixed: the ticket surfaces call
`hasCorrectionsOnTicket()`, which reads `corrections_view`; their types
no longer declare `corrected_at` at all, so it cannot compile there
again; and gate section 7 fails if either page reads it. Controlled by
reintroducing the bug (red) and restoring (green).

The operator **lists** are the other way round — they select columns, so
they have `corrected_at` and no `corrections_view`. That is why these
are two functions and not one clever one.

**2. A corrected violation reaches a ticket by exactly one route.**
`get_pm_ticket_summary` refuses `not_ticketed` unless
`tow_ticket_generated` is true, and the view token is minted only by the
stamping path — while Part B refuses to correct anything already
ticketed. So: **corrected while still correctable, ticketed
afterwards.** B4 sets that order up and asserts both ends of it
(`B4.0`). Every `corrections_view` that appears on a production ticket
will have arrived this way.

### 🔴 OPEN — the PRINTED tow ticket does not label the stranded "Other" text

Your ruling says every view **including the ticket** labels notes that
were an Other description. Two surfaces print notes with a bare `Notes`
label and I have **not** changed them:

- `app/driver/page.tsx:2115` and `:2198` — the driver's print at the scene
- `app/company_admin/page.tsx:4525` and `:4584` — the CA's legacy inline reprint

The web ticket at `/ticket/view/[token]` is **not** affected: it renders
no notes field at all, so there is nothing there to mislabel.

Why I stopped rather than patched it: the flag lives in
`violation_correction_public_view`, which step 4a grants to **nobody**,
and the driver path has no route to the history at all (step 3 is CA +
admin, correctly). So the fix is a DB change and therefore yours to
apply, not mine to improvise.

**Recommended step 5** (not written yet — your call first): add
`violations.notes_are_original_other_description BOOLEAN NOT NULL
DEFAULT false` and have `correct_violation_fields` set it in the one
branch where the fact becomes true — the type moving away from `other`
when the original was `other`. Every surface then reads a plain column,
including the two print paths and any future one, with no grant and no
projection change. One column, one assignment, one new verification.

### Deliberately NOT changed: the tow-records CSV

`exportTowbook` (`app/company_admin/page.tsx:4238`) exports Violation
Type, Location, the vehicle fields and Notes — all correctable. A
corrected row exports its corrected values, which is right, but nothing
in the file says a row was corrected, and a row corrected away from
Other exports the stranded text under a plain `Notes` header.

Appending a `Corrected` column at the end would fix both. I have not
done it: exports are not in the GO, A1 uses this file against a
spreadsheet spec (there is a standing TODO about its date format), and
B78 shows a column insertion here is felt downstream. Say the word and
it is a one-line change, appended last so nothing shifts.

---

## SHIPPED — 2026-12-21, night

**Deploy state: DEPLOYED.** `main` is `d882b98` and Vercel serves it.
Part B and Step 5 went to production together, as one merge.

### Deploy proven behaviourally, not by a string scan

`npx tsx --env-file=.env.local scripts/verify-partb-deploy.ts`

Source gates and a green build say what the repo holds, not what Vercel
serves. Two string scans had already come back empty for reasons that
had nothing to do with the deploy — Dec 20's three passes over `/claim`,
and tonight's twenty passes over `/company_admin`, which 307s to the
login and therefore references no chunks at all. "String not found" meant
nothing both times.

So the proof is behavioural, on the one Part B surface that serves with
no session. The script creates a violation, corrects its reason through a
real company-admin session, puts it in the ticketed state, fetches the
public ticket over HTTPS, and asserts:

| | |
|---|---|
| HTTP 200 | 26,569 bytes |
| 🔴 `Fire Lane · Corrected` present | **the old build cannot produce this for this row** |
| no notes text, no Other label | the motorist page renders no notes field, as designed |
| no actor, no internal reason | neither reaches a page anyone with the link can open |
| 🔴 an UNCORRECTED ticket on the same build has **no** marker | so the marker tracks the correction rather than always printing |

That one string carries step 4b's projection, step 4a's view,
`hasCorrectionsOnTicket()` and the deployed render together. The
negative control is what rules out "the marker always renders" as an
equally good explanation of the pass.

🔴 The script creates a **publicly reachable ticket**. The token expires
in five minutes, cleanup runs in a `finally`, every delete is read back,
and a surviving row is reported as a FAILURE. This is the Dec 20 lesson
written into the probe: two canaries were left in production that day —
one confirmed, with a live token — because `bail()` called
`process.exit()` and skipped cleanup.

### Production read back clean after everything

275 violations (unchanged), 0 `ZZ%` plates, 0 live tokens on probe rows,
0 correction rows, 0 `VIOLATION_CORRECTED` audit rows, 0 rows flagged
stranded.

### Gates at merge

| Gate | Result |
|---|---|
| `uat -- --step B2` | PASS, 35 checks |
| `uat -- --step B3` | PASS, 8 checks |
| `uat -- --step B4` | PASS, 10 checks |
| `uat -- --step B5` | PASS, 17 checks |
| `verify:corrections` | all green, 8 sections |
| `verify:cascadestamp` | green, **enforcing** at baseline 70 |
| `tsc --noEmit` / `build` | exit 0 / compiles |
| conflict-marker sweep | 0 |

B5 ran against the live patched RPC and is the execution proof the SQL
verification said it could not provide.

### 🔴 The cascade re-arm had never shipped

You asked for `verify:cascadestamp` to be re-armed and I reported it
done. The commit (`d5ce012`) was real but it sat on
`observed-time-and-photo-hide` one commit PAST where `main` was
fast-forwarded to, so it never reached `main` or this branch: the gate
has been running at baseline **68 with enforcement opt-in** ever since,
quietly passing. Found tonight by running it before the merge.

Cherry-picked in (`5c237d2`). The live count is **70**, exactly the
re-armed baseline, so it is green and enforcing now — controlled by
dropping the baseline to 69, which fails with the right message, and
restoring.

The lesson is not about this gate. **A commit on a branch is not a
shipped change**, and "I made that edit" is not the same claim as "that
edit is on main". Reporting the first as the second is how a gate stays
unarmed for a day while everyone believes it is watching.
