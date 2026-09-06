# IdentiPet — Implementation Plan

**Project root:** `C:\Users\imelm\Documents\IdentiPet`
**Scope:** Localhost-only pilot MVP for a City Veterinary Office. No deployment, no cloud resources, no real personal data.
**Plan status:** approved chunk breakdown — execution starts at Chunk 0.

---

## 0. Pre-flight findings (Delivery Order step 1)

Inspected before any file was written.

| Check                        | Result                                                     | Impact                                                                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original working directory   | `C:\Users\imelm\.claude` — Claude Code's own config folder | **Conflict.** Scaffolding there would pollute `settings.json`, `skills/`, `plugins/`, `.credentials.json`. Resolved: project relocated to `Documents\IdentiPet`.                  |
| Existing work at target path | None — folder created empty                                | No files to preserve.                                                                                                                                                             |
| Node.js                      | v24.11.1 ✅                                                | Meets Next.js requirements.                                                                                                                                                       |
| Git                          | 2.52.0 ✅                                                  | Repo init OK.                                                                                                                                                                     |
| pnpm                         | **Missing** (corepack present)                             | Fixed in Chunk 0.                                                                                                                                                                 |
| Supabase CLI                 | **Missing**                                                | Installed as a dev dependency in Chunk 0 — no global install needed.                                                                                                              |
| Docker Desktop               | **Working** — engine 29.7.2, WSL2                          | Unblocked. `npx supabase start` brings up the local stack; `pnpm check:db` runs the database gates.                                                                               |
| NTAG215 tags                 | Not available                                              | Physical tag write/read-back is **HARDWARE VERIFICATION PENDING**. Android phone is available, so feature detection, permission prompts and QR fallback are verifiable on-device. |

**Non-negotiable rule carried through every chunk:** no service-role key or secret in any `NEXT_PUBLIC_*` variable, client bundle, log, or committed file.

---

## 1. Chunk map

Each chunk has a **Gate** — a machine-checkable condition. Work does not advance past a red gate.

### Phase A — Foundations

#### Chunk 0 — Environment pre-flight

Enable pnpm via corepack; install Docker Desktop (user action) with WSL2 backend; add `supabase` as a dev dependency; `supabase init`; `supabase start`.
**Gate:** `supabase status` reports Postgres, Auth, Storage, Edge Functions and Studio all healthy; local URLs respond.

#### Chunk 1 — Repo scaffold

Next.js (latest stable, App Router), React, TypeScript **strict**, Tailwind, ESLint/Prettier, Vitest + Testing Library, Playwright, `next-pwa`-style installable manifest + service worker skeleton, `.env.example`, `.gitignore`, folder map, `git init` + first commit.
**Gate:** `pnpm lint`, `pnpm typecheck`, `pnpm build` all pass on the empty shell; app serves at `http://localhost:3000`.

### Phase B — Data layer _(schema, RLS, seeds and DB tests land before any feature UI)_

#### Chunk 2 — Migration 1: identity & audit core

`extensions.postgis`, `pgcrypto`; role/status enums; `public.profiles` linked to `auth.users` (**never** a password column); immutable `audit_events`; SQL helper functions (`current_profile()`, `has_role()`, `has_capability()`).
**Gate:** migration applies clean on `supabase db reset`; audit table rejects UPDATE/DELETE.

#### Chunk 3 — Migration 2: owners, pets, reference data

`owners` with `extensions.geography(Point,4326)` + **GiST index** (longitude first, latitude second), accuracy/source/verified/consent columns; `pets` (age **derived**, never stored); `barangays` + pilot boundary; `vaccine_catalog`. UUID PKs, `timestamptz`, `created_at`, `updated_at`, `version`, `archived_at`, actor attribution throughout.
**Gate:** spatial index used by `EXPLAIN` on a bbox query; no float lat/lng columns exist.

#### Chunk 4 — Migration 3: tags, clinical, telemetry, sync

`nfc_tags` (token **hash** only, `replaced_tag_id`, partial unique index enforcing **≤1 active tag per pet**); `vaccination_records`; `scan_events`; `sync_operations` (unique `client_operation_id`); `trusted_devices`.
**Gate:** inserting a second active tag for one pet raises a constraint violation.

#### Chunk 5 — RLS policies

