# Media backup — inventory, and a proposal for company-owned cloud storage

**Dec 23, 2026 · read-only survey, measured 10:30–10:50 AM CST.**

🔴 **ON HOLD (Jose, Dec 23).** No copy was made. **Nothing is to be copied to
Jose's Mac, to YOTUO, or to any other personal drive.** The destination will be
company-owned cloud storage, chosen later. Part D below is the proposal for that
choice; it is a proposal, not a build.

**Nothing in Supabase Storage was changed, moved or deleted.** Every figure here
comes from `listBuckets()` and recursive `list()` calls plus `SELECT`s against
the referencing tables.

---

## Part A — what is actually stored

### Buckets

| Bucket | Files | Size | Public? | Created | Size limit / MIME |
|---|---|---|---|---|---|
| `violation-photos` | 1,971 | 5,041.2 MB | 🔴 **yes** | 2026-04-27 | none / any |
| `violation-videos` | 25 | 194.3 MB | 🔴 **yes** | 2026-05-04 | none / any |
| `logos` | 23 | 4.7 MB | yes | 2026-05-06 | none / any |
| `property-authorizations` | 1 | 1.8 MB | no | 2026-05-13 | 10 MB / PDF |
| `vehicle-removal-photos` | 2 | 0.4 MB | no | 2026-09-07 | 15 MB / JPEG,PNG,WebP,PDF |
| `bulk-onboarding` | 45 | 0.8 MB | no | 2026-10-14 | 2 MB / CSV |
| **Total** | **2,067** | **5,243.3 MB (5.12 GiB)** | | | |

No zero-byte objects in any bucket.

🔴 **`violation-photos` and `violation-videos` are PUBLIC buckets.** Anything in
them is readable by URL with no authentication — that is 5,235 MB of the 5,243
MB total, and it is the tow evidence and the plates. Object paths are
`<ms-timestamp>-<original filename>`, so they are not enumerable through the
bucket, but they are not access-controlled either: a URL that leaks, is
forwarded, or appears in a browser history is a permanent open door to that file.
This is a finding, not an action item in this plan, and it is independent of
where backups go.

### Growth per month (Houston)

| Month | violation-photos | violation-videos | other | Month total | Cumulative |
|---|---|---|---|---|---|
| 2026-05 | 76 / 108.7 MB | 16 / 154.0 MB | 9 / 5.3 MB | 101 / 268.0 MB | 268 MB |
| 2026-06 | 61 / 94.8 MB | 7 / 34.7 MB | — | 68 / 129.5 MB | 398 MB |
| 2026-07 | 52 / 110.8 MB | 2 / 5.6 MB | 14 / 1.2 MB | 68 / 117.7 MB | 515 MB |
| 2026-08 | 202 / 661.5 MB | — | — | 202 / 661.5 MB | 1,177 MB |
| 2026-09 | 274 / 769.3 MB | — | 2 / 0.4 MB | 276 / 769.7 MB | 1,946 MB |
| 2026-10 | 332 / 896.4 MB | — | 12 / 0.1 MB | 344 / 896.6 MB | 2,843 MB |
| 2026-11 | 410 / 975.5 MB | — | — | 410 / 975.5 MB | 3,818 MB |
| 2026-12 (1–23) | 564 / 1,424.2 MB | — | 34 / 0.7 MB | 598 / 1,424.9 MB | **5,243 MB** |

Two things the table says plainly. **Growth is accelerating and it is entirely
violation photos** — 661 → 769 → 896 → 975 MB, and December is already 1,424 MB
in 23 days, tracking the four properties onboarded in November. **Video stopped
in July**; the 25 files are all from May–July and the table behind them is empty.
A backup sized on today's 5.2 GB should assume **~1.5 GB/month and rising**.

### Records whose file is missing: effectively zero

1,830 database references were resolved against the object listing. **One did not
match**, and it is a classification artifact rather than a broken record:

- `platform_settings#1.default_logo_url` = `https://shieldmylot.com/brand/shieldmylot-shield.png`

That is a repo asset served by the site, not a Storage object, so the record is
correct and the matcher simply had nowhere to look it up.

🔴 **No violation photo, violation video, removal photo or import file is missing
its bytes.** Every row that points into a bucket resolves to a real object.

### Files with no database record: 238 files, 464.7 MB

| Bucket | Orphans | Size | What they are |
|---|---|---|---|
| `violation-photos` | 157 of 1,971 | 263.4 MB | May test uploads (`test.jpg`, `A1LOGO.jpg`, a stock arrows PNG) plus photos whose violation row was deleted |
| `violation-videos` | **25 of 25** | 194.3 MB | `violation_videos` is an **empty table** — every video is unreferenced (`Video Sheep.mp4`, `Welcome 3.MOV`, `IMG_9095.mov` twice) |
| `logos` | 21 of 23 | 4.6 MB | superseded versions; one company re-uploaded four times in four minutes |
| `bulk-onboarding` | 34 of 45 | 0.6 MB | CSVs from rejected or superseded import batches |
| `property-authorizations` | 1 of 1 | 1.8 MB | the only file in the bucket is unreferenced |
| `vehicle-removal-photos` | 0 of 2 | — | clean |

