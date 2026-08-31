# IdentiPet — Implementation Plan

**Project root:** `C:\Users\imelm\Documents\IdentiPet`
**Scope:** Localhost-only pilot MVP for a City Veterinary Office. No deployment, no cloud resources, no real personal data.
**Plan status:** approved chunk breakdown — execution starts at Chunk 0.

---

## 0. Pre-flight findings (Delivery Order step 1)

Inspected before any file was written.

| Check | Result | Impact |
|---|---|---|
| Original working directory | `C:\Users\imelm\.claude` — Claude Code's own config folder | **Conflict.** Scaffolding there would pollute `settings.json`, `skills/`, `plugins/`, `.credentials.json`. Resolved: project relocated to `Documents\IdentiPet`. |
| Existing work at target path | None — folder created empty | No files to preserve. |
| Node.js | v24.11.1 ✅ | Meets Next.js requirements. |
| Git | 2.52.0 ✅ | Repo init OK. |
| pnpm | **Missing** (corepack present) | Fixed in Chunk 0. |
| Supabase CLI | **Missing** | Installed as a dev dependency in Chunk 0 — no global install needed. |
| Docker Desktop | **NOT INSTALLED** | **Hard blocker** for Chunks 2–9 and every DB verification gate. User is installing it. |
| NTAG215 tags | Not available | Physical tag write/read-back is **HARDWARE VERIFICATION PENDING**. Android phone is available, so feature detection, permission prompts and QR fallback are verifiable on-device. |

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

### Phase B — Data layer *(schema, RLS, seeds and DB tests land before any feature UI)*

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
Address/barangay entry, explicit *Use Current Location*, one-shot geolocation with accuracy, draggable manual pin, confirmation step, pilot-boundary validation, consent timestamp, coordinate-change audit.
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

Copied from the brief; each line is checked at Chunk 21–22 and reported in the handoff.

- [ ] 100% of unauthorized actions in the policy test matrix are blocked
- [ ] Valid online scan → initial pet status, p95 < 2 s on the pilot network
- [ ] Cached offline status < 1 s
- [ ] Queued sync p95 < 60 s after stable reconnection
- [ ] Zero duplicate mutations during retry/reconnect tests
- [ ] ≥95% total functional test pass rate
- [ ] 100% pass for auth, NFC resolution, vaccination integrity, exact-location privacy
- [ ] No exact household point in anonymous/public results
- [ ] No plaintext passwords, service keys or secrets in DB tables, logs, browser bundle, repo or screenshots
- [ ] RLS enabled on every exposed table before its UI consumes it
- [ ] No PII of any kind written to an NFC tag
- [ ] At most one active tag per pet, with replacement history preserved
- [ ] Household location stored as `geography(Point,4326)` with a GiST index — no float lat/lng columns
- [ ] Service worker caches neither protected API responses nor map tiles
- [ ] Soft archive and audited correction used throughout — no hard deletion
- [ ] Nothing deployed; no cloud resource created; no real personal data used

---

## 3. Explicitly out of scope

Public lost/found marketplace · pet-owner portal · payments · appointments · chat · AI matching · health sensors · national-system integration · real-time GPS pet tracking · address autocomplete (adapter stubbed, disabled by default) · routing (external directions URL only).

---

## 4. Progress log

| Chunk | Status | Evidence |
|---|---|---|
| Pre-flight | ✅ Done | Findings table in §0. Project relocated out of the Claude config dir. |
| 0 — Environment | 🟡 Partial | pnpm 11.24.0 installed and on PATH (via `npm i -g pnpm`; `corepack enable` needs admin). **Docker Desktop still missing — blocks the rest.** |
| 1 — Repo scaffold | 🟡 Core done | Next.js 16.3.3 / React 19.2.8 / Tailwind 4.3.3 / TypeScript 5.9.3 `strict: true`. `pnpm lint` exit 0, `pnpm typecheck` exit 0, `pnpm build` exit 0, dev server HTTP 200 on `http://localhost:3000`. `.env.example` tracked, `.env*` ignored. 2 commits. **Remaining: Vitest + Testing Library, Playwright, Prettier, PWA manifest + service worker skeleton.** |
| 2 onward | ⛔ Blocked | Requires Docker. |

Note: `typecheck` runs `next typegen && tsc --noEmit` — Next 16 emits `LayoutProps`/`PageProps` into `.next/types`, so bare `tsc` fails on a clean tree.

## 5. Current blocker

**Chunk 0 cannot complete until Docker Desktop is installed and running.** Everything from Chunk 2 onward depends on the local Supabase stack. Chunk 1 (repo scaffold) can proceed in parallel with the Docker install.