RLS **enabled on every exposed table** before any UI reads it. Explicit capability grants — authorization never depends on hidden UI. Exact household coordinates gated by role and by a valid operational scan for Field Personnel.
**Gate:** every table shows `rowsecurity = true`; no table is reachable anonymously.

#### Chunk 6 — Privileged RPCs & Edge Functions

Server-side only: rate-limited `resolve_tag` (logs known/unknown/inactive/unauthorized), `issue_tag` (server-generated 128-bit token), map GeoJSON bbox/radius query, idempotent `apply_sync_operation` with base-version conflict rejection.
**Gate:** each function callable only by permitted roles; rate limiter trips under burst test.

#### Chunk 7 — Private photo storage

Private bucket, MIME/size validation, generated thumbnails, signed URLs, Storage RLS.
**Gate:** direct unsigned fetch of a photo returns 403.

#### Chunk 8 — Seeds & generated types

Deterministic seed: barangays, vaccine catalog, three role accounts, owners with household points inside the pilot boundary, pets, tags, vaccinations. `supabase gen types typescript` committed.
**Gate:** `supabase db reset` reproduces byte-identical seed state; generated types compile under strict mode.

#### Chunk 9 — DB / RLS policy test matrix ⚑

Direct policy tests per role × per table × per action, plus exact-location privacy and anonymous-access probes.
**Gate:** **100% of unauthorized actions blocked. 0 exact household points in anonymous results.** This gate is absolute — no feature UI begins until it is green.

### Phase C — Auth & shell

#### Chunk 10 — Auth and role-aware navigation

Supabase browser/server clients, login, password reset, session-error handling, route protection middleware, desktop sidebar + mobile bottom nav, and the shared state components: loading, empty, error, permission-denied, offline, success, not-found.
**Gate:** each seeded role lands on its own dashboard; direct URL access to a forbidden route is denied server-side, not just hidden.

#### Chunk 11 — Shared validation & data layer

Zod schemas shared client/server, React Hook Form bindings, TanStack Query setup with cache keys and invalidation rules.
**Gate:** unit tests cover every schema's accept/reject cases.

### Phase D — Core records

#### Chunk 12 — Owners

Search / list / detail / create / edit, associated pets, duplicate warnings, soft archive, audited corrections.
**Gate:** focused Vitest + Playwright suites green; a Field Personnel account cannot edit a verified owner.

#### Chunk 13 — Pets

Search / list / detail / create / edit, photo upload with thumbnail and signed access, distinguishing marks, derived age display.
**Gate:** focused suites green; oversized and wrong-type uploads rejected.

### Phase E — Clinical & identity

#### Chunk 14 — Vaccinations

History, create, correction-with-reason, archive. Field Personnel see status only and cannot change records.
**Gate:** vaccination-integrity tests **100%**; every correction writes an audit row.

#### Chunk 15 — NFC & tag lifecycle ⚑

Payload `identipet:v1:<128-bit-random-opaque-token>`; **no PII on tags, ever**. Issue → write NDEF → scan back to verify → associate → audit. Scan flow with feature detection, user-gesture requirement, unsupported-browser explanation, and QR fallback carrying the same opaque token. Replace / deactivate / history.
**Gate:** automated tests pass for known, unknown, inactive, replaced, malformed, duplicate, offline, denied-permission, unsupported-browser and unauthorized. **Physical NTAG215 write/read-back marked HARDWARE PENDING.**

### Phase F — Spatial

#### Chunk 16 — Household location capture

Address/barangay entry, explicit _Use Current Location_, one-shot geolocation with accuracy, draggable manual pin, confirmation step, pilot-boundary validation, consent timestamp, coordinate-change audit.
**Gate:** out-of-boundary point rejected; every coordinate change produces an audit row.

#### Chunk 17 — Administrator map

MapLibre GL JS via `NEXT_PUBLIC_MAP_STYLE_URL`, bounds/radius-scoped GeoJSON, clustering, filters (barangay, species, registration status, vaccination status, registration date), permission-scoped popups, external Google Maps directions URL, disabled-by-default server-side geocoder adapter.
**Gate:** map never requests owners outside current bounds; **no map tiles cached** by the service worker.

### Phase G — Offline

#### Chunk 18 — Offline storage & caching policy

Dexie stores for drafts, outbox, and a **small** authorized minimal-pet-summary cache. Service worker caches app shell, static assets and reference lists **only** — never protected API responses, never tiles. Online / Offline / Pending / Syncing / Conflict / Failed indicators.
**Gate:** cache audit proves no protected payload and no tile is persisted.