So the **live, referenced set is 1,829 files / ~4.78 GB**, and **9% of the stored
bytes are debris**. This is the first real measurement of what B26 (storage
cleanup cron for orphaned violation media) was filed to remove.

🔴 **The orphans are a backup question before they are a cleanup question.**
Backing up 464.7 MB of test uploads is harmless at this price. **Deleting them is
not reversible once the backup is additive-only and lock-protected** — a lock
retains what was uploaded, it does not resurrect what was never uploaded. So:
take the first full copy *including* the orphans, then let B26 clean production.
That ordering costs about 50 cents a year and makes the cleanup safe.

---

## Part D — automatic daily copy to company-owned cloud storage

Proposal only. Nothing built, no account opened, no credentials requested.

### Sizing

5.24 GB today, ~1.5 GB/month and rising. Roughly **20–25 GB by end of 2027**,
**40–50 GB by end of 2028** if property count keeps growing at this rate.

### Two options

| | **Option 1 — Backblaze B2** (recommended) | **Option 2 — Cloudflare R2** |
|---|---|---|
| Storage rate | $6.95 / TB / month = **$0.00695 / GB** | **$0.015 / GB / month**, rising to **$0.0185 from 2027** |
| Free tier | first 10 GB | first 10 GB |
| **Cost today (5.24 GB)** | **$0.00** | **$0.00** |
| At 20 GB | ~$0.07 / month | ~$0.19 / month |
| At 50 GB | ~$0.28 / month | ~$0.60 / month |
| Egress | free up to 3× stored per month, then $0.01/GB | free, unmetered |
| Immutability | **Object Lock, no extra charge, no extra API fees** | Object Lock + bucket versioning |
| API | S3-compatible | S3-compatible |

🔴 **Cost is not the deciding factor and should not be treated as one.** Both are
free at today's volume and cost less than a dollar a month for years. Choose on
immutability and restore ergonomics.

**Recommendation: Backblaze B2.** Cheaper at every tier, Object Lock is free and
long-established, and free egress at 3× stored is far more than any restore test
needs. R2's advantage is unmetered egress, which matters for *serving* files, not
for backing them up — and its rate rises 23% in 2027.

Both are S3-compatible, so the sync script is the same either way and the choice
is reversible. Sources checked Dec 23, 2026:
[Backblaze B2 pricing](https://www.backblaze.com/cloud-storage/pricing) ·
[Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)

### Requirement 1 — a delete in ShieldMyLot must not delete its backup

Two layers, because either alone fails:

1. **The sync is additive-only.** Never `--delete`, never mirror mode. It
   uploads objects the destination does not have and touches nothing else.
2. 🔴 **Object Lock with a retention period, which is the layer that actually
   holds.** Layer 1 is a flag a future script, a tired operator or a bad merge
   can flip; a leaked key can flip it deliberately. Compliance-mode retention
   means neither the sync nor a stolen credential can remove an object before its
   term expires. **Design it so that the credential the daily job uses cannot
   delete at all** — write-and-list only, with deletes requiring a separate
   administrative key nobody automates.

Suggested retention: **7 years**, to match how long tow evidence may be asked
about. Cheap to keep and it is the whole reason the copy exists.

### Requirement 2 — a restore test, or it is not a backup

Quarterly, and it has to prove the specific thing the design claims:

1. Pick ~20 objects at random from the manifest, spanning every bucket and at
   least three different months.
2. Restore to a scratch location, compare **SHA-256** against the manifest.
3. Open three by hand — a photo, a PDF, and the largest video — and confirm they
   render, not merely that bytes arrived.
4. 🔴 **Include at least one object that has since been DELETED from Supabase.**
   This is the test that matters: it is the only one that fails if someone turned
   the sync into a mirror, and it is the entire point of requirement 1. A restore
   test made only of files still present in production proves nothing about
   immutability.
5. Record the run — date, objects checked, checksum results — so a missed quarter
   is visible as an absence rather than inferred.

### Supporting pieces

- **A daily manifest** written beside the data: path, bucket, size, SHA-256,
  Storage `created_at`, and the run timestamp. Drift becomes detectable without
  re-downloading 5 GB, and the restore test has something to check against.
- **The job must report both outcomes.** A silent success and a silent failure
  look identical; the daily run should write its result where a missing run is
  noticeable — the same reasoning as the Vercel cron failure email (B138).
- 🔴 **Count reconciliation each run**, not just "upload finished": objects in
  Supabase vs objects in the backup vs rows in the manifest. Three numbers that
  must agree, which is what catches a partially-uploaded day.

### What this plan does NOT cover

- Making the two public buckets private. Separate decision, flagged above.
- Removing the 238 orphans. That is B26, and per the ordering note it should
  happen *after* the first full copy exists.
- Restoring *into* Supabase. This design protects the bytes; putting them back in
  place and re-pointing the database rows is a different exercise and should get
  its own plan before it is ever needed in anger.
