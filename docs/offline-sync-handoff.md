# Offline records, scan logs and sync timing — handoff

Baseline `6876e6c` on `master`. All changes are uncommitted working-tree changes. Nothing was deployed, no cloud or production system was touched, and only synthetic data was used.

## What changed

| Area                    | Result                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline browsing        | Allowlisted, encrypted read copies per staff account and deployment. Owners and Pets search saved copies offline, label each with its refresh time, say when only part of the register is on the phone, and tell "no match" apart from "nothing saved". Relationships work both ways offline.                                                                        |
| Field-visit preparation | "Prepare for a field visit" on Owners saves one barangay (up to 300 households, 600 animals) through the existing list APIs with the new `barangay` filter. It refuses if the server ignores the filter.                                                                                                                                                             |
| Offline capture         | A household or animal and its pending operation are one stored item in one write. "Saved on this phone" appears only after that write. A failed save keeps the form and shows the error. Drafts appear at once in Owners and Pets, and a pending household can be chosen for a new animal.                                                                           |
| Scan logs               | An NFC tap with no answer from the server is saved as a `scan_event` with no tag identifier, pet or token. The screen says **Identification unavailable offline** and **Scan saved locally**, then shows the log's sync state. Typed lookups are not logged. The event id is minted before the online lookup, so a timed-out lookup and its later log are one event. |
| Sync                    | Pending / Syncing / Synced / Failed with reason codes, attempts per item, one drain per account and deployment, children held behind an unsettled household, bad items isolated, receipts with server id and original persistence time, receipt lookup for duplicates without a time.                                                                                |
| Timing                  | Reconnect runs snapshot the unsynced owner, pet and scan operations at a confirmed restoration and measure `reconnect_sync_delay_ms` to the last receipt.                                                                                                                                                                                                            |
| Server and database     | Per-item validation, receipts with `persistedAt` and `profileId`, `POST /api/sync/receipts`, offline scan ingest, online-only location entitlement, atomic first-photo link, browser refusal of inactive staff, public-only service-worker cache.                                                                                                                    |

## Files changed

**Field app (`apps/mobile`)**

- New: `src/scope.ts`, `src/vault.ts`, `src/vault-keystore.ts`, `src/text-bytes.ts`, `src/clock.ts`, `src/network-observation.ts`, `src/sync-runs.ts`, `src/local-records.ts`, `src/field-pack.ts`, `src/components/field-pack-card.tsx`, `src/components/sync-badge.tsx`
- Rewritten: `src/outbox.ts`, `src/record-cache.ts`, `src/useOutbox.ts`, `src/use-session.tsx`, `src/use-saved-records.ts`, `src/connectivity.ts`
- Edited: `App.tsx`, `src/api.ts`, `src/auth.ts`, `src/unsent.ts`, `src/use-register.ts`, `src/components/sign-in.tsx`, and the Owners, Pets, Capture, PetCapture, LocationCapture, PetForHousehold, Scan, Queue, Record and SignIn screens
- Tests: new `tests/sync-runs.test.ts`, `tests/field-pack.test.ts`, `tests/scope.test.ts`, `tests/helpers/offline.ts`; rewritten `tests/outbox.test.ts`, `tests/record-cache.test.ts`, `tests/queue-owner.test.ts`; added cases in `tests/auth.test.ts`; `tests/saved-records.test.ts` folded into `tests/record-cache.test.ts`

**Domain, web and database** — the full list of 45 files is in the Track A checkpoint. Key files: `packages/domain/src/sync-contract.ts`, `device-contract.ts`; `apps/web/src/app/api/sync/route.ts`, `sync/receipts/route.ts`, `scan/resolve/route.ts`, `pets/[id]/photo/route.ts`, `owners/search/route.ts`, `pets/list/route.ts`; `apps/web/src/lib/sync/*`; `apps/web/public/sw.js`; `supabase/migrations/20261123000052_scan_result_unresolved.sql`, `20261123000053_offline_sync_receipts.sql`, `20261123000054_atomic_pet_photo_link.sql`; `supabase/tests/offline-sync-receipts.sql`. `apps/web/scripts/mutations.json`: six mobile entries repointed at the new code.

## Migration and compatibility rules