#### Chunk 19 — Sync engine ⚑

Unique `client_operation_id` + base version on every write, idempotent server processing, exponential backoff, **explicit conflict comparison and resolution UI — no silent last-write-wins**, protected-cache purge on logout / device revocation / expiry. First-release offline scope: registration drafts, location capture, scan events, cached minimal status only.
**Gate:** **zero duplicate mutations** across retry/reconnect tests; conflicts surface a resolution UI.

### Phase H — Admin, reporting, verification

#### Chunk 20 — Administration & reporting

User activation and role management, scan-log and audit-log viewers with filters, agreed CSV exports, account and trusted-device screens.
**Gate:** only Administrators reach these routes, enforced server-side.

#### Chunk 21 — Full verification sweep ⚑

`lint`, `typecheck`, unit, DB/RLS, Playwright E2E, accessibility checks, production build. Measure: scan→status p95, cached offline status, queued sync p95.
**Gate:** ≥95% total functional pass rate; **100%** for auth, NFC resolution, vaccination integrity and exact-location privacy.

#### Chunk 22 — Security sweep ⚑

Grep the built bundle, repo, DB application tables and logs for secrets and service keys; confirm no plaintext passwords anywhere.
**Gate:** zero findings.

#### Chunk 23 — Documentation & handoff

Architecture summary, feature list, folder map, PowerShell prerequisite/setup/run/reset/test commands, local URLs, seeded role accounts (no real secrets), NFC physical-test checklist, map checklist, offline checklist, known limitations, unverified hardware items, and a deployment checklist labelled **DO NOT RUN UNTIL APPROVED**. Nothing is deployed.

---

## 2. Acceptance checklist

Copied from the brief. Each line carries what actually establishes it, or why it cannot be
established yet. A tick here means an automated check proves it; it never means "looks right".

**Read this first:** every ✅ below is proven at the APPLICATION layer. The database has never been
executed, so the third and decisive layer is absent for all of them. See HANDOFF.md §10.1.

| Target                                                                       | Status | What establishes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 100% of unauthorized actions blocked in the policy test matrix               | ✅     | **Met.** 49 probes in `supabase/tests/rls-matrix.sql`, executed against a real database via `pnpm check:db`, alongside 35 schema invariants and 47 sync/tags/storage probes. Shown to fail before being trusted. Running it found a real hole — the exact household point was readable by every authenticated account — which is now fixed.                                                                                                                                                                                                                                                                                   |
| Valid online scan → initial pet status, p95 < 2 s                            | 🟡     | Not measured on a representative network, and cannot be here. The software floor IS measured: ~15 ms p95 for the API resolve, so effectively the whole 2 s budget remains for the radio.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Cached offline status < 1 s                                                  | 🟡     | Same. Screens render in 86–102 ms locally; the rest is the device and the cache.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Queued sync p95 < 60 s after stable reconnection                             | ⛔     | Same.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Zero duplicate mutations during retry/reconnect tests                        | ✅     | Ten concurrent replays of one operation produce exactly one record; replay returns the original id. On the device, a retry reuses the same operation id — asserted, and checked by breaking it.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ≥95% total functional test pass rate                                         | ✅     | 495 E2E and 283 unit, all passing, plus 30 mutation guards each shown to fail when the thing it guards is broken.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 100% for auth, NFC resolution, vaccination integrity, exact-location privacy | 🟡     | NFC resolution, vaccination integrity and exact-location privacy: yes, and each guard is mutation-tested. Auth is now real on one side and not the other: the 60 database end-to-end tests sign in as four seeded accounts with real passwords through Supabase, including a created account signing in with the password the screen showed and a password change killing every other session. The 641 fixtures tests still run on a development role cookie, which is what keeps them deterministic — so the coverage figure holds for the real path and the substitute is named rather than counted.                        |
| No exact household point in anonymous or public results                      | ✅     | Asserted against raw HTML, not just the rendered view; API returns 401/403; the CSV writes "restricted". Four separate mutations confirm each gate fails when broken.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| No plaintext passwords, keys or secrets in tables, logs, bundle, repo        | ✅     | The client bundle is scanned on every run; `pnpm check:sql` refuses a password column in any migration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| RLS enabled on every exposed table before its UI consumes it                 | 🟡     | RLS is **enabled and verified** on all 13 tables, forced on the four holding PII, 27 policies executed and probed. The UI now consumes it: with `IDENTIPET_DATA_SOURCE=supabase` the application reads and writes through PostgreSQL and 60 end-to-end tests drive it as four signed-in accounts, which is how several of the recorded defects were found. The original ORDERING was still not honoured — policies came after the screens rather than before — and that trade stays recorded in §6, because the criterion was about sequence and no amount of later verification makes the sequence what it should have been. |
| No PII of any kind written to an NFC tag                                     | ✅     | The payload is an opaque 128-bit token; only a SHA-256 digest is stored, and the plaintext is shown once and never persisted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| At most one active tag per pet, with replacement history kept                | ✅     | Enforced in code and by a partial unique index; replacement links the superseded tag rather than overwriting it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `geography(Point,4326)` with a GiST index, no float lat/lng                  | ✅     | In the schema, and `pnpm check:sql` fails if the column-level revoke protecting it disappears. Unexecuted, like all the SQL.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Service worker caches neither protected responses nor map tiles              | ✅     | Asserted against the real Cache API contents, not against the policy's source. Tiles are excluded by the cross-origin rule.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Soft archive and audited correction throughout, no hard deletion             | 🟡     | True everywhere except photographs. Replacing or removing one deletes the bytes outright, deliberately: keeping a superseded picture of someone's animal is the worse outcome. The audit entry survives.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Nothing deployed, no cloud resource created, no real personal data           | ✅     | No deployment, no cloud resource, no real household. Fixtures are invented people on real Cagayan de Oro streets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

---

## 3. Explicitly out of scope

Public lost/found marketplace · pet-owner portal · payments · appointments · chat · AI matching · health sensors · national-system integration · real-time GPS pet tracking · address autocomplete (adapter stubbed, disabled by default) · routing (external directions URL only).

---

## 4. Progress log

| Chunk                                    | Status                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pre-flight                               | ✅ Done                   | Findings table in §0. Project relocated out of the Claude config dir.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 0 — Environment                          | ✅ Done                   | pnpm 11.24.0 on PATH. Docker Desktop engine 29.7.2 **running** on WSL2. Supabase CLI 2.116.0 via `npx`; the local stack starts and the migrations apply.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 1 — Repo scaffold                        | ✅ Done                   | Next 16.3.3 / React 19.2.8 / Tailwind 4.3.3 / TS 5.9.3 strict. Vitest + Testing Library (4/4 pass), Playwright vs production build (10/10 pass across desktop + Pixel 7), Prettier, installable manifest, security headers. `lint` 0, `typecheck` 0, `build` 0, `format:check` 0. `pnpm verify` runs the whole gate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2-5 - Schema & RLS                       | ✅ Executed and verified  | Six migrations applied against a real PostgreSQL: 13 tables, RLS enabled on every one and forced on the four holding PII, 27 policies, PostGIS 3.3.7, 14 functions at the volatility their comments claim. `pnpm check:db` runs 49 policy probes, 35 schema invariants and 47 sync/tags/storage probes, each shown to fail before being trusted. Running them found a real defect: `revoke select (cols)` is a no-op while the table-level grant stands, so the exact household point was readable by every authenticated account — fixed, and the migration now asserts its own effect. `pnpm check:sql` remains as a structural lint and no longer claims to prove the revoke.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 6-9 - RPCs, storage, seeds, policy tests | ✅ Done                   | Reference-data seeds (vaccine catalog, Cagayan de Oro barangays) written as migrations with parity tests. Private photo storage built and tested against an in-memory adapter, with EXIF stripped before storage so a picture cannot carry the household's coordinates past the exact-location gate. The RPCs and the policy-test matrix now run against a real PostgreSQL: `pnpm check:db` is green at 49/35/47 and `apps/web/e2e-db/clinical-rpcs.db.spec.ts` drives the clinical RPCs through the UI as a signed-in veterinarian.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 10-13 - Shell, owners, pets              | ✅ Done                   | Role-aware shell, dashboard, owners and pets list/detail built and tested against deterministic fixtures. Also exercised against PostgreSQL: `IDENTIPET_DATA_SOURCE=supabase` swaps the repository and `pnpm --filter @identipet/web test:e2e:db` signs in as four real `auth.users` accounts and drives the same screens. `src/lib/data/repository.ts` remains the only file that differs between the two.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 14 - Vaccinations                        | ✅ Done                   | Species-filtered vaccine catalog with a proposed booster date and a free-text escape hatch; the catalog is mirrored in SQL and a parity test fails if the two drift. Create and audited correction. Corrections archive the original with a mandatory reason and write a linked replacement; both stay visible. Future administration dates and boosters-before-doses refused. Responsive: cards below `sm` so the action is reachable on a phone. Also proven against PostgreSQL — `e2e-db/clinical-rpcs.db.spec.ts` records and corrects a dose through the real RPCs as a signed-in veterinarian.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 15 - NFC scan & tag lifecycle            | 🟡 Software done          | Payload parse/format, all six scan outcomes, feature detection, permission handling, manual/QR fallback. Issue / verify / replace / deactivate built: token generated server-side, plaintext shown once, only SHA-256 stored, resolver looks up by digest, one live tag per pet. All six scan outcomes are now REACHABLE — `rate_limited` was modelled in five places and producible by nothing until a per-staff sliding-window limit was added, and a refused scan leaves one audit row per window rather than none or one per request. **Physical NTAG215 remains HARDWARE PENDING.** The software half is proven against PostgreSQL too: `e2e-db/scan.db.spec.ts` resolves seeded and freshly issued tags by digest and separates "issued but not yet verified" from "deactivated" — a distinction the fixtures got wrong.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 16 - Location capture                    | ✅ Done                   | Explicit one-shot geolocation with accuracy, a draggable pin on the map, manual entry, mandatory consent, lon/lat range checks. The pin was the part of this chunk that stayed unbuilt longest, and it is the way an address is actually given here: a barangay and a landmark, not decimal degrees. It is clamped to the pilot envelope, keyboard-operable, writes into the same fields typing does, and the renderer is loaded only when somebody opens the map. A refusal is diagnosed rather than guessed at: the browser reports an insecure origin, a permission blocked in site settings, and a prompt declined once all as the same `PERMISSION_DENIED`, and each has a different remedy — the insecure-origin case is the ordinary one on a phone reaching a dev server over the LAN. Every failure path opens the manual fields it tells the reader to use, instead of naming a button. `locationSource` is decided by whether the numbers were retyped, not by whether the manual panel happens to be open, so opening it to read a satellite fix no longer files that fix as a hand-placed pin in the audit trail; the stored provenance is now shown on the record, where a clerk deciding whether to trust a pin can see it. Coordinates held outside the Owner record, mirroring the column-level revoke. Field Personnel earn access per household for an hour via a valid scan; refusal is indistinguishable from "no location on file". `e2e-db/location-entitlement.db.spec.ts` proves the entitlement against the real policy, including the case the fixtures hid: capturing a location for a household already marked verified. |
| 17 - Admin map                           | ✅ Done                   | Pilot area is **Cagayan de Oro City**; the map centres there and all eighty barangays are seeded, their names checked against the PSA/PSGC register (which found two misspellings). Barangay boundary geometry IS imported now — migration 022, from the NAMRIA/PSA COD-AB dataset — so the map draws real districts under the pins rather than a blank basemap, and "which barangay is under-covered" is answerable. The outlines are simplified (median edge 230 m, longest 7.83 km) and tile the city with no gaps and no overlaps, measured in PostGIS; that makes them fit for drawing and NOT for adjudicating a household, so `is_within_pilot_area()` is still called by nothing and pilot-area validation stays off. The map also opens on one household from a record — "Show on the map" carries the owner id, never coordinates, and re-resolves the point server-side through the entitlement-checked read. MapLibre clustered household map with a bounds-filtered GeoJSON endpoint, barangay/species/status/vaccination filters, summary-only popups carrying no contact details. Two capability gates — map access and exact points — each independently mutation-tested. MapLibre's worker is served by the app itself; Turbopack does not emit it, and the request silently 404s to HTML, leaving a blank map with no error. `e2e-db/map-precision.db.spec.ts` re-checks both capability gates against PostgreSQL, where the coarsening is a column-level revoke rather than a TypeScript branch.                                                                                                                                   |
| 18 - Web offline / service worker        | ✅ Done                   | Deny-first service worker: never caches non-GET, cross-origin (which is how map tiles are excluded), `/api/*`, anything carrying an Authorization header, or — added after the fact — any response that is not the page that was asked for. That last one was a real defect: a followed redirect is an ordinary 200, `Cache.put` accepts it, and `(app)/layout.tsx` redirects to /sign-in whenever a session has lapsed — so the first navigation on a phone left overnight filed the sign-in page's body under `/owners`, replacing the good offline copy. Error pages were cached the same way, so a 404 became a URL's offline answer. Offline fallback page and a connectivity banner. Asserted against the real Cache API contents rather than against the policy's source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 19 - Sync engine                         | ✅ Done                   | Idempotent `POST /api/sync` keyed on `client_operation_id`; replay returns the original record and creates nothing. Mobile outbox persists to AsyncStorage, drains on reconnect / foreground / interval with shared exponential backoff plus per-operation jitter. Acceptance gate proven: 10 concurrent replays → 1 record. Rate-limited per OPERATION rather than per request, since the 50-per-request cap bounded one request and not the rate; refusal is safe for captured data because the outbox treats any non-2xx as transient and drops nothing. The idempotency key, the sync enum and the bulk paths are additionally probed in SQL by `check:db`'s `sync-and-bulk.sql` suite.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 20-23 - Admin, reporting, verification   | ✅ Done                   | Three capability-gated CSV exports with coordinate redaction, an append-only audit trail that redacts sensitive VALUES, staff administration with roles, activation, permission exceptions and expiry, and self-lockout guards. Soft archive and restore for owners and pets. Every security guard here is mutation-tested — four of them were passing vacuously until that sweep ran. Three PostgreSQL specs cover the same ground where it is enforced: `reports-redaction.db.spec.ts`, `audit-trail.db.spec.ts` and `staff-accounts.db.spec.ts`, the last of which creates a real `auth.users` account and signs in with the one-time password the screen displayed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Mobile app (Expo)                        | 🟡 Scan + capture + queue | Expo 57 / RN 0.86 in `apps/mobile`, consuming `@identipet/domain`. Resolves tags against the web server, captures a household AND its animals offline — the animals reference the household's queued operation, since it has no server id until the queue drains — and shows queue state. **NFC needs a custom dev build — Expo Go cannot do it.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Notes carried forward