- **Read cache.** The version 1 cache (`identipet.records.v1`, whole records including phone numbers, one device-wide key) is deleted together with its key before the new cache is first read. It is not migrated: it cannot be tied to an account or deployment, and the next authorized read refills it.
- **Outbox.** The version 1 queue (`identipet.outbox.v1`, plain storage) moves into each owner's sealed version 2 queue on first start. Items without an owner go to the first account that loads, which is who sent them before. Operation ids, payloads, owner–pet references, attempt counts and backoff are kept. `done` with a server id becomes Synced with `evidence: "legacy"`. `done` without an id is resent under the same id. `rejected` becomes Failed / needs attention (`legacy_rejected`). Timestamps never recorded are marked unknown, never invented. The old key is removed only after every target is written; a crash re-runs the move and the ids prevent duplicates.
- **Server.** Outcome fields are additive, and the phone reads older replies: an `applied` without `persistedAt` is Synced with the time unknown, and a `duplicate` without one is reconciled through the receipt lookup before it counts. The 1–50 batch size and the rate limiter are unchanged. Existing payloads and RPCs remain valid.
- **Photo, tag-link and offline-tag queues.** These hold several accounts' unsent work at once, so they are sealed under a device key rather than an account key (`src/sealed-list.ts`, vault names `photoqueue.v2`, `taglinks.v2`, `offlinetags.v2`). The old plain lists (`identipet.photoqueue.v1`, `identipet.taglinks.v1`, `identipet.offlinetags.v1`) move in on first read, without duplicating an item if the move re-runs. Sign-out wipes never touch them. The Queue screen shows only the signed-in account's items.
- **Legacy `apply_sync_operation` RPC.** It still raises `42501` for an inactive account, as before. Only the new `apply_sync_operation_with_receipt` answers with a structured `forbidden`.

## Definitions

**Item states.** Pending: durable on the phone and waiting, with `reason` saying for what (`waiting_credentials`, `waiting_parent`, `backoff`, `batch_refused`, …). Syncing: dispatched, or `awaiting_receipt`. Synced: a matching receipt is stored on the phone. Failed: the last attempt failed. `needsAttention` separates items that retry by themselves (`uncertain`, `rate_limited`, `server_error`) from items a person must act on (`invalid_payload`, `invalid_reference`, `forbidden`, `conflict`, `parent_rejected`, `receipt_scope_mismatch`, `legacy_rejected`).

**Attempts.** `attempts` goes up once per dispatch and is written before the request leaves. Waiting for signal, a credential or a parent does not count. A dispatch cut off by a restart is recorded as `interrupted`, and the item is retried under the same id.

| Field                                      | Clock                   | Meaning                                                                                                                                        |
| ------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `capturedAt`                               | device, ms              | When the person captured it (kept on the operation).                                                                                           |
| `localSavedAt` / `queuedAt`                | device, UTC             | Observed completion of the single write holding the record and its operation. Null with `localSavedAtUnknown` if a crash hid it.               |
| `cachedAt`                                 | device, ms              | When a server copy was saved for browsing. Never creates sync work.                                                                            |
| `networkRestoredAt`                        | device, UTC + monotonic | A confirmed offline → internet-reachable transition. Candidate connections and captive portals do not count.                                   |
| `backendReadyAt`                           | device, UTC             | First HTTP answer from the server after restoration, kept apart so outages and credential waits stay visible inside the delay.                 |
| `syncStartedAt`                            | device, UTC             | First non-empty dispatch for a run member after restoration.                                                                                   |
| `cloudPersistedAt` (`receipt.persistedAt`) | database                | PostgreSQL `now()` (transaction start, UTC) in the transaction that wrote the data and its ledger row. A duplicate returns the original value. |
| `cloudAckReceivedAt`                       | device, UTC + monotonic | The phone received and validated the matching receipt.                                                                                         |
| `syncFinishedAt`                           | device, UTC             | The last required receipt and its local reconciliation are stored (`reconciledAt` of the last member).                                         |

**Delay.** `reconnect_sync_delay_ms = last required cloudAckReceivedAt − networkRestoredAt`. Both ends are device time, and database time is never subtracted from device time. The delay is monotonic within one app process (quality `measured`). It is `estimated` after a restart (UTC difference, `app_restarted`), after a clock change (monotonic used, `clock_changed`), or when the restoration happened while the app was closed (`restored_while_not_observed`). It is `unavailable` for a cold start already online (`restoration_not_observed`) or clocks that disagree (`clock_inconsistent`). It is never clamped to zero. A connection lost mid-run is recorded as an interruption, and the original restoration stays the start. Work created later is counted as `lateAdded` and cannot move the finish. A run whose remaining members all need attention or were discarded closes as `incomplete`. An empty backlog is **Nothing to sync**.