- `typecheck` runs `next typegen && tsc --noEmit` — Next 16 emits `LayoutProps`/`PageProps` into `.next/types`, so bare `tsc` fails on a clean tree.
- **Vitest cannot test `async` Server Components** (per this version's own docs). Those must be covered by Playwright. This matters from Chunk 10 onward, where most RLS-protected reads live in async Server Components.
- **Service worker deliberately deferred to Chunk 18.** The manifest makes the app installable; a half-built SW risked violating the "never cache protected responses or map tiles" rule before that policy is written.
- **`/api/sync` was rate-unbounded.** Its schema caps a request at fifty operations, which
  bounds one request and not the rate — an authenticated device could post fifty-operation batches
  indefinitely and create records without limit, in a register that soft-archives rather than
  deletes. It now charges the budget per OPERATION rather than per request, so a batch costs what
  it actually costs and an efficient batcher is not penalised. Safe for captured data: the outbox
  treats any non-2xx as transient, backs the whole batch off and drops nothing — checked before
  the limit was added, because a client that treated a refusal as terminal would have turned this
  into field data loss.

- **The schema and the application disagreed and nothing could tell.** `public.sync_entity` said
  `location_capture`; `syncEntitySchema` said `household_location`. Every offline location the
  mobile outbox had queued would have been refused by the enum on the day the database was
  attached. `tests/unit/enum-parity.test.ts` now compares every SQL enum against its TypeScript
  union in both directions, with guarded allowlists for the two legitimate asymmetries.

- **Reserved union members are now annotated as such.** `LocationSource.address_lookup` (geocoding
  needs an external service the brief forbids) and `SyncStatus.processing` (the endpoint applies
  within the request; the value backs a partial index and becomes reachable behind a worker) are
  both unproducible on purpose. That is different from `rate_limited`, which was promised and
  unproducible — a defect. Neither may be deleted to silence a "never assigned" warning: the
  database can return them, and a narrower union turns a legitimate row into a type error.

- **The mutation checker had the defect it exists to find.** A stale `-g` entry selected zero
  tests and the clean exit was read as SURVIVED, and `shell: true` re-split every multi-word grep
  into a `-g` plus a list of file filters — 14 of 15 entries. Verdicts were mostly right by luck.
  The grep is now quoted, the selection is counted with `--list` first, and an empty selection is
  its own failing verdict (VACUOUS). All 23 guards re-run and KILLED against the right selections.

- **A modelled outcome that nothing can produce is not coverage.** `rate_limited` was in the
  `ScanResult` union, the scan contract, the scan panel, the dashboard and the audit log, and no
  code path could reach it. `SlidingWindowRateLimiter` now backs it at 60 requests per minute per
  staff member. Two attempts at its eviction policy were rate-limit BYPASSES and were caught by
  its own tests: evicting by insertion order drops the busiest caller first, and evicting by least
  recently active is worse, because a caller that has spent its budget is blocked and therefore
  stops producing hits. It evicts by spare allowance, so the key at its limit is the last to go.

- **A name check is not a secret check.** The E2E test guarding "no service key in the client
  bundle" searched for variable NAMES on a single route. A service_role JWT carries its claim as
  base64, so the string `service_role` never appears; planting a real one on a `NEXT_PUBLIC_`
  variable shipped it to every browser with all three assertions passing. `pnpm check:bundle` now
  walks every emitted asset, decodes JWT payloads, and matches the VALUES of secret-shaped
  environment variables. Runs at the end of `verify`, after `build`, because it needs build output.

- **`vite-tsconfig-paths` emits a deprecation warning** on every Vitest run (Vite now resolves tsconfig paths natively). Left in place because this Next version's own testing guide still prescribes it. Low-priority cleanup.

## 5. Offline design revision (from this version's docs)

The Next.js version in this repo ships an experimental `useOffline` hook (`next/offline`) plus
`experimental.useOffline` config. It keeps failed navigations, RSC fetches and Server Actions pending
during a network drop and retries them on reconnect, and it detects connectivity more reliably than
`navigator.onLine` — which reports `true` on WiFi with no upstream internet, exactly the pilot-network
failure mode. This should back the Online/Offline indicator in Chunk 18 rather than a hand-rolled listener.

**Two consequences to design around, not ignore:**

1. It only covers soft navigations and Server Actions. A full page reload while offline still fails, so a
   service worker is still required for the app shell. This version's docs point to Serwist (Turbopack
   example available) rather than a hand-written SW.
2. Automatic Server Action retry makes the `client_operation_id` idempotency key **mandatory rather than
   defensive**. Framework-level retry can re-send a mutation with no application code involved, so any
   non-idempotent write becomes a duplicate-mutation bug. This reinforces the Chunk 19 acceptance gate.

## 6. Current blocker

**The database blocker is cleared.** Docker Desktop's engine runs (29.7.2 on WSL2), the local Supabase
stack starts, and every migration applies. The Chunk 9 policy-test gate is met: `pnpm check:db` runs
**49 policy probes, 35 schema invariants and 47 sync/tags/storage probes** — 131 assertions — against a
real PostgreSQL with RLS enforced, and `pnpm --filter @identipet/web test:e2e:db` runs **45 end-to-end tests in 13 files** that drive
the actual UI — and, for the offline outbox, the raw HTTP API — against that database as four real
signed-in accounts.

So the claim this section used to make in the opposite direction no longer holds. The security
properties are no longer only asserted by TypeScript mirroring the SQL; the SQL is executed and its
refusals are observed. What the TypeScript suite still cannot see, and what the database suite
therefore exists to catch, is the class of defect that only appears when a policy, a constraint or a
trigger is actually present — six of which it found and which are fixed:

1. the seed's tag digest hashed the prefixed payload, so no seeded tag resolved;
2. an `issued` but unverified tag reported itself as deactivated;
3. field personnel could never capture a location for a household already marked verified;
4. the mobile session message named the wrong recovery step;
5. permission exceptions had never once written a row against PostgreSQL — `granted_by` is
   not-null and nothing supplied it — and the same path let a caller nominate somebody else as
   the grantor;
6. `created_by` / `updated_by` were populated or empty depending on which door a record came
   through.

**The remaining blocker is hardware, and it is unchanged:** physical NFC needs an Android custom dev
build (Android Studio + `expo run:android`). Expo Go cannot reach NFC hardware, so the tag workflow is
verified in software only and the NTAG215 checklist in HANDOFF.md section 8 has never been performed.
Nothing in this repository may be read as a claim that NFC has been proven on a physical tag.

Two smaller verification gaps sit alongside it, for the same reason — no device: the real
`expo-secure-store` Keychain/Keystore path, and the camera, gallery and location permission prompts as
the operating system actually presents them.