**Offline access.** Read copies expire seven days after they were saved, as before. Nothing is shown more than seven days after the last online authorization check (sign-in, token refresh, or an authorized read). Inside that window, saved copies stay readable after the access token expires, and uploads wait for a valid credential without spending attempts. Signing out wipes the account's read copies. Signing in as another account or against another server wipes every other scope's read copies. Unsent work is never wiped; it stays sealed for its account. List polling: every 30 s while Owners or Pets is open, backing off to 5 min while reads fail, plus a refresh on reconnect, foreground and after a sync that lands records.

## Sample reconnect summary (example data, not a measurement)

Shown on the Queue screen. Run ids and counts only: no operation ids, names, payloads or locations.

```json
{
  "runId": "00000000-0000-4000-8000-000000000101",
  "status": "complete",
  "backlog": 3,
  "confirmed": 3,
  "unresolved": 0,
  "attempts": 4,
  "lateAdded": 1,
  "interruptions": 0,
  "networkRestoredAt": "2026-11-23T12:00:00.000Z",
  "backendReadyAt": "2026-11-23T12:00:01.000Z",
  "syncStartedAt": "2026-11-23T12:00:01.200Z",
  "lastAckAt": "2026-11-23T12:00:18.000Z",
  "syncFinishedAt": "2026-11-23T12:00:18.050Z",
  "delaySeconds": 18,
  "quality": "measured",
  "qualityReason": null,
  "reasons": []
}
```

## Commands and results (2026-11-23, this PC)

| Command                                                                                                                                                                                                                                                                 | Result                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm -r typecheck`                                                                                                                                                                                                                                                     | passed (domain, web, mobile)                                                                                                                                                                                                               |
| `pnpm lint`                                                                                                                                                                                                                                                             | passed (web: 0 errors, 2 existing warnings in `check-deployment.mjs`)                                                                                                                                                                      |
| `pnpm --filter @identipet/mobile test`                                                                                                                                                                                                                                  | 416 passed, 1 skipped (the live test below, skipped without a server)                                                                                                                                                                      |
| `pnpm --filter @identipet/web test`                                                                                                                                                                                                                                     | 70 files, 1,501 tests passed                                                                                                                                                                                                               |
| `prettier --check .`                                                                                                                                                                                                                                                    | passed                                                                                                                                                                                                                                     |
| `check:sql`, `check:columns`, `check:rpcs`, `check:root-credential`, `check:field-lengths`, `check:sync-payload`, `check:assertions`, `check:contrast`, `check:mutations`, `check:boundaries`, `check:rate-limit-parity`, `check:capability-parity`, `check:deploy-env` | all passed                                                                                                                                                                                                                                 |
| `node apps/web/scripts/mutation-check.mjs <id>` for the six repointed mobile entries                                                                                                                                                                                    | all six KILLED                                                                                                                                                                                                                             |
| `pnpm build` (fixtures, local font CSS) and Chromium Playwright: api-sync, api-scan, offline, offline-journey, photos (run during Track A)                                                                                                                              | build passed; 76/76 passed                                                                                                                                                                                                                 |
| `npx supabase db reset --local`, then `pnpm check:db`                                                                                                                                                                                                                   | all 10 SQL suites passed against PostgreSQL (incl. `offline-sync-receipts.sql`), plus capability, trigram, scan, duplicate and rate-limit parity and `check:grants`                                                                        |
| `test:e2e:db` focused on sync, scan, photos, location-entitlement, staff-accounts, api-device                                                                                                                                                                           | 38 passed, 10 failed; the one this work affected now passes; the other 9 assert behavior that had already changed by baseline `6876e6c` (checked against the baseline code, not re-run there; see below)                                   |
| `IDENTIPET_LIVE_URL=http://localhost:3300 vitest run tests/live-sync.test.ts`                                                                                                                                                                                           | passed: the phone's own outbox synced a household, its animal and an offline scan to PostgreSQL with receipts; a full replay returned `duplicate` with the original ids and `persistedAt`; the reconnect run closed `complete`, `measured` |

Fixture receipts are simulated (`simulated: true` in the response). They show the contract, not PostgreSQL behavior.

## Independent review

An independent read-only review (by an agent that wrote neither track) passed the database receipts, scan-log entitlement, encryption at rest and timing math. It raised two blockers and three should-fix items, all on the phone and all fixed:

- **Another account's items in the Queue.** Renumbered tags and the photo, tag-link and offline-tag counts were not filtered by account. The Queue screen and status line now show only the signed-in account's items and never another officer's name.
- **Account-switch races.** Photos, tags, Tag storage and timings are no longer sent or fetched once the session generation has moved on. Sign-in wipes other accounts' copies before publishing the new session. Sign-out stops clearing as soon as someone else signs in.
- **Saved-copy records offered online-only actions.** Editing, photographs, tag links, vaccinations, archiving and location capture are hidden on a saved copy. Adding an animal stays available, because it queues.
- **Outbox edge cases.** `save()` returns a null save time when the timestamp write fails. A failed legacy migration retries on the next read. An unreadable legacy queue is preserved sealed, not in the clear.
- **Scan lookup 5xx.** A 5xx from `/api/scan/resolve` now also saves the scan log under the same event id, so the server reconciles it with any row it did record.

Left as noted: fixture `applyBatch` returns per-item `forbidden` for an inactive viewer, while the route refuses with HTTP 401 before it is called. No React renderer is set up, so the screen and hook behaviour above is covered by typecheck and inspection, not component tests.

## Second review (after commit 6e53b1b)

A second review (Codex, Gemini-Hydrogen) confirmed the first review's fixes and found one high and three smaller issues. All are fixed; not yet committed.

- **High — photos could skip metadata removal.** Active staff could put an image straight into the `pet-photos` bucket and have it linked and served without the server's EXIF/GPS stripping. Migration `20261123000055_require_sanitized_pet_photos.sql`: staff can no longer write to the bucket; only the server publishes, after sanitising, using the service-role client for that one upload (`src/lib/photos/store.supabase.ts`; `check-root-credential` allows exactly that call and flags any other). Reading or linking a photo requires proof it came through that path, including via the older photo-path function and direct pet writes. First-photo access for field personnel, the replace permission and cleanup are unchanged. SQL and e2e-db regressions cover direct uploads and untrusted objects.
  - **Rollout impact:** photographs uploaded before this migration carry no proof of sanitising. They stay in storage but are not shown until an authorised editor re-uploads them through the app.
- **Offline tag numbering froze on a save failure** (`tag-assign.tsx`): it now resets and says nothing was written to the tag.
- **A sealed shared queue that could not be read or preserved could be overwritten** (`sealed-list.ts`): writes are now refused, as in the outbox. Test added.
- **Every photo failure said "loads when there is a signal"** (`pet-photo.tsx`): now offline, sign in again, not available to this account, or could not be shown.

Checks after these fixes: `prettier --check .`, `pnpm -r typecheck`, `pnpm lint` pass; mobile 419 passed + 1 skipped; web 1,501 passed; `check:sql` (55 migrations), `check:root-credential`, `check:rpcs`, `check:columns`, `check:mutations`, `check:bundle` pass; after `supabase db reset --local`, `pnpm check:db` passes all 10 suites, and `test:e2e:db` is 96 passed, 1 failed (the known revoked-device message gap).

## Database results

The local database was at migration 47 with migration 48 half-applied, so it was backed up with `pg_dumpall` and reset (`supabase db reset --local`; nothing remote was touched). All 54 migrations applied from scratch. The first `check:db` run found one regression: migration 53 had changed the legacy `apply_sync_operation` to return `rejected` for a deactivated account instead of raising, which `sync-and-bulk.sql` pins. The wrapper raises again; `check:db` then passed in full.

**Browser tests against PostgreSQL.** On a clean server, 9 failures remained in the focused run. None comes from this work: each test asserts something already changed before baseline `6876e6c`. They expect the button text "Create pet" (it is "Register pet"), a "tag code" field on the scan page (replaced earlier by the tag ID combo box), records saved as `draft` (migration 44 verifies every record on save), and exact device field lists without `recentScans`, `registrations`, `missing` and the record-edit fields. The one assertion this work did change, the owner list's field set now including `barangayId` and `barangayName`, was updated and passes. The first full `test:e2e:db` run lost its web server partway through (connection refused from test 40 on); the focused rerun on a fresh server did not reproduce it.

## Android results (Samsung Galaxy A53, 2026-11-23)

A debug build of this code ran on the phone as a separate app (`ph.gov.city.identipet.field.verify`), beside the installed field app, which was not touched. Its JavaScript came from Metro over USB, and it talked to the local web server on PostgreSQL over USB (`adb reverse`). Network loss was real: airplane mode on, and the server forward removed.

| Check                            | Result                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Offline NFC scan log             | An NFC read with no signal was saved on the phone, survived about two hours and several app restarts, and synced automatically when the server was reachable again: `offline_queued`, `unresolved`, no tag or pet, original capture time kept separate from server time. A blank tag reads as blank (offered for assignment), not as a scan log, by design. |
| Restart offline, still signed in | yes                                                                                                                                                                                                                                                                                                                                                         |
| Offline Owners list and search   | 12 saved copies, "only part of the register", refresh time shown; search found a saved household                                                                                                                                                                                                                                                            |
| Saved record offline             | opened, with contact number and email blank (not stored), barangay kept, saved-copy notice shown                                                                                                                                                                                                                                                            |
| Offline capture                  | household, then a pet linked to it while the household was still pending; Queue showed Pending 2, 0 attempts; both survived an offline restart                                                                                                                                                                                                              |
| Reconnect                        | airplane mode off, server forward restored: "2 of 2 confirmed · 2 attempt(s) · Reconnect delay: 1.1 seconds" (measured, not estimated); database holds one household and its one pet, no retries                                                                                                                                                            |
| Second account                   | signed out, signed in as the seeded vet: Queue Synced 0 (none of the first officer's items); offline, Owners says "Nothing saved on this phone"                                                                                                                                                                                                             |

**Bug found on the device and fixed.** The network hook's first reading is a placeholder (`unknown`), and the run logic counted it as the previous reading, so a cold start that came up online opened no run and the Queue showed no reconnect summary. A `candidate` reading did the same. Both are now ignored as "previous reading" (`src/sync-runs.ts`), with regression tests. Mobile tests: 418 passed, 1 skipped.

Second device pass, same day:

| Check                               | Result                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Field-visit preparation             | "Barangay Nazareth": "5 households and 5 animals saved"; offline, Pets listed all 5 with their owners, a pet opened and linked to its household, and the household listed its animal; the household's phone number (on the server) was not on the phone                                             |
| First photograph by field personnel | camera opened from a pet record, picture taken, uploaded to the private bucket and linked to the pet                                                                                                                                                                                                |
| NFC online scan                     | the tag read as "Tag not recognised" (it carries a well-formed IdentiPet code this local database does not know; it was not overwritten); logged `online`, `unknown`, with the phone's event id                                                                                                     |
| NFC offline scan                    | airplane mode: "Identification unavailable offline", "Scan saved locally", "Saved on this phone · Pending"; survived an offline restart; on reconnect: `offline_queued`, `unresolved`, no tag or pet, captured 10:19:53, recorded 10:20:52; Queue "1 of 1 confirmed · Reconnect delay: 1.1 seconds" |

Two more fixes from this pass:

- **Saved copies said "none" for what they do not store.** A saved pet said "No photograph on file", "No vaccinations recorded" and "No collar tag has been issued", which the real record may contradict. They now say these are not kept in the saved copy.
- **Photographs never displayed on Android** (existing component, not from this work). `<Image>` with an `Authorization` header sent the request without the header and got 401; `fetch` with the same header got 200. `src/components/pet-photo.tsx` now fetches the bytes with the app's credential and shows them from memory as a data URI, writing nothing to disk. Confirmed on the phone.

Not exercised on the device: resolving a tag registered in this database to its animal (it would mean overwriting the tag's existing code), and writing or locking a tag.

## Still to verify

**Browser tests against PostgreSQL, updated.** The e2e-db expectations that had drifted before baseline were brought up to the current app: "Tag ID" field and "Look up" (scan), "Register pet" / "Register owner" buttons, "Confirm tag", records verified on save (migration 044, an office decision; the status is still written by the database, never by the client), current device contract shapes, "No tag has this ID" for a typed unknown code, and the owner form's confirm-before-save step for possible duplicates. Full run from a fresh local reset: **96 passed, 1 failed**.

The one failure is a product gap, not drift, and predates this work: since migration 051 revoking a device ends its sign-in session, so the sign-in page can no longer ask the database whether the device was revoked (`device_state` needs a signed-in caller) and shows no "an administrator revoked it" explanation. People are still signed out correctly. Left for a team decision, since the fix touches sign-in security.

**Not built:** editing or archiving existing records offline (out of scope per the brief), and deferred identification of offline scans (needs its own access review). Correcting a needs-attention capture has an API (`resubmitCorrected`) that keeps the failed original linked, but no form yet; the Queue screen offers Discard.
