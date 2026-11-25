# IdentiPet — Handoff

**Status: localhost pilot build. Nothing is deployed. Nothing may be deployed without approval.**

Read [§10 Known limitations](#10-known-limitations) before anything else. One item there
determines how much of this document you can trust.

---

## 1. Architecture summary

A pnpm workspace with three packages:

| Package           | What it is                                                                    |
| ----------------- | ----------------------------------------------------------------------------- |
| `apps/web`        | Next.js 16 (App Router, React 19, TypeScript strict, Tailwind 4). The system. |
| `apps/mobile`     | Expo 57 / React Native 0.86. Field scanning and offline capture.              |
| `packages/domain` | Shared types, Zod schemas, permission matrix, tag format, wire contracts.     |

`packages/domain` is the reason the two apps cannot drift. The permission matrix, the tag payload
format, the scan response shape and the sync contract are defined once and compiled by both. It ships
as TypeScript source; both bundlers transpile it, so there is no build step to forget.

**Privileged work happens on the server.** Tag resolution, sync application, map bounds queries and
CSV export are Route Handlers or Server Actions. The browser never holds a service key and never
decides an entitlement. Authorization is re-checked inside every Server Action, not merely on the page
that renders the form — a Server Action is a callable endpoint.

**The intended three-layer authorization model:**

1. Navigation omits links the viewer cannot use — a courtesy.
2. The route and the action refuse the request — so a direct URL gets a clear refusal.
3. Row Level Security refuses the _data_, regardless of how it was asked for.

Layer 3 is the one that actually protects anything. **Layer 3 executes and is verified — 49 policy
probes, 35 schema invariants and 47 sync/tags/storage probes against a real database — and the
application now reads and writes through it.** The two have since met: a Next.js server runs with
`IDENTIPET_DATA_SOURCE=supabase` set and 60 end-to-end tests drive it as four real signed-in
accounts, which is how six of the defects recorded below were found. See §12.0 for exactly what stands in for that and what each
substitute does not prove.
See §10.

---

## 2. Implemented features

| Area                   | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Role-aware shell       | ✅ Desktop sidebar, mobile bottom bar, overflow menu, all empty/error/permission-denied states, a back-to-top control on long pages, and a footer naming the office and the pilot. Every page that is not a destination in the navigation carries a link UP to its parent — a parent link rather than history back, because a submitted form leaves a stale page one step behind                                                                                                                                                                            |
| Owners                 | ✅ Search, list, detail, create, edit, duplicate warning, optimistic concurrency                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Pets                   | ✅ Search, list, detail, create, edit, derived age, distinguishing marks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Vaccinations           | ✅ Record, and audited correction that preserves the original                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Vaccine catalog        | ✅ Species-filtered picker, proposed booster date, free-text escape hatch                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Collar tags            | ✅ Issue, verify, replace, deactivate; one live tag per pet; only a SHA-256 stored                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Scan resolution        | ✅ All six outcomes, hash lookup, role-filtered response, every attempt logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Show on the map        | ✅ From an owner or a pet straight to the household's position, opened at building zoom. The link carries the OWNER ID, never coordinates — the map resolves the point server-side through the same entitlement-checked read, so a forwarded URL opens a refusal rather than somebody's doorstep                                                                                                                                                                                                                                                            |
| Search                 | ✅ One box across households, animals and collar tags at once, each result labelled by kind. It adds no new read: every section goes through the same entitlement-checked call its own list uses, and the tag section exists only for somebody who manages tags                                                                                                                                                                                                                                                                                             |
| Long dropdowns         | ✅ Sized to the screen they open on, and opening upwards where they must — see DESIGN.md. The tag-from-storage fields are comboboxes rather than a `<datalist>`, which Chrome for Android draws with no affordance at all — found on a physical phone. Barangay (80) and Owner (as long as the register) are comboboxes — type straight into the field, accent- and punctuation-insensitive, so "pena" finds Peña and "camamanan" finds Camaman-an. A hidden input submits the id, never the typed text. Falls back to a real `<select>` with no JavaScript |
| Household location     | ✅ Three ways in — one-shot geolocation, a draggable pin on the map, typed coordinates — plus mandatory consent, range checks, recorded provenance shown back, and refusals diagnosed (insecure origin / blocked / declined) rather than lumped together. Offered on the registration form as well as the record, optionally; the pin is validated BEFORE the household is written, so a missing consent tick cannot leave a saved record and an error pointing at the previous screen                                                                      |
| Exact-location privacy | ✅ Capability, or earned per household for one hour by a valid scan                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Household map          | ✅ MapLibre, filtered, bounds-only, summary-only popups. Below street level the pins become one bubble per barangay — household count inside, district name under it, placed on the barangay's own outline rather than on an average of what is in view — and neighbouring districts merge as the view widens. Tapping a bubble goes into it                                                                                                                                                                                                                |
| Offline sync           | ✅ Idempotent endpoint + device outbox with backoff; replay creates nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Web offline            | ✅ Service worker (deny-first cache, and it refuses to store an error page or a followed redirect under the URL that was asked for), offline page, connectivity banner                                                                                                                                                                                                                                                                                                                                                                                      |
| CSV reports            | ✅ Three reports, capability-gated, coordinate redaction, audited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Audit trail            | ✅ Every mutation recorded, append-only — by policy AND by privilege since migration 043 — sensitive values redacted. Server-side failures that never reach a screen are kept too, in `.logs/server-errors.jsonl`, because a console scrolls and a restart takes it                                                                                                                                                                                                                                                                                         |
| Staff administration   | ✅ Roles, activation, permission exceptions with expiry; self-lockout guards                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Archive and restore    | ✅ Soft archive for owners and pets, audited; no hard delete anywhere. The reason is OPTIONAL as of migration 041 — a required field bought "duplicate" typed to get past it rather than an explanation — and an absent one is stored as NULL rather than as an invented phrase                                                                                                                                                                                                                                                                             |
| Pet photographs        | ✅ Private, capability-gated, EXIF stripped before storage                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Accessibility          | ✅ 22 states audited against WCAG 2.1 AA on both viewports, four of them reachable only by interacting                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Mobile app             | 🟡 Scan, then household → animals (with photographs) → location as one visit, queue. NFC tap-to-scan is **built but unverified on hardware** — see §8                                                                                                                                                                                                                                                                                                                                                                                                       |
| Authentication         | ✅ Supabase Auth, verified live for all four seeded accounts — sign-in, sign-out, password reset, session refresh. A development role switcher stands in for the FIXTURES build only, which says so in a banner on every page. See §10.2                                                                                                                                                                                                                                                                                                                    |
| Database               | ✅ Forty-two migrations, RLS verified by 49 live probes, and the application runs against it — `IDENTIPET_DATA_SOURCE` selects PostgreSQL or the in-memory fixtures the test suite uses. See §10.1                                                                                                                                                                                                                                                                                                                                                          |

Archive behaviour worth knowing before the pilot, because it is deliberate rather than incidental:

- A household with live animals **cannot** be archived. Archive or reassign the animals first —
  otherwise those animals stay findable by scan while their owner has vanished from every list.
- Archiving an animal **revokes its live collar tag in the same action**, so the tag stops resolving
  rather than opening a record nobody can find.
- Restoring an animal does **not** un-revoke that tag. The physical collar may be on a different
  animal by then, so a new tag has to be issued deliberately.
- An animal cannot be restored into an archived household.
- Archived records stay reachable by direct URL and return 200, not 404. A 404 would make them
  unrestorable, which would defeat the point of archiving instead of deleting.

**Pilot area: Cagayan de Oro City, Misamis Oriental.** The map centres on the city
(124.6459 E, 8.4772 N — longitude first, as everywhere in this project) and the seeded barangays are
real ones: Carmen, Lapasan, Macasandig and Kauswagan. Cagayan de Oro has 80 barangays; these four are
the pilot scope, and adding the rest is an insert rather than a schema change. The **households** are
invented; only the geography is real.

Barangay boundary geometry **is** loaded (migration 034 replaced 022's simplified set with the
current NAMRIA/PSA COD-AB release), so the map draws real districts under the pins, and the location
form now **warns** when a household's point falls outside the barangay on its record or outside the
city. It never refuses: the outlines are unevenly detailed — 12 of 80 drawn to 20 m or better, 13
still coarser than 100 m — and are not a survey. `is_within_pilot_area()` is still called by
nothing, and whether an out-of-area capture should ever be refused remains the office's decision.
See §10.11.

**Test counts as of this handoff (2026-09-11):** 1,438 unit (1,246 web, 192 mobile), 775
end-to-end (701 against fixtures — 699 in the last full run plus the two tag-reuse tests run since
with the tag specs — and 74 against PostgreSQL), 212 database-suite assertions, and 144 mutation
guards, every one of which has been shown to fail when the thing it guards is broken.

Four specs run on one device project only, each for a stated reason:
`users.spec.ts` and `duplicates.spec.ts` mutate or create global state that the other project's
copy would collide with; `performance.spec.ts` measures server timing, which does not vary by
viewport; and `rate-limit.spec.ts` spends a real per-staff budget on the shared server, so a second
project would meet a budget the first had already exhausted. Everything else runs on both a desktop
and a Pixel 7 profile.

`pnpm verify` runs format, lint, typecheck, the SQL and assertion and contrast checks, unit tests
and build across all three packages, then scans the built client bundle for secrets. The mutation
sweep is deliberately NOT part of it — it writes broken code to disk, so it must never run
concurrently with anything else touching the tree:

```powershell
node apps\web\scripts\mutation-check.mjs
```

---

## 3. Folder map

```
IdentiPet/
├── apps/
│   ├── web/
│   │   ├── e2e/                     30 Playwright specs, against the fixtures backend
│   │   ├── e2e-db/                  16 more, against a real PostgreSQL (pnpm test:e2e:db)
│   │   ├── tests/unit/              37 unit specs, incl. the parity and fail-closed gates
│   │   ├── public/
│   │   │   ├── sw.js                service worker (deny-first cache policy)
│   │   │   └── maplibre/            GENERATED — worker copied from node_modules
│   │   ├── scripts/            most of this project's verification lives here
│   │   │   ├── check-bundle-secrets.mjs   secrets in built client output (pnpm check:bundle)
│   │   │   ├── check-contrast.mjs         WCAG contrast, both themes (pnpm check:contrast)
│   │   │   ├── check-negative-assertions.mjs  assertions that cannot fail (pnpm check:assertions)
│   │   │   ├── mutation-check.mjs         breaks each guard, runs its tests
│   │   │   ├── mutations.json             the 142 guards and what breaks them, web and mobile
│   │   │   └── copy-maplibre-worker.mjs
│   │   ├── src/
│   │   │   ├── app/
│   │   │   │   ├── (app)/           the authenticated shell and its routes
│   │   │   │   ├── actions/         Server Actions (owners, pets, vaccinations, tags, location)
│   │   │   │   ├── api/             Route Handlers (scan, sync, map, reports)
│   │   │   │   └── offline/         standalone offline fallback
│   │   │   ├── components/
│   │   │   └── lib/
│   │   │       ├── audit/           append-only trail, value redaction
│   │   │       ├── data/            store + repository  ← the swap point for Supabase
│   │   │       ├── location/        exact-location entitlement
│   │   │       ├── reports/         CSV generation
│   │   │       ├── scan/            single tag-resolution implementation
│   │   │       ├── session/         DEV session — replaced by real auth
│   │   │       ├── sync/            idempotent apply
│   │   │       └── tags/            token hashing (server-only)
│   │   └── tests/unit/
│   └── mobile/
│       └── src/
│           ├── api.ts               HTTP client
│           ├── outbox.ts            durable queue + drain
│           ├── useOutbox.ts         connectivity + auto-sync
│           ├── theme.ts            tokens; touchTarget is platform-dependent
│           └── screens/             Scan, Capture, PetCapture, LocationCapture, Queue
├── packages/domain/src/             rules BOTH apps must agree on:
│                                   types, schemas, capabilities, scan + sync contracts,
│                                   tag tokens, vaccine catalog, similarity, EXIF stripping,
│                                   rate limits, GPS accuracy thresholds
├── supabase/migrations/             22 files — applied and verified (§10.1)
├── supabase/reference/              NAMRIA/PSA sources: the PSGC barangay list and
│                                    the boundary GeoJSON migration 022 is generated from
├── supabase/tests/                  RLS matrix + schema invariants (pnpm check:db)
├── supabase/run-db-tests.mjs        runs every suite in tests/ against the container
├── supabase/check-migrations.mjs    static invariant lint + self-test (pnpm check:sql)
├── docs/related-literature/
├── PLAN.md                          chunk plan + progress log
└── HANDOFF.md                       this file
```

**`apps/web/src/lib/data/repository.ts` is the swap point.** Every screen reads through it. When the
database is running, that file's bodies become Supabase queries and no screen changes.

---

## 4. Prerequisites

| Requirement    | Version used here | Notes                                                       |
| -------------- | ----------------- | ----------------------------------------------------------- |
| Node.js        | 20+               |                                                             |
| pnpm           | 11.24.0           | `corepack enable` or `npm i -g pnpm`                        |
| Docker Desktop | 29.7.2, running   | Engine up on WSL2. Needed for `pnpm check:db`               |
| WSL2           | Installed         | Required by Docker Desktop; `docker-desktop` distro running |
| Supabase CLI   | not installed     | Blocked behind a working engine                             |
| Android Studio | not installed     | Only needed for mobile NFC (§8)                             |

### Bringing the database up

Docker's engine is working, so this is now a normal two-command start rather
than a blocker. From the repository root:

```powershell
npx supabase start
```

First run pulls about a dozen images and takes a few minutes; afterwards it is
seconds. It applies every migration in `supabase/migrations/` as it goes.

```powershell
pnpm check:db
```

Runs every suite in `supabase/tests/` against the container — the RLS policy
matrix and the schema invariants. This is the project's hard gate and it is the
one check that cannot be faked without a database; see §10.1.

To re-apply the migrations from scratch after editing one:

```powershell
npx supabase db reset
```

If the engine is ever down, `pnpm check:db` says so and exits 2 rather than
reporting success — a skipped gate must not look like a passed one.

---

## 5. Setup, run and test — Windows PowerShell

```powershell
cd $env:USERPROFILE\Documents\IdentiPet
pnpm install
```

```powershell
Copy-Item apps\web\.env.example apps\web\.env.local
```

Run the web app:

```powershell
pnpm run dev
```

Run the mobile app (separate terminal, web app must be running):

```powershell
pnpm run dev:mobile
```

Run everything that gates a commit:

```powershell
pnpm run verify
```

Run the end-to-end suite (builds and starts a production server itself):

```powershell
pnpm run test:e2e
```

**You can leave `pnpm run dev` running.** The suite uses port **3200** for the production build it
tests, so it no longer competes with the app at 3000.

It used to, with `reuseExistingServer`, and that cost twice over. A dev server someone had open was
silently adopted as the target, so the suite tested `next dev` with whatever its in-memory store had
accumulated rather than the clean build it intends to test — which produced two misleading runs
here, one with 20 failures against stale coordinates and one that quietly ran a different number of
tests. And running the suite meant killing that server, so whoever was looking at the app watched it
die.

Ports now: **3000** the app you are working in, **3200** the production build under test, and
**3000 again** for the hydration project, which reuses your dev server. That last one is a
deliberate exception — Next refuses to start a second `next dev` for the same project on any port,
and a stale store cannot cause a render mismatch, so reuse costs nothing there. All three live in
`e2e/support/origins.ts`; a spec that hardcodes a port stops authenticating the moment one moves,
and the failure reads as an authorization bug rather than a wrong constant.

Unit tests only:

```powershell
pnpm run test
```

**Check that the security guards are actually covered.** Green tests are not evidence on their own —
three of this project's self-lockout tests passed for a long time while asserting against a static
warning paragraph rather than the server's refusal, and would have passed with the guards deleted.
This harness breaks one guard at a time, runs the tests that claim to cover it, and restores the
file:

```powershell
node apps\web\scripts\mutation-check.mjs
```

`KILLED` means the tests failed while the guard was broken — the guard is genuinely covered.
`SURVIVED` means they passed, so that coverage is fake and the test needs rewriting, not the code.
`BROKEN` means the mutated source did not typecheck, so its verdict would have been meaningless —
that is a defect in `scripts/mutations.json`, not a finding about the guard.

It is deliberately **not** part of `pnpm verify`: it writes broken code to disk, so nothing else may
touch the tree while it runs. Every mutation is restored in a `finally` block and the script refuses
to exit quietly if the working tree is left dirty. Each guard costs a full production rebuild, so
the whole sweep takes the better part of an hour across 113. Pass an id to run just one
(`node apps\web\scripts\mutation-check.mjs scan-auth`), or `--from=<id>` to pick a sweep back up
where it stopped — that flag exists because an interrupted run loses every verdict so far AND leaves
whichever file it was mutating still mutated, which happened twice in one afternoon.

**Last full sweep: all 113 KILLED, in one uninterrupted run, tree clean afterwards.** Worth stating as
one run rather than as a total, because it had failed to finish three times before `--from` existed —
each failure discarding every verdict so far and leaving a file mutated. A manifest whose entries
have only ever been verified one at a time is a weaker claim: it says each guard was covered at the
moment it was written, not that they are all covered now.

An entry carrying `"package": "mobile"` runs its spec inside `apps/mobile`. Until that existed the
field app was not partly covered by the sweep — it was structurally uncoverable, because `file` could
point anywhere in the workspace but `spec` was resolved against `apps/web` alone, so an entry naming
a mobile spec could not be written and the manifest said nothing about the gap. That is the worst
shape a gap can have: the field app is where a household is captured with no signal and a photograph
waits in a queue, which is where losing data is silent and permanent. Six real defects were found in
`apps/mobile` by reading it; the seventh onwards should be found by this.

Being outside `verify` is also how the manifest rots. A mutant whose `find` string no longer matches
is a no-op that reports whatever the unmutated suite reports — green, with the guard uncovered.
Five were in that state at once, every one because the guarded code had legitimately moved.
`tests/unit/mutation-manifest.test.ts` now validates the manifest against the code on every run:
each edit must match exactly once, and each `grep` must name text that still exists in its spec. It
applies nothing, so it can live where the sweep cannot.

**Reset the local data.** On fixtures — the default — all state is in the dev server's memory, so
restarting it restores the seeded records:

```powershell
Get-Process -Name node -ErrorAction SilentlyContinue | Stop-Process -Force
```

---

## 6. Local URLs

| URL                           | What                                  |
| ----------------------------- | ------------------------------------- |
| http://localhost:3000         | Dashboard                             |
| http://localhost:3000/scan    | Tag scanning                          |
| http://localhost:3000/owners  | Owner register                        |
| http://localhost:3000/pets    | Pet register                          |
| http://localhost:3000/map     | Household map                         |
| http://localhost:3000/reports | CSV exports                           |
| http://localhost:3000/audit   | Scan and audit log                    |
| http://localhost:3000/offline | Offline fallback (renders standalone) |

**Once the database is running** (not yet reachable): Supabase API `http://127.0.0.1:54321`,
Studio `http://127.0.0.1:54323`, Postgres `postgresql://…@127.0.0.1:54322/postgres`.

---

## 7. Seeded roles

**There are real accounts in the Supabase build and none in the fixtures one**, and the same four
people exist in both. This section previously said there was no authentication at all and named two
of them wrongly — the fixture store and `seed.sql` had drifted into calling the same staff member
"Dr. Miguel Santos" and "Dr. Lito Santos". They now agree.

| Display name    | Email (Supabase build)    | Role             | Holds                                                     |
| --------------- | ------------------------- | ---------------- | --------------------------------------------------------- |
| Ana Reyes       | `ana.reyes@cdo.local`     | Administrator    | Everything                                                |
| Dr. Lito Santos | `lito.santos@cdo.local`   | Veterinary Staff | Tags, vaccinations, amend verified, exact location, map   |
| Jonas Uy        | `jonas.uy@cdo.local`      | Field Personnel  | Nothing by default; earns exact location via a valid scan |
| Lorna Vergara   | `lorna.vergara@cdo.local` | Field Personnel  | Same defaults — exists so tests have someone to grant to  |

In the Supabase build these are `auth.users` rows and you sign in as them; the password is in
`seed.sql`, in plaintext, and is not a secret — the accounts exist only inside a container that
`supabase db reset` destroys and they grant nothing anywhere else.

In the fixtures build there are no passwords at all. The header carries a role switcher that sets an
unsigned cookie, grants nothing, and says so in a banner on every page.

Lorna is not reachable from the role switcher, which resolves Field Personnel to Jonas. Select her
with the `identipet_dev_profile` cookie set to her profile id. She exists because granting a
capability to a profile other specs assert about races them through the shared store — see
section 9b.

When Supabase Auth is wired up, seed passwords go in `.env.local` (git-ignored) and are never
committed, printed, or included in a screenshot.

### Test tag codes

Visible on the scan screen while running on fixtures. The real system stores only a hash and never a
plaintext code; these exist solely because there is no database yet.

| Code                               | Expected outcome                   |
| ---------------------------------- | ---------------------------------- |
| `a1b2c3d4e5f60718293a4b5c6d7e8f90` | Known — Bantay                     |
| `0f1e2d3c4b5a69788796a5b4c3d2e1f0` | Known — Rocky, vaccination overdue |
| `11223344556677889900aabbccddeeff` | Inactive — replaced tag            |
| `00000000000000000000000000000000` | Unknown                            |
| `not-a-valid-tag-code`             | Malformed                          |

---

## 8. NFC physical-test checklist — **PARTLY PERFORMED (web app, 2026-09-11)**

**The web app's core tag operations have now run against physical hardware**, as reported by the
user from their own NFC-capable Android phone in Chrome with NTAG215 tags, against this machine's
development server. Those results are the user's observations relayed to the session, not something
the session could see; the items not listed as done below have still not been tried on hardware.

**How the phone was connected, because the obvious ways do not work.** Web NFC exists only on a
secure origin. Plain `http://<lan-ip>:3000` offers no NFC at all, and Chrome's "Insecure origins
treated as secure" flag did not take effect on that phone. `next dev --experimental-https` on its
own installs a root certificate into the operating system with `mkcert`, which is a system security
change. What worked, with neither:

1. Generate a self-signed certificate for the LAN address into `apps/web/certificates/` (gitignored):
   `openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout apps/web/certificates/dev-key.pem -out apps/web/certificates/dev-cert.pem -subj "/CN=IdentiPet local development" -addext "subjectAltName=IP:<lan-ip>,DNS:localhost,IP:127.0.0.1"`
2. Set `IDENTIPET_DEV_ORIGINS=<lan-ip>` in `apps/web/.env.local`; Next 16 otherwise refuses the dev
   server's scripts to any origin but localhost, and the page renders but never hydrates.
3. Start the `identipet-dev-https` configuration in `.claude/launch.json`
   (`node apps/web/scripts/dev-https.mjs`). It passes that key and certificate to
   `next dev --experimental-https`, so `mkcert` is never run, and it runs against the LOCAL
   DATABASE rather than fixtures. Fixture data lives in memory: the first physical test lost a
   written, confirmed tag when the server restarted, and the chip then read as "not registered".
   Sign in with a seeded account from `e2e-db/support/accounts.ts`. The ordinary `pnpm dev` stays
   on fixtures.
4. On the phone, open `https://<lan-ip>:3000` and accept the one-time certificate warning.

The scan screen now says which of the two reasons applies when NFC is missing — an insecure
connection or a browser without Web NFC — because it used to tell somebody holding Chrome on
Android to go and find Chrome on Android.

- [x] Chrome for Android reports NFC as supported — over HTTPS only, as above
- [x] Pressing "Start NFC scan" prompts for permission — **2026-09-12, pilot owner**
- [x] Denying permission shows the permission-denied state, not a crash — **2026-09-12, pilot
      owner**
- [x] Pressing "Write to tag" writes a blank NTAG215 — done for a stock tag from the scan screen
- [ ] Writing refuses a tag that already carries data, rather than replacing it
- [x] The written tag scans back and verifies, moving `issued` to `active` — stock tag read back on
      the scan screen showed "Written and confirmed."
- [x] Scanning a BLANK tag reports "This tag is blank", not "unreadable"
- [x] A blank scan gives staff the next free tag ID and a write button (this replaced **Assign this
      tag to a pet** — see "Stock tags" below)
- [x] A stock tag, once confirmed, is listed in Tag Storage as ready and can be chosen when
      registering a pet, after which it shows on that pet's record
- [x] Holding the tag against the phone after a result no longer pulls up Android's own "New tag
      scanned" screen — the web session now stays open while a result is shown
- [ ] A blank scan does NOT offer it to field personnel
- [ ] Assigning from the scan screen issues and writes without retyping the payload
- [ ] A pet that already holds a live tag is shown as such, before the tag is presented
- [x] Scanning a registered tag opens the correct pet — **2026-09-12, pilot owner.** The single
      most important row in this section: the whole system is a way of getting from a collar to
      a record, and until this was done on a real phone against a real tag, nothing had proved
      the journey end to end on hardware.
- [x] Scanning an unregistered tag reports "unknown", offering a draft — **2026-09-12, pilot
      owner**
- [ ] Scanning a replaced tag reports "inactive", not "unknown"
- [ ] Scanning a tag written with corrupt data reports "unreadable"
- [ ] A tag written by another system reports "not issued by IdentiPet"
- [ ] Scanning with no signal queues the event and resolves after reconnect
- [ ] Field Personnel see no owner contact details in the scan result
- [ ] Time from tap to visible pet status is under 2 seconds on the pilot network
- [ ] Desktop and iOS show the unsupported message with the code-entry fallback

### Building the field app for a phone, which is the only way to reach NFC

Expo Go cannot use NFC: the radio needs native code that is not in it, so
`expo start` — however convenient — can never perform the checks above for the
FIELD APP. `expo start --web` reaches every screen and none of the hardware.
What follows produces a development build that does.

This is written out because it is the step that has blocked those checks since
the project began, and because two of its details are not obvious and cost an
afternoon each if guessed.

**What has to be on the machine first**

1. **Android Studio**, for the SDK and platform tools. The IDE itself is never
   opened after installation; `expo run:android` drives the toolchain.
2. **A JDK 17**. Android Studio ships one; `java -version` should report 17.
3. **`ANDROID_HOME`** pointing at the SDK, and `platform-tools` on `PATH`, so
   `adb devices` answers.
4. **The phone**, with Developer options on, USB debugging on, and plugged in.
   `adb devices` must list it as `device` rather than `unauthorized` — the
   latter means the prompt on the phone was never accepted.

**Pointing the app at this machine, which is where both details live**

The app now works this out for itself. `builtInApiUrl()` in `apps/mobile/src/api.ts` takes
`EXPO_PUBLIC_API_URL` if the build sets one, and otherwise derives the address from the host that
served the bundle — Metro reports it as `Constants.expoConfig.hostUri`, e.g. `192.168.1.4:8081`,
and the server is the same machine on port 3001. So a development build follows the laptop, and
follows it again when its address changes. Settings can still override it, and offers a reset to
the built-in value.

`EXPO_PUBLIC_API_URL` therefore matters for a build that has no Metro to ask — a release build for
the office — and stays the first thing checked. It used to default to `http://localhost:3000`,
which on a phone means the phone itself.

**Release builds read it from `apps/mobile/.env.production`** (local Gradle) or from the `base`
profile in `apps/mobile/eas.json` (EAS), both set to `https://identipet-two.vercel.app`. Do not put
it in `apps/mobile/.env.local`: Expo ranks `.env.local` above `.env.production`, so a LAN address
there is baked into the release APK. That happened on 2026-09-13 — the first signed release APK
pointed at `http://192.168.1.4:3001` and would have failed sign-in on every field phone. Check a
built APK with
`unzip -p app-release.apk assets/index.android.bundle | grep -aoE "https?://[a-z0-9.:-]+vercel\.app|http://192\.168[0-9.:]+"`.

Only if a development build cannot use Metro's address, point it at the laptop's **HTTP door on
3001**, not the HTTPS one, in `apps/mobile/.env.development.local`:

```
EXPO_PUBLIC_API_URL=http://<lan-ip>:3001
```

- The certificate on 3000 is self-signed. A browser offers to accept it once;
  a native app does not — the TLS handshake simply fails, and the error
  surfaces as an unhelpful network failure rather than anything about
  certificates.
- Cleartext HTTP is blocked by default on Android, but a DEBUG build sets
  `usesCleartextTraffic`, which is exactly what this is. A release build
  would need the real certificate; that belongs with deployment, not here.
- The field app does not need a secure origin the way the web app does. Web
  NFC is a browser API with that rule; `react-native-nfc-manager` talks to
  the radio directly.

**Building and running it**

```powershell
cd apps\mobile
npx expo run:android
```

The first build fetches Gradle and the Android dependencies and takes a while;
later ones are quick. It generates the native project, installs the app, and
starts Metro. Leave that terminal open — it is the bundler, and closing it
leaves an app that cannot reload.

The dev-https server on this machine must be running for the app to reach
anything, and `npx supabase start` before that.

**Signing in**

Field personnel is the role the app is for: `jonas.uy@cdo.local`, password from
`e2e-db/support/accounts.ts`. An administrator can sign in too, but the
capability rules the app exists to respect are the field worker's.

**What only this build can answer**

Everything in §8 that touches the radio, plus the three the browser cannot
stand in for: `expo-secure-store` writing to the real Keychain/Keystore rather
than a `localStorage` shim, the camera and gallery permission prompts as
Android actually presents them, and a location prompt from the operating
system rather than from a simulator.

It also puts the OTHER half of the tag flow on hardware. The field app reads
tags AND writes them — `writeTagPayload`, with an optional lock — which is a
separate code path from the web app's writer and has never touched a chip.

### The field app against the same database

The field app has no database of its own: it signs in and reads through the web server's API. It
was not seeing the web app's data for three reasons, all fixed:

- **`.env.local` said `fixtures`**, so an ordinary `pnpm dev` served in-memory data that resets on
  restart. It now says `supabase`. The E2E suite pins its own servers to fixtures in
  `playwright.config.ts`, so it is unaffected.
- **The app's server address defaults to `http://localhost:3000`**, which on a phone is the phone
  itself. Set it in the app's Settings.
- **The database-backed phone server is HTTPS with a self-signed certificate.** Chrome lets a
  person tap past the warning; an app's requests cannot. `dev-https.mjs` therefore also opens a
  plain-HTTP door on **port 3001** that passes every request to the same server.

So, with the `identipet-dev-https` configuration running:

| Who                 | Address                    |
| ------------------- | -------------------------- |
| Chrome on the phone | `https://192.168.1.4:3000` |
| The field app       | `http://192.168.1.4:3001`  |

In the field app: Settings → Server address `http://192.168.1.4:3001`, then sign in with a seeded
account (§7). On the database the role chips are ignored; the account's own role applies. If the
phone cannot reach port 3001, Windows Firewall may be blocking it for Node — allowing it is a
system setting for the machine's owner to change.

### The field app carries the console's five destinations

The phone app used to have four tabs of its own — Scan, Capture, Queue, Settings — and looked like
a different product from the console it talks to. It now carries the same five the web app's phone
layout does, in the same order:

| Tab        | What it reads             | Who may use it                                     |
| ---------- | ------------------------- | -------------------------------------------------- |
| **Home**   | `GET /api/summary`        | Any active account                                 |
| **Scan**   | `POST /api/scan/resolve`  | Any active account (contact details redacted)      |
| **Pets**   | `GET /api/pets/list`      | Any active account                                 |
| **Owners** | `GET /api/owners/search`  | Any active account                                 |
| **Map**    | `GET /api/map/households` | `view_aggregate_map` **and** `view_exact_location` |

Capture, Queue and Settings did not disappear — five is the ceiling for a one-handed bottom bar,
and those three are not destinations in the same sense. Capture is an action started from Home,
Queue is opened by tapping the connection strip that already reports it, and Settings hangs off the
account pill in the header, which is exactly where the console keeps it. Each opens over the
current tab with a back row naming the tab it returns to.

**The three new endpoints.** `/api/summary`, `/api/owners/search` and `/api/pets/list` exist
because a page rendered on the server is not something a phone can ask for. Each mirrors exactly
one web page and is no wider than it. None is rate limited, for the reason the map routes are not:
they write nothing, and the limiters in this codebase guard the paths that leave a trace or mint a
secret.

What the owners list deliberately does not carry is worth stating: no contact number, no email, and
no coordinates. The first two because no screen in the app renders them, and sending a device data
it does not display is how a lost phone ends up holding more than anyone intended. The coordinates
because they are not in that shape at all — they come from `get_household_location`, which
re-checks entitlement on every call. `api-device.db.spec.ts` asserts the response body against
this, since nothing in TypeScript fails when a route sends a field nobody asked for.

**The rest of the console's surface, and what is honestly not on the phone.** The register rows
now open records: `GET /api/pets/:id` and `GET /api/owners/:id` are what the chevrons had been
promising since the redesign, read-only, with the household record carrying the contact details its
list deliberately omits. `GET /api/tags/stock` is Tag Storage. The account pill opens the console's
own account menu, gated by the same capabilities the web navigation uses — Search and Tag Storage
open screens; Reports, Archive, the Scan & Audit log and User Management are listed, greyed and say
"in the console", because an export is a file, restoring a record needs the reasons and trail that
go with it, and creating a member of staff should not happen at a doorstep. Listing them greyed
rather than hiding them is the same lesson tap-to-scan taught: a hidden function reads as a missing
one.

**Tap-to-scan is now always on the Scan screen**, in one of four states — checking, unsupported,
switched off, or ready. It used to render only where NFC could work, which in Expo Go meant not at
all: the screen simply had no tap-to-scan on it beside a web app that did. The unsupported state
now says why and that the installed build can do it.

**Shared drawings, copied not imported.** `apps/mobile/src/components/icons.tsx` and
`sparkline.tsx` carry the same path data and the same geometry as
`apps/web/src/components/shell/icons.tsx` and `components/dashboard/sparkline.tsx`. They cannot be
imported — those are React DOM components and these render `react-native-svg` — so they are copies,
and a glyph edited on one side is a glyph that no longer matches the other. `react-native-svg` and
`react-native-webview` are both bundled in Expo Go, so neither costs a development build.

**Two things that testing the app found, and neither suite could.** The map was blank on the
phone: MapLibre 6 ships only `dist/maplibre-gl.mjs`, so the `<script src=".../maplibre-gl.js">` the
page carried returned 404 and the `maplibregl` global was never defined — a failure with no error
anywhere the app can see. The page now imports the module and reports a failed import back to the
app, which says so instead of showing an empty frame. `tests/map-page.test.ts` guards both that and
the backtick that would end the HTML literal early, because the screen itself cannot be rendered in
a test: `react-native-web` has no WebView.

The second was navigation. Tapping a bottom tab while Capture, Queue or Settings was open switched
the tab underneath and left the overlay on screen, so the app looked stuck on a screen the user had
just navigated away from. Choosing a destination now closes what is over it.

**Registering from the register.** The Owners tab's `Register owner` opens capture, which works
with no connection. The Pets tab's `Register pet` does not: an animal needs a household, and the
common case is one already registered, so it opens a chooser first. That step needs a connection —
an existing household is named by its server id — and says so, pointing at capture as the offline
path. `OwnerRef` in `src/owner-ref.ts` carries the distinction, because `syncOperationSchema` wants
a pet's owner id inside its payload and a location's beside it.

**The map is a WebView.** `react-native-maps` draws Google's map on Android, which needs an API
key — a cloud resource this project may not create — and would put a visibly different map in
front of the same data. A native MapLibre binding is not in Expo Go, so nobody could open the
screen without a development build. MapLibre GL JS inside a WebView needs no key and renders the
identical OpenFreeMap style the console uses.

The credential stays on the React Native side. The WebView holds no token: it posts the bounds it
is looking at, and the app performs the authenticated fetch and posts GeoJSON back. It also needs
the network for the map library and the tiles, so it is the one tab with nothing useful to say
offline — every other tab keeps the last rows it loaded on screen.

Field personnel hold neither map entitlement in the default matrix, so for them the Map tab is a
refusal drawn as a message rather than an empty map. That is the honest rendering of "you may not
see this", and it is checked in the database suite rather than assumed.

### Stock tags, tag IDs and tag storage

Staff asked for blank tags to be numbered at a desk before anybody knows which animal they are for.
Migrations 035–039 and the scan, pet and storage screens do that:

- **A blank tag scanned by staff becomes stock at once.** It gets the next free ID (`CDO-000001`
  upward — always the lowest number no tag carries, so none is skipped; migration 040) and a random code to write. The card
  shows the ID, a way to change it, an optional **Assign to a pet**, and **Write to tag**. The chip
  still carries only `identipet:v1:<token>`; the ID is for the plastic.
- **The pet on the write card is optional and must already be registered.** It is searched from the
  register (archived records excluded; nothing is created from a typed name), and a pet that already
  holds a live tag is shown but cannot be chosen. The choice is NOT linked when made: it travels with
  the read-back, and `confirmScannedStockTag` links it only after confirming, and only if the tag
  read back is the one it was chosen for. The link is the same audited `tag.assigned` write as from
  a pet's record. With no pet chosen the tag stays in storage.
- **The ID can be changed by hand**, from that card or from Tag Storage, for a collar pre-printed
  with another number. The same format check and the same uniqueness rule apply, and the change is
  audited as `tag.label_changed`.
- **A stock tag is confirmed by reading it back** on the scan screen — never by typing its code,
  which proves only that somebody has the code. Scanning stock reads `unassigned`, which names no
  pet and so can never be the `known` scan that grants field personnel an exact location.
- **A pet's collar only ever comes from storage.** The pet record no longer creates codes: "Issue a
  tag" is gone. Linking is from the record ("Link a tag from storage", which suggests confirmed
  stock and accepts a typed ID) or when registering the pet ("Collar tag (optional)"). An
  unconfirmed tag is refused, because a number that never reached a chip must not become a collar.
  Audited as `tag.assigned`. The field app's `POST /api/tags/issue` still issues straight onto a
  pet.
- **Replacing takes a tag from storage too** (migration 038, `replace_nfc_tag_with_stock_audited`).
  "Replacement tag from storage" plus a reason of at least 10 characters: the old tag is retired as
  `replaced` with that reason, the storage tag is linked in its place pointing back at it, and both
  rows change in one transaction. The storage tag must be confirmed and unlinked; the old tag never
  returns to storage. Audited as `tag.replaced` on the old tag.
- **Tag Storage** (`/tags`, `manage_tags`) lists every unlinked tag as "Ready to link" or "Scan once
  to confirm".
- **The Archive page** (`/archive`) gathers everything put away: archived owners and pets (shown to
  and restored by `edit_verified_records`, through the same actions as the record pages, so an
  animal is still refused while its household is archived) and tags removed from storage (shown to
  and restored by `manage_tags`). Nothing in the system is deleted, so this is the recycle bin.
  Field personnel hold neither capability and get no link and a refusal by URL.
- **A removed tag can be recycled.** Removing deactivates a stock tag (reason optional); the
  Archive's "Tags removed from storage" list offers **Restore** (migration 039,
  `restore_stock_tag_audited`, audited as `tag.restored`). It comes back with the same ID and the
  code already on its chip — no rewrite — as "Ready to link" if it had been read back, otherwise
  "Scan once to confirm". Refused for any tag that was ever on a pet: a retired collar is that
  animal's history and must not answer scans again.
- **Deliberately not built:** an ID never resolves a scan or looks an animal up. It is sequential and
  printed where anyone can read it, so a screen that accepted it would let somebody step through
  `CDO-000001`, `CDO-000002`, … and browse the register.

- **A pet's tag read over NFC opens its profile.** The scan screen goes straight to
  `/pets/<id>?scanned=1`, which says "Found by scanning its collar tag" with **Scan another tag**.
  NFC is held for ten seconds after that so Android's own tag screen does not cover the profile. A
  typed code still shows the result card.
- **The Scan page listens as soon as it opens**, once the site holds NFC permission (the first press
  of **Start NFC scan** grants it), and again after "Scan another tag". A tag held to the phone there
  is read by IdentiPet instead of going to Android's own "New tag scanned" screen. On other pages,
  or with Chrome closed, Android still takes the tag — it carries no URL, by design.
- **A scanned stock tag is marked "Not assigned"** as a badge beside its ID, on the web and in the
  field app's result title.
- **A tag carrying an IdentiPet code the register does not know can be reused.** Staff who read it
  (never type it) are offered "Reuse this tag": a new ID and a write that may replace the old code.
  Never offered to field personnel, for a typed code, or for a tag from another system, which reads
  "not issued by IdentiPet". Everywhere else a non-blank tag is still refused.

`check:scan-parity` now compares the stock branches too (13 cases).

### Polish from the website and security checklists

- **Page titles.** A pet's tab shows its name. An owner's shows "Household record": a household's
  full name has no business in browser history.
- **Printing a pet's record.** A **Print** button on the pet's page; the print styles drop the header,
  both navigations, every button and form, restore the light colours under a dark theme (browsers
  print without backgrounds, so dark-theme text would vanish), and add a "Printed from IdentiPet"
  line. Mark anything else to leave off paper with `data-print="hide"`.
- **Loading between pages.** A thin bar at the top when a link takes longer than 150 ms
  (`components/shell/navigation-progress.tsx`). A route-level `loading.tsx` was tried and removed:
  it makes every page stream, so a missing record answered 200 instead of 404 and the offline cache
  could keep an error page.
- **No raw error text on screen.** Creating a user, resetting a password and changing your own
  password show plain refusals (`lib/auth/refusals.ts`); the auth service's own code and message go
  to the server log (`lib/log/server.ts`), never to the page, and never with the input.

### Locking a tag is NOT possible from the browser

Web NFC exposes `scan()` and `write()`. There is no call to make a tag
read-only and no raw access to an NTAG215's lock bytes, so the web app writes
tags and cannot lock them — it says so on the screen rather than offering a
control the platform cannot honour.

Locking needs the field app, which reaches the tag through a native library
(`ndefHandler.makeReadOnly`). That path is NOT built: the field app has no
tag-provisioning screen and no way to obtain a freshly issued token, which
would need an issue endpoint the web app currently reaches as a Server Action.

The decision to make before that is built, because it is irreversible per tag:
a locked tag cannot be rewritten, so a tag on a deregistered animal is scrap
rather than stock. Locking is the right default for a municipal register --
nobody can overwrite a collar in the field -- but it is the pilot owner's call.

### Field app sign-in — **exercised through the app's own UI, but not yet on a real device**

The field app authenticates by exchanging an email and password at `POST /api/auth/token` for a
Supabase bearer token, held in `expo-secure-store` (Keychain / Keystore), refreshed before expiry and
sent on every request. The receiving side is not device-specific: `getSupabaseViewer` reads the
`Authorization` header, verifies the token with the auth server, and loads the profile and grants
fresh — through an ANON-key client, so every policy applies exactly as it does for a browser.

Until somebody signs in, the app sends the development role header, which a Supabase-backed server
ignores entirely. So an unauthenticated phone against a real server is nobody, which is correct, and
against a fixtures server behaves as it always did.

Signing in through the app's own form, correctly, against a live Supabase-backed server, is no
longer hypothetical — it happened in `expo start --web` (§12.1 item 6): `jonas.uy@cdo.local` signed
in, the Settings tab showed his name and role, and the Scan and Capture screens both then acted as
him against real data. What that run did NOT cover, because a browser session is not a phone,
stays unchecked below:

- [x] Signing in against a Supabase-backed server succeeds — confirmed in `expo start --web`; a
      **real device** specifically is still unconfirmed
- [x] A wrong password and an unknown address give the SAME message, from the mobile app's own form
      — both produced "That email address and password do not match an account.", word for word
- [x] Ten wrong attempts for one address are refused, and other accounts still sign in — twelve
      consecutive failures against one address returned ten 401s then two 429s, and Ana signed in
      normally throughout. The 429 surfaces in the app under the SAME message as a wrong password,
      so a locked-out address is not distinguishable from a wrong guess
- [x] A deactivated account is refused at sign-in, not after — Lorna was deactivated directly in
      the database (the `profiles_deactivation_coherent` constraint correctly refused an
      `active = false` with no timestamp, which is worth knowing) and the app showed "This account
      is deactivated. Ask an administrator to reactivate it." at the sign-in form. Reactivated
      afterwards
- [ ] The session survives restarting the app — **not verifiable in web mode, and this pass showed
      why**: `expo-secure-store` is absent there, `write()`'s catch swallows it exactly as designed,
      and the session lives in memory only, so a page reload loses it. The graceful degradation is
      confirmed working; the persistence it degrades from is not
- [x] An expired token refreshes without the person noticing — with `jwt_expiry` at 60s, a scan
      performed 71 seconds after sign-in returned the right animal, and the network log shows the
      refresh POST landing before the resolve. The person saw only their result
- [x] A refresh the server refuses signs the device out; one that cannot reach the server does not
      — both halves tested. Relay stopped: the scan said "Cannot reach the server" and the session
      survived. Refresh tokens deleted server-side: the device signed itself out. **The message
      shown on that second path was the fourth defect of this section — see §12.0**
- [ ] Signing out clears the token from the keystore — web mode's `localStorage` shim stands in for
      `expo-secure-store` here, which is not the same code path
- [ ] Field personnel see no tag-assignment control; veterinary staff do — not itself opened in
      that run, though the same capability check withheld owner contact details correctly on the
      Scan screen for Jonas (field personnel) in that same session

### The mobile app's own NFC checks

Tap-to-scan is now implemented in the field app (`apps/mobile/src/nfc.ts`, wired into the scan
screen). **None of it has touched a physical tag.** The NDEF decoding, the record-preference order
and the cancellation handling are unit-tested and mutation-checked; the hardware read is not.

- [ ] The "Tap the collar tag" card appears at all (it is hidden unless the module reports NFC)
- [ ] With NFC switched off in Android settings, the card explains that and offers no button
- [ ] Pressing "Scan a tag" starts a read and the phone reacts to a tag
- [ ] Scanning a registered tag opens the correct animal, in under two seconds
- [ ] Pressing Cancel ends the session silently — no error message
- [ ] Leaving the Scan tab mid-scan closes the session (the radio does not stay in reader mode)
- [ ] A tag with no IdentiPet record reports "carries no IdentiPet code", not a crash
- [ ] Field Personnel see no owner contact details in the result
- [ ] Battery drain over a shift is unchanged versus a build with the card hidden

**Mobile app NFC requires a custom development build.** Expo Go cannot do NFC — it ships a fixed set
of native modules and `react-native-nfc-manager` is not among them. The app still RUNS in Expo Go:
`checkNfc()` catches the missing module and the scan card is simply not rendered, so the code-entry
path stands alone. A local build needs Android Studio, the Android SDK and JDK 17 (~8–12 GB, first
compile 10–20 minutes). EAS Build is the usual alternative but is a cloud service, which this
project's constraints exclude.

**Locking lives in the field app, and only there.** Web NFC cannot lock at all — `scan()` and
`write()` are the entire API, with no call for read-only and no raw access to the lock bytes — so the
web app writes tags unlocked and says so. The field app writes through a native library and offers
locking as a choice, defaulted OFF.

Whether to lock is a decision for the pilot owner rather than a setting to leave on. A locked NTAG215
is permanently read-only, so a collar recovered from a deregistered animal is scrap rather than
stock. An unlocked tag is not unprotected: rewriting one does not forge a record, because a rewritten
tag simply stops resolving and reports as unknown — visible — rather than resolving to the wrong
animal.

- [ ] Writing with locking OFF produces a tag that can be rewritten
- [ ] Writing with locking ON produces a tag that refuses a second write
- [ ] A write that fails to land does NOT lock the tag
- [ ] The issued code stays on screen after a failed write, so it can be retried
- [ ] Pressing **Assign to <pet>** twice, and pressing it on two pets in quick
      succession, issues ONE code — not one per press

**The library is a pre-release.** `react-native-nfc-manager@4.0.0-beta.7` is used rather than the
stable `3.17.2` because v3 supports only React Native's legacy architecture, and Expo SDK 57 (React
Native 0.86) removed that architecture entirely — there is no `newArchEnabled: false` to fall back
on. The beta is the only version that can load here. Both were published on the same day, so it is
maintained rather than abandoned, but it is a beta and the pilot owner should know that before
approving a build.

---

## 9. Map and offline test checklists

### Map

- [x] Loads households on first paint without interaction — _automated_
- [x] Refuses a request with no bounding box — _automated_
- [x] Field Personnel refused at both page and endpoint — _automated_
- [x] Popup carries no contact number, email or address — _automated_
- [x] Coordinates are longitude-first — _automated_
- [x] Filters by barangay, species, status, vaccination — _automated_
- [x] Households gather into their barangay below street level, and barangays merge as the view
      widens — _automated_ (the grouping arithmetic; the rendering was checked by hand)
- [ ] Tapping a merged bubble opens the districts inside it, on a phone — **manual**
- [ ] Directions link opens Google Maps at the right household — **manual**
- [ ] Readable outdoors in sunlight on a phone — **manual**

### Offline

- [x] Service worker served as JavaScript, never cached, CSP-locked — _automated_
- [x] API responses are never cached — _automated_
- [x] Nothing cross-origin is cached (this is how map tiles are excluded) — _automated_
- [x] Static assets are cached — _automated_
- [x] Purging clears everything — _automated_
- [x] Banner appears on disconnect and clears on reconnect — _automated_
- [x] Replaying a queued operation creates no second record — _automated_
- [x] Ten concurrent replays produce exactly one record — _automated_
- [x] Capture five households in airplane mode, reconnect, confirm five arrive — **manual.
      Performed 2026-09-12 by the pilot owner** on the Expo build: captured with no connection,
      queued on the device, and drained to the server on reconnect. The count was not stated,
      so read this as the round TRIP being proved rather than the exact five.
      The half that does not need a phone is automated: five captures reach a real database
      through the real endpoint, in order, and the replay a flaky connection produces adds
      none (`e2e-db/sync.db.spec.ts`). What the device adds is whether the queue survived the
      radio being off.
- [ ] Kill the app mid-queue, reopen, confirm the queue survived — **manual**. Automated at the
      level this project can reach: the outbox module is torn down and imported again against
      the same storage, and both the queue and the operation ids it minted are still there
      (`apps/mobile/tests/outbox.test.ts`). On a phone that storage is the operating system's,
      and whether Android flushed a write before the process died is what remains untested.
- [ ] Queued work syncs within 60 seconds of stable reconnection — **manual**. Not automated:
      the drain-on-reconnect lives in a React effect watching `isInternetReachable`, and this
      project has no hook-testing library. Adding one for a single test was judged the wrong
      trade.

---

## 9b. What the tests were actually proving

Every guard listed below was mutation-tested: the guard was broken on purpose and the tests that
claim to cover it were re-run. A guard is only reported as covered if those tests **failed** while
it was broken.

| Guard                                                      | Verdict |
| ---------------------------------------------------------- | ------- |
| `/api/scan/resolve` fails closed for an anonymous caller   | covered |
| `/api/sync` fails closed for an anonymous caller           | covered |
| CSV export requires `export_reports`                       | covered |
| CSV export omits coordinates without `view_exact_location` | covered |
| Map endpoint requires `view_aggregate_map`                 | covered |
| Map points require `view_exact_location`, separately       | covered |
| Exact coordinates need the capability or a recent scan     | covered |
| An administrator cannot lock themselves out                | covered |

Four of these eight were **not** covered when the sweep first ran, and every test involved was
green at the time. Two causes, both worth knowing about before writing more tests here:

1. **Assertions that matched the wrong element.** The three self-lockout tests matched a static
   warning paragraph rather than the server's refusal, and would have passed with the guards
   deleted. See section 10.7.
2. **Gates that mask each other.** The map endpoint has two 403 gates, and the only role ever tested
   — Field Personnel — failed both, so deleting either changed no outcome. The same shape hid the
   CSV coordinate redaction: no seeded role holds `export_reports` without `view_exact_location`, so
   the redaction branch was never executed by any test.

   The fix was not more assertions on the same roles. It was constructing the in-between states the
   capability model exists to express — a Field person granted `view_aggregate_map` alone, and one
   granted `export_reports` alone — and asserting the behaviour each gate is individually
   responsible for. Those tests are in `users.spec.ts`, which is serial because it mutates global
   staff state.

### Linking an animal to a household captured offline

Worth knowing before touching `apps/web/src/lib/sync/apply.ts`.

Offline, a household has no server id — it gets one when the sync response
arrives, possibly hours later. `pet_draft` originally required
`payload.ownerId`, so an animal captured minutes after its household in the
same visit had nothing to point at: field staff could register a household
offline and **none of its animals**, which is the situation offline mode exists
for. The batching comment in `applyBatch` already claimed a pet could depend on
an owner earlier in the batch; the contract did not allow it to say so.

A `pet_draft` may now carry `ownerClientOperationId` instead — the id of the
`owner_draft` operation that creates the household. The server resolves it
against the operation ledger, which is the same record that makes replays
idempotent, so it works whether that `owner_draft` is earlier in the same batch
or was applied days earlier from a device that has been offline since.

Exactly one of `payload.ownerId` and `ownerClientOperationId` must be present.
Both, or neither, is a 400 from the contract rather than a precedence rule
nobody would remember.

**`household_location` works the same way, with one rule of its own.** The web
action lets Field Personnel record a location only for a household they have
earned exact-location access to by scanning one of its animals. That rule cannot
apply to a household being _registered_ in the field: it has no animals, so
there is nothing to scan, and the person recording the point is standing at the
door having just created the record. So a location attached to a household the
same device created is allowed on that basis; one attached to an existing
household goes through the same gate as the web action. Both halves are
mutation-tested.

Consent is recorded at `capturedAt` — when the household actually agreed, in the
field — not when the queue happened to drain. The coordinates never reach the
audit trail, because `view_audit_log` is a weaker bar than `view_exact_location`
and logging the values would route straight round the gate protecting them.

**The mobile app now has tests, for the two things that can lose someone's
work.** `pnpm --filter @identipet/mobile test` covers the outbox and the
photograph queue against in-memory doubles for AsyncStorage, the filesystem and
the picker.

They assert the rules that were previously enforced only by reading: a capture
is written before any network call; a failure never removes it; a retry carries
the SAME operation id, which is what makes the server able to recognise a
replay; a rejection stops rather than looping forever and hiding its reason; and
a photograph waits for its animal rather than failing. Both "never dropped"
guarantees were checked by breaking them — three tests fail in each file when
the discard is reintroduced.

**The refresh fix had been applied to one layer of two.** `refresh` in
`auth.ts` was corrected to clear the stored session only for a 401 or 403, and
tests were written proving it keeps the refresh token through a 429 or a 500.
`SessionProvider` carried its own copy of the rule — `if (outcome.kind ===
"refused")`, no status check — and went on discarding the in-memory session on
any refusal.

So the worst of both: the refresh token stayed safely on disk, and the person
was sent to the sign-in screen anyway by a rate limit or a single 500 that would
have cleared itself a minute later. The stored session only comes back on an app
restart; what they see meanwhile is a password prompt at somebody's gate. The
suite was green throughout, because it asked the layer that was right.

Both now ask one exported `endsTheSession`. The provider is checked by reading
its source, because the failure is a layer deciding for itself and a behavioural
test would only cover the statuses somebody thought to try.

**A fifth UTC-versus-Manila defect, on the dashboard.** The "Recent scans" list
rendered `new Date(occurredAt).toISOString()`, so a scan taken at half past nine
in the morning read 01:30, and anything scanned before eight was dated
yesterday. The "scans today" figure directly above it is computed from
`pilotDayStartInstant`, so for the first eight hours of every working day the
page contradicted itself: a count saying three, over a list dated yesterday. The
CSV export filename had the same fault, naming a report made at 07:14 on the
seventh `...2026-09-06T2314.csv`.

Both survived the earlier sweep because they render a date-TIME rather than a
date, so a search for date formatting did not match them. `pilotTimestampOf` now
exists beside `pilotDateOf` and both call sites use it; a test asserts they are
reached, which is the half a formatter test can say nothing about.

**The duplicate list could bury the household it was warning about.**
`similarity` reaches 1 for two DIFFERENT strings whenever they share a trigram
set, and the case is not contrived: `similarity('dela cruz', 'dela cruz cruz')`
is exactly 1, and dela Cruz is one of the commonest surnames in the country.

Both implementations ordered on the score alone — `matches.sort(b.score -
a.score)` and `order by score desc, o.id` — while both comments claimed an exact
match "sorts first". On that tie the winner was whichever row came first, or
whichever id sorted lower: arbitrary. So the household with the IDENTICAL name
could be listed below a near miss, in the list staff read most-similar first to
decide whether they are about to register a household twice.

`exact` now leads both orderings, with score breaking ties inside each group.

Worth knowing for anyone trusting that gate: `check-duplicate-parity.mjs` did
not and still cannot see ordering. Against the seeded register every candidate
matches at most one household, so there is nothing to order — measured, not
assumed, by reversing the function's `ORDER BY` and watching it compare clean.
That blind spot is how one defect lived in two implementations that agree with
each other and with nothing else. The gate now says so in its own header, and
ordering is asserted where it can be exercised: `tests/unit/similarity.test.ts`
for the TypeScript, and `duplicates` probes in `schema-invariants.sql` that
insert the pair the tie needs — with the NEAR MISS deliberately holding the
lower id, because the first version of that fixture let the old rule pass by
luck.

**The rule keeping households whole was a convention, not a constraint.**
`archiveOwner` refuses to archive a household that still has registered
animals, and `restorePet` refuses to restore an animal into an archived
household. Both are correct, both were the only thing enforcing it, and the
comment justifying the first said it mirrored `on delete restrict` on
`pets.owner_id` — a constraint that governs DELETE, while archiving is an UPDATE
of `archived_at`, so it never fired.

The state costs what that comment says it costs: an animal findable by SCAN with
no reachable owner record. For a rabies programme that is the one lookup that
must not fail — somebody has been bitten, the collar resolves to the animal, and
there is no household to contact.

`archive_keeps_households_whole` now enforces both directions in the database,
which is this project's own standard for a constraint: it must hold for the
superuser, for a migration, and for a maintenance script run at 2am by somebody
in a hurry. The application checks stay, because they are what turn a
constraint violation into a sentence naming how many animals are in the way.

Two existing suites had to change, and neither was weakened to fit. The
archive-coherence probes in `schema-invariants.sql` were measuring whether a
reason is required and happened to use the household with a live animal; they
now use a childless one. The policy probe in `rls-matrix.sql` archives the
animal before the household and restores in the reverse order — the same
sequence the application enforces — because what it tests is the POLICY, and
the constraint is owned next door.

**A fifth UTC-versus-Manila defect, in the one shape the earlier four fixes
could not reach.** `pets.birth_date` validation, vaccination standing, the map's
date filters and three date displays were all corrected to measure the pilot's
day. `ageInMonths` was a DERIVATION rather than a validation or a display, so
nothing pointed at it, and it went on computing entirely in UTC.

Both consequences were measured before being fixed. An animal born TODAY read
"Unknown" until eight in the morning — registering it had already been fixed
once, so the record saved and then its age refused to resolve. And an animal
turning three months TODAY read as 2 months: three months is the usual threshold
for a first rabies dose, so the screen that answers "is this animal old enough"
answered no on the morning it became yes, and yes after eight, which reads as
somebody mistyping rather than as a defect.

It now compares CALENDAR DATES in the pilot's timezone on both sides, which is
the same correction `isAfterPilotToday` documents. A shape check had to come
with it: the comparison is string-wise, so `2026-9-7` would otherwise sort as a
date and produce a confident wrong number instead of Unknown — and a wrong age
on a rabies record is worse than an absent one, because Unknown prompts somebody
to ask.

**A capture made while the queue was syncing was silently erased**, and this was
the one route none of those tests watched. They all drove the outbox one call at
a time; the loss needed two calls overlapping.

`drain()` read the queue, POSTed it, and wrote that list back when the answer
came. AsyncStorage has no compare-and-swap, so the write replaced whatever had
been captured in between. The item reached durable storage, reported saved, and
then was not in the queue — no error, no retry, nothing to show it had ever
existed. Nobody finds out until somebody returns to the household.

The window is not rare. `useOutbox` drains on reconnect, on return to
foreground, and **every fifteen seconds** for as long as the app is open and
online, and the request itself may run to a fifteen-second timeout on a
municipal connection. So a drain is in flight for a large share of any shift,
while the person holding the phone carries on capturing. The back-off path wrote
the same stale list, which is worse in placement: an area with no signal is
where the failures happen and where the captures happen.

Every read-modify-write on the queue now goes through one serialising `mutate`,
and the drain applies its outcomes to the queue AS IT IS WHEN THE ANSWER
ARRIVES, matching by `clientOperationId` — so anything captured mid-request has
no outcome and is passed over untouched. The lock is deliberately **not** held
across the network: a capture at a doorstep must never wait on a server that may
not answer. That constraint is itself asserted, because wrapping the whole drain
in the lock would satisfy every loss test and make the app worse.

Four tests, and all three failure shapes were reintroduced to check they fail:
the stale write on success, the stale write on back-off, and the whole-drain
lock, which hangs the suite.

**The photograph queue had the same defect through a wider window.**
`drainPhotos` read its list, uploaded every due photograph — one round trip
each, not one request for the batch — and wrote that pre-upload snapshot back
at the end. A backlog draining over a municipal connection holds it for as long
as the uploads take, and `enqueuePhoto` is called from the capture screen the
moment the next animal is photographed, squarely inside it.

Worse in consequence, too. A lost sync operation can in principle be
re-captured from the paperwork; a lost photograph cannot be recovered at all,
because the animal has gone.

The serialiser is now one shared primitive, `src/serial.ts`, rather than a copy
in each queue — it is a concurrency primitive, and two hand-written copies
drift. It has its own tests, because neither queue would notice it starting to
apply changes out of order or wedging itself after a failed write, and a shared
lock that stops working stops both queues at once, on a phone, in the field.

The screens are still uncovered. Nothing in this repository can drive React
Native, and a shallow render asserting that a button exists would be worse than
this stated gap.

**Photographs captured in the field are stripped on the DEVICE, not only on
arrival.** The same `sanitiseImage` the server runs is a pure function in
`@identipet/domain`, so `apps/mobile/src/photos.ts` runs it before the bytes are
written anywhere. Stripping only on arrival would leave the household's
coordinates sitting in the phone's own storage for as long as the queue takes to
drain — hours, with no signal, which is the normal case.

A photograph cannot ride in the sync batch: that batch is JSON, and base64 of a
picture would bloat every retry of every operation queued beside it. Photos
queue separately in `identipet.photoqueue.v1`, keyed to the `pet_draft`
operation they belong to, and upload once that animal has a server id — the same
wait-for-the-record shape the animal itself uses for its household. They drain
in the same pass, immediately after the operations, so a picture never waits a
whole cycle behind its animal.

One coupling to know about: `clearCompleted()` takes a set of operation ids to
keep. A queued photograph reads its animal's server id back out of the sync
queue, so tidying a sent `pet_draft` away before its photograph uploads would
orphan the picture. The queue screen passes `referencedPetOperations()`.

**Never write to a seeded record from a test.** This cost three separate
failures. A location written onto seeded owner `c0000000-…0001` overwrote the
exact coordinates `location.spec.ts` asserts against; and a refusal tested
against that same seeded owner passed only until another spec's scan earned that
Field person entitlement to it. Build your own household with a unique name.

### A production build and a dev server must not share an origin

This cost real time twice, and the symptom is misleading enough to be worth writing down.

A service worker outlives the server that registered it — it is scoped to the origin, not the
build. Serve a production build once on `localhost:3000`, to check something or take a screenshot,
and it installs a worker that caches `/_next/static/` **cache-first**. Point that port back at
`next dev` and the worker is still there, still answering, still handing over the production chunks
it cached.

What you see is a hydration error whose diff shows the **client** holding older markup than the
server — and it survives a server restart and `rm -rf .next`, because neither touches the Cache API.
It looks exactly like a stale build and it is a stale worker.

Cache-first is correct in production, where every `/_next/static/` name carries a content hash, so a
changed asset is a different URL. Turbopack's development chunk names are stable, so the same
strategy pins the first version the browser ever saw.

`ServiceWorkerRegistrar` now **unregisters** any worker and deletes any `identipet-` cache outside
production, rather than merely declining to install one. Declining is not enough when the worker
came from somewhere else. Verified end to end: a production visit leaves `identipet-shell-v1`, and
the next development visit leaves nothing.

The suite no longer contributes to this either, since it builds and serves on 3200.

### What the software actually costs, before the network

The three latency targets in the brief are stated against the pilot network, and no representative
network is available here. That is still true. What **is** now measured is the floor — the part of
each budget the software spends before a packet leaves the machine.

Measured on localhost against the in-memory store, p95:

| Path                                        | Measured   | Brief's target                             |
| ------------------------------------------- | ---------- | ------------------------------------------ |
| Tag resolution, API                         | **~15 ms** | < 2000 ms end to end, on the pilot network |
| Owner search, including duplicate detection | ~66 ms     | —                                          |
| Screen render (DOMContentLoaded)            | 86–102 ms  | —                                          |

So essentially the whole two-second budget is available to the radio. That is the useful finding,
and it is the only performance claim this project can honestly make.

`performance.spec.ts` keeps it honest going forward. Its budgets sit roughly an order of magnitude
above today's numbers, deliberately: the point is to catch a change that turns a 15 ms resolve into
a 900 ms one — which still looks instant on a laptop and does not on a phone in Bugo — not to
police millisecond drift. A tight budget on a machine running a production build, a dev server and
thirty browsers is a flake generator, and a flaky performance test gets deleted.

Owner search is the one to watch: duplicate detection compares trigrams against every household on
that path. Fine at pilot scale, and the obvious candidate to go quadratic later, which is why it
has a number attached to it now rather than after someone notices.

**The whole mutation harness was run, and three of fifty-six guards SURVIVED.** All three were
tests written the same day, and each failed for a different reason worth carrying forward:

1. **`sync-db-location-audited`** — deleting the audit write entirely left the test green, because
   it asserted "there is an entry saying `synced from a device`" and the trail is append-only in a
   suite that never resets. Every previous run satisfied it. Audit entries now carry
   `data-entity-id`, and the test keys on the household it just created.
2. **`grant-expiry-stored-as-instant`** — the two readings of a dated expiry are sixteen hours apart,
   so "is this grant in force" can only tell them apart for sixteen hours out of twenty-four. The
   run happened at 00:38 in Cagayan de Oro, when UTC was still the previous day and a grant dated
   today was in the future under both readings. **No choice of date fixes that**, because liveness is
   one comparison against a moving clock — so the mutation now targets `grantExpiryInstant`, covered
   by unit tests that inject their own clock, and the integration test says in its own docstring what
   it can and cannot notice.
3. **`duplicate-rule-excludes-middle-name`** — the mutation inserted eight characters into a
   seventeen-character name, which leaves the trigram score at 0.68 against a threshold of 0.45. The
   warning appeared either way. The test now uses short names either side of a long middle name,
   measured at 0.36 rather than guessed.

The other fifty-three killed. Read the pattern rather than the three fixes: **two of the three
passed on residue or on a clock, not on behaviour**, and both are hazards this suite creates for
itself — records are deliberately left behind, and the machine's timezone happens to match the
pilot's. A green mutation run is the only thing that finds either.

**This machine cannot see a timezone defect, and that is why two of them lasted.** The development
machine this was written on is set to UTC+8 — the same offset as Cagayan de Oro. So every rule that
asked "the server's local day" produced the right answer here and the wrong one on any UTC host,
which is what a container is. Read that as a standing hazard rather than a footnote: a timezone
defect in this project is invisible where it is written and appears where it runs.

It was caught only because a mutation SURVIVED. `pilotDayStartInstant` was covered by tests that
asserted a hardcoded instant, and the broken implementation returned that same instant on a UTC+8
host — so the tests passed with the guard deliberately broken and the mutation checker was the only
thing that said so. The tests now move `process.env.TZ` and assert the answer is the same from UTC
and from New York, because the property that matters is independence from the host's clock and the
only way to assert it is to change the host's clock.

**A correction that did not say it was one.** `correctedFromId` links a replacement vaccination back to the
record it superseded, and drives the "Correction" badge. Dropping it left the whole suite green: the two
rows become unrelated — a new entry beside a record that was mysteriously archived — and nothing shows a
correction happened rather than a record having been quietly retired. That difference is the whole of
"audited correction rather than deletion". The existing test asserted the superseded row thoroughly and
never looked at the replacement.

**A new scan outcome would have shipped to the field app as a blank screen.** `ScanScreen`'s switch had no
exhaustiveness anchor, so adding a variant to `ScanResolution` compiled cleanly on the handset while
failing in two places on the web app, where `Record<ScanResult, string>` maps force it. An officer
scanning a collar at a gate would have seen nothing at all — no banner, no error, an empty result.
Measured in both directions: with the guard, `tsc` fails at the `never` assignment; without it, a seventh
variant compiles silently. It renders a plain "this app needs updating" banner at run time rather than
throwing, because a field app crashing at a doorstep is worse than one admitting it is behind — and that
branch is only reachable when the server is ahead of the handset, which is exactly when somebody is
standing outside with an animal.

**The field app could not display the one outcome the rate limiter was added to produce.** The scan
endpoint answers a rate limit with HTTP 429 and a real body — `{ result: "rate_limited",
retryAfterSeconds }` — and `ScanScreen` carries a purpose-built case rendering "Wait N seconds and try
again". Nothing could reach it: `api.ts` put the 429 in the server-error branch, so it arrived as "Server
error — The server responded with 429", telling somebody at a doorstep the register was down for a
self-inflicted condition that resolves itself and arrives with a `Retry-After` saying exactly when. This
file already records `rate_limited` having been "modelled in five places and producible by nothing"; this
was the mirror image — produced by the server and unreachable in the client.

**A rate limit signed the field worker out for good.** `refresh()` in the field app cleared the stored
session on ANY non-2xx — so a 429, a 501, or a single 500 deleted the session and the refresh token with
it, for a reason that had nothing to do with the credential and would have fixed itself. 429 is the
sharpest: the rate limiter goes out of its way not to punish correct use, precisely so somebody signing in
and out through a shift on a shared field phone is not locked out at a doorstep — and this turned that
into signed out permanently, with the way back a password they may not have. Only 401 and 403 clear it
now. `refresh()` had no test at all.

**A failed lock threw away a correctly written tag.** In the field app, `makeReadOnly` throwing fell
through to the write path's catch, which reports "the tag could not be written" — about a payload that
had just been written AND read back. The field worker retried, the tag now had data, and the next answer
was "that tag already carries data, use a blank tag". So a correctly written collar was binned as another
animal's, and the second tag they reached for was refused by the register, because this pet already has a
live one — leaving somebody stuck at a doorstep. A lock failure now reports written-but-unlocked, and a
tag already carrying THIS payload is recognised as done rather than occupied, which makes the whole write
sequence safe to repeat. The write path had no test at all: the NFC mock stubbed the manager as `{}`.

**Every capability check in a Server Action was tested only at the button.** Not one rule — four.
Inverting the check inside `updateOwner`, `updatePet`, the vaccination guard and the tag guard, so each
action admits exactly the people it exists to refuse, left EVERY mutant alive through the whole suite.
The reason was the same each time: the tests describe the screen — no Edit link, no vaccination form, no
Issue-a-tag button — and none of them submits anything, so none describes a caller who did not get the
screen. A Server Action is a public POST endpoint. `tests/unit/action-authorization.test.ts` now drives
all of them directly, asserting the absent WRITE rather than the message, and covering the caller with no
session at all.

**The verified-record rule was enforced, and only tested at the button.** Three end-to-end tests cover
verified records — field personnel get no Edit link, cannot open the form, veterinary staff can — and all
three describe the UI. None submits anything. Inverting the capability check inside `updateOwner` and
`updatePet`, so the action admits exactly the people it exists to refuse, left both mutants alive through
the whole suite. A Server Action is a public POST endpoint and an absent link stops nobody who does not
need the link; the brief says it directly — _do not authorize only by hiding UI controls_. The actions are
now driven directly, including the caller with no session at all, and the refusal is asserted as an absent
WRITE rather than as a message.

**Registrations made before eight in the morning were filed under the previous day.** The map's
"registered from / to" filters sliced ten characters off a UTC timestamp, which gives the UTC date, so a
household registered at 02:00 local counted as the day before. A planner asking for "registered from the
6th" silently lost every registration made in the first eight hours of it — the map simply drew fewer
pins. Early field work and an overnight outbox drain both land in that window. The same slice was
displaying archive, tag-issue and device dates a day early for those eight hours. All of it now goes
through `pilotDateWithin` / `pilotDateOf`. FOURTH instance of this mistake.

**Vaccination standing changed category at eight in the morning.** `vaccinationStanding` compared UTC
midnight of the due date against `Date.now()`, so how many days remained depended on the time of day —
and the pilot is UTC+8. A dose due TODAY read "Due soon" until 08:00 Manila and "Overdue" for the rest
of it: the same animal, the same day, changing category mid-morning with nothing having happened. It was
also wrong in the same direction all day, since a dose due today has not been missed — overdue starts the
day after. Which of those two words appears decides whether an animal joins the chase-now list or the
follow-up-later one, and in a rabies programme that gap is measured in weeks of exposure. It now compares
calendar dates in the pilot's day. This was the THIRD instance of the same UTC-versus-Manila mistake, and
the boundary had no test at all — every existing case sat weeks from the edge.

**"Scans today" counted the wrong day.** The dashboard computed its boundary as
`new Date(); setHours(0, 0, 0, 0)` — midnight wherever the process thought it was. On a UTC
container that is eight in the morning in Cagayan de Oro, so the figure started at eight and missed
the early round; before eight it reached back past the whole of yesterday's working day and counted
that instead. Both backends now ask `pilotDayStartInstant`, so the fixtures store and PostgreSQL
cannot report different numbers for the same scans.

**For eight hours a day, a clinic could not record a dose it had just given.** Cagayan de Oro is
UTC+8; PostgREST, the container and every test runner are UTC. `vaccination_records.date_administered`
was constrained `<= current_date` and the matching Zod rule compared midnight UTC of the entered date
against `Date.now()`, so from local midnight until eight in the morning — 16:00 to 23:59 UTC the day
before — today had not happened yet as far as the server was concerned. A dose given this morning was
refused with "Date administered must be a real date that is not in the future", which is not
something a person can argue with or would think to report as a timezone bug. `pets.birth_date` had
the same rule and the same eight-hour hole: an animal born this morning could not be registered
until eight o'clock.

Nothing could catch it, and the reason is worth carrying forward: the two answers agree for the
other sixteen hours, so the suite is green whenever it happens to run and would go red only on a run
started before eight — where it would have read as a flake. Migration 017 measures the day with
`at time zone 'Asia/Manila'`, `packages/domain/src/pilot-time.ts` does the same in TypeScript with a
fixed +08:00 (Hermes may carry no timezone data, and the Philippines has had no daylight saving
since 1978), and both take an injectable clock so the tests can STAND inside the eight-hour window
rather than ask what time it is. Six schema invariants cover it, one of them structural — the
behavioural pair passes either way outside the window, so the probe that actually holds the fix in
place is the one asserting the constraint names the zone, and it was confirmed failing with the
constraint reverted to `current_date` in the running database.

**A blank middle name made a household unfindable by its own name.** `full_name` is a generated
column and the schema calls it the one canonical target for search and duplicate detection. Its
expression reads a NULL middle name correctly and a BLANK one badly: `coalesce(btrim('') || ' ', '')`
yields a bare space, so `('Ana', '', 'Reyes')` stores `'Ana  Reyes'` and the outer `btrim` cannot
reach the middle. `listOwners` searches `full_name ilike '%Ana Reyes%'`, which does not match it, so
a clerk looking for a household they registered is told it does not exist. The fixture store builds
the name with `filter(Boolean)` and produces the single-spaced version, so it is also a place the
two backends disagree.

No path in the application can currently write one — `optionalText` turns an empty string into NULL
before any write and the sync RPC wraps the field in `nullif` — but the database accepted it, and a
direct insert, an import or a second write path would not have announced it. Migration 016 makes it
unreachable with a CHECK rather than by rebuilding the generated column and its trigram index, which
is the same outcome for every row the database will accept and is reversible. Six schema invariants
cover it in both directions, including the two names it must produce, and they were confirmed
failing with the constraint dropped from the running database. `check:db` is now 49/35/47.

**The register was capped at a thousand households and said nothing.** PostgREST caps every
response at `max_rows`, which `supabase/config.toml` sets to 1000, and reports it only in a
`Content-Range` header nothing was reading. Reproduced rather than inferred: a thousand rows added
to the seeded database made `GET /owners` answer `Content-Range: 0-999/1059` — a thousand of one
thousand and fifty-nine — with nothing in the payload to say so, and the application would have
rendered that as the register.

Three things make it worse than a short page. The CSV exports are built from these lists, so a
report the office acts on would quietly omit records. `findPossibleDuplicateOwners` ranks the whole
list in TypeScript, so past the cap the duplicate warning stops seeing most of the register and
stops warning — the exact failure it exists to prevent. And the truncation follows the sort, so it
is never a random sample: it is always the same end of the alphabet that vanishes.

The cap applies to FUNCTIONS as well as tables, so the two bulk-point RPCs were truncated the same
way: `household_points_for_export` — which backs the CSV of exact household coordinates — came back
1000 of 1128, and `households_in_bounds` would drop pins off a map somebody plans vaccination rounds
from. Both now check completeness too, and deliberately not inside their `if (error)` branch: that
branch fails CLOSED on purpose, because a transient fault must render as no pins rather than as pins
nobody checked, and answering "there are more households here than one response can carry" with an
empty map is the more misleading of the two.

**The two RPC call sites are verified by observation, not by an automated test.** Both were watched
firing with real numbers against a database with eleven hundred extra households on it — `1000 of
1128` for the export, `1000 of 1165` for `listOwners` — and those rows were then deleted. Covering
them automatically would mean a suite that builds a thousand-row register on every run, and the
rule they call is unit-tested and mutation-covered on its own. This is the same kind of gap as the
NFC hardware checklist: named rather than papered over.

`listOwners`, `listPets` and `listActiveTags` now ask for an exact count and REFUSE a short list
rather than under-report it, on the same reasoning as `orThrow` — an error a person can act on
beats a page that looks right and is not, and nobody files a bug about households they cannot see.
The cap is deliberately not raised: that moves the cliff and gives up the protection against an
unbounded query. **Real pagination is the fix and it is not built** — this turns a silent wrong
answer into a loud one, which is the honest interim, and it belongs on the list of things the pilot
needs before the register grows. The rule lives in `lib/data/completeness.ts` rather than beside the
query because `repository.supabase.ts` is `server-only` and nothing in it can be reached from a unit
test; it is covered by `tests/unit/completeness.test.ts` and by the `truncated-list-refused`
mutation. The fix was also watched firing against the real thousand-row register before those rows
were removed.

**A search for a per cent sign returned the whole register.** `repository.supabase.ts` says the two
backends "have to agree about what a search RETURNS", and gives that as its reason for matching
substrings with `ilike` rather than reaching for full-text search. They did not agree. `%` and `_`
are LIKE wildcards, so wrapping a raw term in `%…%` handed the user's own text to the pattern matcher
as syntax: typing a single per cent sign into the search box listed every household — 54 of 54
against the seeded database — where the fixture store, which searches with `includes()`, returns
none. `_` was the quieter half, matching exactly one character, so `a_b` found "Carmela B." and
produced a plausible wrong answer rather than an obvious one. The fixtures suite cannot see any of
it: there is no pattern matcher behind it, so both are ordinary characters there and always were.
The term is now escaped — backslash first, or the backslashes added in front of `%` and `_` would
themselves be doubled — and `e2e-db/search.db.spec.ts` covers it, with the two defect-reproducing
tests confirmed failing against the code as it stood. Registered as `search-escapes-wildcards`.

**Soft archive now has end-to-end coverage against PostgreSQL.** "Use soft archive/deactivate and
audited corrections rather than hard deletion" is one of the brief's rules, and the schema takes it
literally — there is no DELETE policy anywhere on `owners` or `pets`. The SQL suites proved the
constraints and the fixtures suite proved the screens; what neither covered was the chain that
crosses both, where every link is decided by the database: archive an animal, its live tag is
revoked, and the tag stops resolving to it.

The covering test asserts `inactive` and not merely "no longer known", and the distinction is the
whole point. A tag left ACTIVE on an archived animal answers `unknown`, because `resolve_scan`
refuses to name a withdrawn record — so a test that only checked "not known" would pass with the
deactivation deleted, protected by the archived-record branch rather than by the thing it claims to
cover. Verified by breaking it: looking the tag up against a household that carries none makes the
archive find nothing to revoke, and the test fails. That is now `archive-revokes-tag` in the
manifest, so it stays covered.

**The mutation manifest could rot silently, and `pnpm verify` now says so.** Every entry in
`scripts/mutations.json` is a string match against a source file. Rename a function, reword a
condition, reformat a line, and the entry stops matching — the guard it names is then untested and
nothing announces it. The full mutation check would catch it, but that takes a build and a test run
per entry and is therefore run rarely, so between runs the manifest can go stale and a stale
manifest looks exactly like a clean one. `node scripts/mutation-check.mjs --manifest` applies every
edit in memory, writes nothing, runs nothing, and finishes in under a second; it is now
`pnpm check:mutations` inside `verify`. It says only that the manifest points at real code — KILLED
is still the full check's word — and its self-test hands it an entry naming a string no file
contains and fails if that is reported as matching. Verified against a real move as well: rewording
`hashTagToken` to assign before returning made exactly one entry go red and name it.

**A clean clone on Windows failed `pnpm verify` on the first command.** There was no
`.gitattributes`, and the default Windows Git install sets `core.autocrlf=true`, so checkout writes
CRLF into the working tree while Prettier's `endOfLine` defaults to `lf` — which this repository
does not override. Every file git had just written would have failed `format:check`, which is the
first step of the first gate HANDOFF tells a new reader to run, for a reason that has nothing to do
with anything they did. It surfaced the way it would have surfaced for them: restoring one file with
`git checkout --` made that file, and only that file, fail formatting. `* text=auto eol=lf` fixes it
for every platform without changing a byte of content.

**The scan window was a number written twice with nothing comparing them.**
`view_exact_location` is held outright by administrators and veterinary staff and EARNED per
household by field personnel through a recent scan of one of that household's animals — and how
recent is a privacy decision, since the difference between "the household whose dog is in front of
me" and "a browsable directory of where everyone in the city lives" is the whole design.
`location_scan_window()` says 60 minutes; `LOCATION_SCAN_WINDOW_MS` says 60 minutes and comments
only "Mirrors location_scan_window()". Nothing checked it. Shortening the SQL window for privacy
would have left the fixture-backed suite passing against the old number with nothing anywhere going
red. `check:db`'s capability parity now compares the two values as well as the matrix, and was
verified by shortening the SQL window to 15 minutes in the running database and watching it fail
before being restored.

**The scan rule is written twice, and now something exercises both copies.**
`packages/domain/src/scan-contract.ts` says of its own four branches that "a rule written once in
TypeScript and once in PL/pgSQL is a rule that drifts — silently, because no single test exercises
both", and then states the position that left: "the SQL is the version that runs in the pilot; this
is the version that is tested." `pnpm check:scan-parity` is that single test. It builds all nine
states a scan can find — no tag, and each of the four tag statuses against a live animal and an
archived one — in a transaction that rolls back, calls `resolve_scan` as seeded staff, and compares
the answer with `resolveScanOutcome` for the same inputs. The two agree today; the point is that
they will keep being asked. Its self-test runs a rule that names archived animals and fails if that
does NOT disagree. It does not compare the `unauthorized` branch, which the SQL settles before it
looks at a tag and the TypeScript settles before it calls the rule at all — comparing those would
be comparing two functions that were never meant to answer the same question.

Writing it also settled a question the comments left open: a RETIRED tag on an ARCHIVED animal
answers `inactive` and records the pet id, which reads at first like the disclosure the
archived-animal branch exists to prevent. It is not. `inactive` names the animal only in the
OUTCOME — the value `scan_events` stores and `can_view_exact_location` keys on — while the response
the scanner receives carries a sentence about the tag and no animal. What the archived branch
protects is the `known` reply, which returns the animal in full. That is now written down in the
contract rather than left to be reconstructed from the order of two `if`s.

**And the trigram implementation it ranks by was wrong, in a way specific to this city.**
`packages/domain/src/similarity.ts` says of itself that it "deliberately reproduces pg_trgm's
algorithm rather than inventing a comparable one", because a merely similar mirror "would change
which households get flagged on the day the query moves into SQL". Nothing had ever checked that.
Its word split was `/[^a-z0-9]+/i`, which treats every letter outside ASCII as a word BOUNDARY,
while pg_trgm asks the database's locale — so `ñ` is a letter to PostgreSQL and a separator here,
and `peña` became the two words `pe` and `a`. Peña, Muñoz, Nuñez, Ibañez and Niño are ordinary
surnames in Cagayan de Oro. Scoring 2,485 realistic name pairs in both implementations found 97
disagreements, including `similarity('Nuñez', 'Nu ez')` at 1.0 here and 0.333 in PostgreSQL —
opposite sides of `DUPLICATE_NAME_THRESHOLD`, so one flags a duplicate and the other does not. The
split is now Unicode-aware and `pnpm check:trigram-parity` runs inside `check:db`, with a self-test
that scores the corpus using the historical ASCII-only split and fails if that does NOT disagree.

### Keyboard operation

axe cannot see any of this. It checks the markup an element has, not whether a person can reach it,
get past it, or tell where they are — and those are the failures that stop someone working. This
handoff said for most of the project's life that keyboard order and focus management had not been
checked. `keyboard.spec.ts` checks them.

- The skip link is the FIRST tab stop and actually lands in `main`. One reached after the
  navigation has already failed at its only job.
- Every visible, enabled control on eight routes is tabbable. This catches a control built from a
  div with a click handler, or one given `tabindex="-1"` to tidy the tab order — reachable by mouse
  and by nothing else.
- Tabbing thirty times through the registration form never stops moving. A keyboard trap is the
  worst defect there is: someone who cannot use a mouse has no way out of the page.
- The mobile overflow menu opens and can be left by keyboard.
- A focused control draws a visible ring. Removing an outline without replacing it is the most
  common regression in a restyle, and it is invisible to everyone using a mouse — including whoever
  made the change.

Two of these were checked by breaking them: removing the `:focus-visible` outline fails the ring
test, and putting `tabindex="-1"` on `ButtonLink` fails four route tests.

Still unchecked by a person: screen-reader phrasing, and whether an error message actually helps.

### One spec runs against the DEV server, and has to

`hydration.spec.ts` is the only spec that does not use the production build, and the reason is
that **a production build cannot see the defect it looks for.**

React patches a hydration mismatch silently in production: it discards the server's markup for that
subtree and re-renders on the client, with no console error. In development it reports the same
mismatch loudly, with a diff.

This was verified rather than assumed. A deliberate mismatch — a client component rendering
`typeof window === "undefined"` — was planted and the production route sweep **passed**. The same
mismatch fails all 12 hydration tests.

It runs as its own Playwright project against a second `next dev` server on port **3100**, so it
does not fight the production build on 3000. Every other project ignores it.

The cost of a mismatch is not cosmetic: the subtree is thrown away and rebuilt, so content
flickers, focus and scroll position can be lost, and whatever the server computed is discarded. The
scan panel uses `useSyncExternalStore` specifically to avoid one — Web NFC availability is a fact
about the device the server cannot know — and nothing guarded that choice until this existed.

### Shared state between specs

The store is a single in-memory object shared by every parallel worker **and** both device
projects. A test that grants a capability changes what every other spec sees while it runs.

That is not theoretical. Granting `view_aggregate_map` to Jonas Delacruz made `api-map.spec.ts` fail
on the Pixel profile while passing on desktop, because the map endpoint legitimately answered
differently for a Field person who now held the capability. Two older tests had the same latent
problem — one granted `export_reports` to Dr. Santos while `reports.spec.ts` asserts veterinary
staff receive 403 from that exact endpoint.

The fix is a seeded profile nobody else asserts about: **Lorna Vergara**, a second Field Personnel,
reachable only through the `identipet_dev_profile` cookie (the role switcher still resolves Field
Personnel to Jonas). Grant and revoke against her.

**If you write a test that mutates a profile's capabilities, target Lorna.** Serialising around the
problem does not work — `test.describe.configure({ mode: "serial" })` orders tests within a file,
not across files or projects.

### The other way a test stops meaning anything

Mutation testing proves a guard is covered. It says nothing about an assertion
that was never pointed at anything real in the first place.

`expect(body).not.toContain("Mabini Street")` reads as a privacy guarantee. It
stopped being one the moment the fixtures stopped saying "Mabini Street" — the
assertion still passed, forever, while proving that a string absent from the
whole codebase was absent from one response. Nothing failed. Nothing could have.

`pnpm check:assertions` looks for that shape across every spec. For each
`not.toContain("literal")` it asks whether the literal appears anywhere other
than the assertion itself — in application source, or elsewhere in the same spec
(which covers a value the test creates at runtime). An attribute assertion is
grounded on both halves separately, since `data-registration-status="verified"`
is assembled at render time and never written out whole.

It reports what it could **not** check — regexes and interpolated strings —
rather than skipping them quietly, because a clean run that silently ignored a
third of the assertions would mean less than it appears to.

Four literals are allowlisted as legitimately absent, each with a reason. Three
are secret names that must never reach browser-delivered JavaScript, and one is
the `text/html` content type that would mean the MapLibre worker is a silent 404.
Those are regression guards against a value the system must never produce, which
is the opposite case and a real one.

Re-run the sweep after touching any of these paths:

```powershell
node apps\web\scripts\mutation-check.mjs
```

### A guard that could not be checked looked the same as one that was

The mutation checker could only run Playwright. Any guard whose real coverage
lived in a unit test was therefore not mutation-testable at all — and nothing
said so, because "no entry" and "entry that passes" are indistinguishable from
the outside.

This surfaced while covering the focus behaviour above, and it produced two
useful failures in a row:

1. The end-to-end test for "the summary must not reclaim focus on every render"
   **could not fail**. The form's fields are uncontrolled, so typing a
   correction re-renders nothing, and the mutation that makes the effect run
   every render passed straight through it. It was deleted rather than kept as
   a green tick proving nothing — the same standard `pnpm check:assertions`
   applies everywhere else.
2. The first implementation tracked the previously-shown message in a ref
   _as well as_ listing it in the effect's dependency array. Mutation testing
   showed removing that ref changed no behaviour: the deps array had already
   prevented the re-run. The ref was deleted. A guard that cannot fail is a
   guard that misleads the next reader about where the safety actually comes
   from.

The checker now runs `vitest` for a `spec` ending in `.test.ts`/`.test.tsx`
and Playwright otherwise, with the same three verdicts and the same insistence
that tests actually ran before a result is trusted — Vitest has no `--list`, so
the count comes from its summary line and a `-t` filter matching nothing is
VACUOUS rather than a pass.

### A name check is not a secret check

The brief's rule is that no service-role key or secret may reach the client
bundle. There was a test for it, and for most of this project's life it was
counted as covering that rule. It did not.

It loaded `/`, gathered the JavaScript that page happened to fetch, and asserted
three variable names were absent: `SUPABASE_SERVICE_ROLE_KEY`, `service_role`,
`SUPABASE_DB_URL`. Two holes, and the second is the serious one.

Next code-splits per route, so a secret compiled into the chunk for `/map` or
`/reports` was never downloaded by a visit to `/` and never entered the
haystack. But more importantly, a name is not a value. A Supabase service key
is a JWT — its `"role":"service_role"` claim is base64 inside the middle
segment, so the characters `service_role` do not appear anywhere in the file.

This was demonstrated rather than argued. A real service_role JWT was put on a
`NEXT_PUBLIC_ANALYTICS_KEY` variable and referenced from a component in the root
layout, so the bundler inlined it into a chunk **every page loads**. The key
shipped to every browser. All three assertions passed:

```
poisoned chunk: 3hibkyad6i8wx.js
  E2E finds nothing for: SUPABASE_SERVICE_ROLE_KEY
  E2E finds nothing for: service_role
  E2E finds nothing for: SUPABASE_DB_URL
```

`pnpm check:bundle` (`apps/web/scripts/check-bundle-secrets.mjs`) is what
enforces the constraint now. It walks all 31 emitted assets in `.next/static`
rather than what one page fetched, source maps included — a secret stripped
from a chunk can still sit in the `.map` beside it. It decodes JWT payloads
instead of searching for the word. It matches Postgres URLs carrying passwords
and `sb_secret_` keys while deliberately leaving `anon` JWTs and
`sb_publishable_` keys alone, since those are meant to ship. And it matches the
VALUES of secret-shaped variables in the environment, which is the only rule
that can catch a key inlined under an innocent name.

Eight self-test cases prove each rule fires and each stays quiet. The value rule
is the one to watch on handover: it can only match secrets that are actually in
the environment, so the script reports when there were none rather than
returning a clean bill of health it did not earn.

The E2E test was kept, broadened to the privileged routes, and its docstring now
states plainly what it cannot prove. It covers the wire; the script covers the
build.

### The schema and the application disagreed, and nothing could tell

`public.sync_entity` declared `location_capture`. `syncEntitySchema` accepted
`household_location`. Same concept, two spellings, written months apart in two
languages — and at the time this was written **the SQL had never executed**, so nothing in the project
was capable of noticing.

The consequence was not cosmetic. The mobile outbox queues offline household
locations under the TypeScript name. On the day the database is attached, every
one of those queued operations is refused by the enum, and the offline location
capture flow — one of the features the pilot exists to test — fails at exactly
the moment it first matters. It would have looked like a sync bug introduced by
the migration rather than a naming mismatch present since the schema was
written.

`location_capture` was referenced once, in the enum declaration, by no policy
and no function. `household_location` appears thirteen times across the
outbox, the sync apply path, the repository, the reports route and the
contract. The SQL was the outlier and moved.

`tests/unit/enum-parity.test.ts` now parses every `create type ... as enum` in
the migrations and every union in `packages/domain/src`, and compares them in
BOTH directions — a value only in SQL is a row the application cannot
represent, a value only in TypeScript is a write the database will refuse.
Verified by reverting the SQL to `location_capture`, which fails it.

Two escape hatches, both guarded:

- `SQL_ONLY` allows a value the database knows and the application
  deliberately does not. `sync_entity.scan_event` is the only entry: offline
  scans are recorded as telemetry on reconnect rather than replayed as
  operations. A further test asserts every entry names a value that still
  exists and carries a real reason, so a parity failure cannot be resolved by
  quietly adding the offending value to the allowlist.
- `NO_TS_COUNTERPART` lists SQL enums with no named union. `scan_source` is
  modelled inline on `ScanEvent`, and is checked against that inline union
  rather than skipped.

The suite also asserts it parsed something. A migration format change that made
both parsers return nothing would otherwise turn every case green.

### The mutation checker had the defect it exists to find

Mutation testing is this project's answer to "is that assertion real". It ran
23 guards and reported every one KILLED. Two of those reports were worth
nothing, and the reason generalises.

**A stale entry read as a result.** Each entry names the spec and, usually, a
`-g` test title to select. `proxy-excludes-api` named a test that had been
renamed out of existence. Playwright matched nothing, ran nothing, exited
cleanly — and the checker read a clean exit as SURVIVED, "tests passed with the
guard broken". Nothing had passed, because nothing had run. Had the exit code
gone the other way it would have reported KILLED and certified a guard that no
test was watching.

**Every multi-word selection was being shell-split.** The runner used
`execFileSync(..., { shell: true })`, which joins its arguments with spaces and
hands the string to a shell that re-splits it. A grep of
`no API route answers a caller with no credential` therefore arrived as
`-g no` followed by `API`, `route`, `answers` and the rest as FILE filters.
Fourteen of the fifteen grep-carrying entries were multi-word, so nearly every
one ran a selection other than the one it named.

Most still reported KILLED, which is exactly why it survived review: a wrong
selection that happens to include a failing test is indistinguishable from a
right one. The verdicts were mostly correct by luck rather than by construction.

Both are fixed. The grep is quoted, and the selection is counted with
`--list` before the result is trusted — an empty selection is now its own
verdict, VACUOUS, which fails the gate and says the entry is stale rather than
implying the guard is uncovered by a test that ran. All 23 guards were then
re-run against the selections they actually name, and all 23 are KILLED.

The lesson is the recurring one, applied one level up: **the tool that checks
whether your tests can fail is itself a test, and needs the same scepticism.**

### A third way: the suite testing a build that is not the one you changed

Both sections above assume the tests ran against the code in front of you. That
assumption had a hole in it, and it was worth more than either.

The Playwright production project runs `pnpm build && pnpm start --port 3200`,
and it carried `reuseExistingServer: !process.env.CI`. Reuse looks like a free
speed-up. What it actually does is skip the **build half of that command** when
something is already listening on the port — so the suite exercises whatever
that process was started from. Edit application code, re-run, and all 462 tests
pass against the previous build. Green, fast, and meaningless.

This was not found by reasoning about the config. It was found by being bitten:
a `pnpm start` was already holding 3200 when a fresh `pnpm build` replaced
`.next` underneath it. The old process kept answering, serving HTML that
referenced chunks no longer on disk — so every stylesheet and font returned
**HTTP 500 while the page itself still returned 200**. Measured through a
browser, the application appeared to render in Times New Roman with no CSS at
all. The obvious reading was that the fonts were broken. The actual fault was
that the thing being measured was a corpse.

Two things follow, and both are now in place:

- `reuseExistingServer` is `false` for the production project. An occupied port
  is a loud startup failure instead of a silent substitution. Port 3200 belongs
  to the suite; anything wanting a server to inspect by hand takes another port.
- The dev server for the hydration project still reuses, and should. It
  recompiles from source on every request, so it cannot serve a stale build.

The general shape is worth carrying: **a passing test proves nothing until you
know what it ran against.** Mutation testing checks the assertion, the assertion
sweep checks the literal, and neither of them can see a harness pointed at the
wrong binary.

**This does not cover the database.** Every guard above is application-level. RLS is the layer that
actually protects the data. It now executes and is verified separately by `pnpm check:db` — see section 10.1, and note that running it found a real hole.

---

## 10. Known limitations

**Read this section as the caveat on everything above.**

### 10.1 The database has now run, and running it found a hole

**This section previously said the database had never been executed and that
this was the largest risk in the project. That is no longer true, and what
happened when it finally ran is the reason the section is worth reading.**

Docker's engine started once, and every migration in `supabase/migrations/`
was applied against a real PostgreSQL. There are twenty-one of them now — the
four that existed when this section was written, plus the pilot-area and
vaccine seeds, the sync RPC, the bulk point functions, photo storage, the scan
resolver, the definer execute grants, the location write entitlement fix, and
the three that stamp who did what. What the database actually
contains, verified by querying the catalogue rather than by reading the DDL:

- 13 tables, RLS **enabled** on every one, and `force row level security` on
  the four holding PII — owners, pets, nfc_tags, vaccination_records.
- 27 policies, matching the 27 `create policy` statements in migration 004.
- PostGIS 3.3.7, and `household_location` as a real
  `geography(Point,4326)` with its GiST index.
- All 14 functions, each with the volatility its comment claims — including
  `get_household_location` as `VOLATILE`, which is what lets it record that
  coordinates were viewed.

#### The hole

```sql
revoke select (household_location, location_accuracy_m)
  on public.owners from authenticated;
```

That statement did **nothing**. In PostgreSQL a table-level `SELECT` grant
subsumes column-level ones, so revoking a column privilege while the table
privilege stands removes nothing at all — and Supabase's default privileges
grant ALL on every new table in `public` to `authenticated`, so the table
grant was always there.

Measured, not reasoned about. A `field_personnel` account with
`has_capability('view_exact_location')` = false, for whom
`get_household_location()` correctly returned zero rows, ran:

```sql
select household_location from public.owners;
```

and received `124.6412, 8.4761` — a household's exact point. **The capability
gate was bypassable by anyone able to issue a query, and the bypass left no
audit record**, because the logging lives inside the function being sidestepped.

The fix drops the table-level grant and grants back exactly the permitted
columns, generated from the catalogue rather than typed as a 22-name list. The
migration then asks the catalogue whether the two protected columns are still
selectable and **aborts if they are**: the defect was a statement that looked
right and did nothing, so the replacement proves its own effect.

#### Why the static lint did not catch it

`pnpm check:sql` had a rule for exactly this, and it passed. It verified that
the revoke statement was **present**. It was present. Presence is not effect,
and no static lint can tell the difference — which is the whole argument for
executing the SQL.

That rule is now rewritten to insist on the shape that works, and it says
plainly that it cannot prove the outcome. Its violation fixture is the real
historical defect.

#### What is proven now

```powershell
pnpm check:db
```

Two suites, against the running database:

- **`supabase/tests/rls-matrix.sql`** — 49 probes across `anon`, the three
  staff roles and a deactivated account. It separates the two kinds of refusal,
  which are not interchangeable: a row a policy hides returns zero rows and
  raises nothing, while a forbidden write or a revoked column raises 42501. A
  test that only looked for an error would have passed while reading
  everything. The field-personnel entitlement is covered in both directions —
  granted by a scan, expired after the 60-minute window, not extended to a
  household that was not scanned, and not granted at all by a scan that failed
  to resolve. Testing only the refusal would have left the grant unproven, and
  a policy that refused everyone would have passed.
- **`supabase/tests/schema-invariants.sql`** — 23 probes over the constraints,
  triggers and partial indexes. One live tag per pet including the `issued`
  state, with the retired tag still on file; a plaintext tag payload refused as
  a hash; the audit trail refusing both UPDATE and DELETE; `version` refusing
  to be written backwards; coordinates refused without a recorded source or
  consent. These run as `postgres` deliberately — they are constraints, not
  policies, and must bind a migration or a maintenance script as well as the
  application.

Both were shown to fail before being trusted. Granting the protected column
back turns 4 policy probes red; dropping the audit immutability trigger turns 2
invariant probes red.

`check:db` is deliberately **not** part of `pnpm verify`. Verify has to run on
a machine with no Docker, and a gate that is skipped when a daemon is down
reports success for the wrong reason.

#### What is still not proven

- **The application does not use this database.** Every screen still reads
  `src/lib/data/repository.ts` and its in-memory fixtures. So the policies are
  real and currently unexercised by the app: the third layer exists and is
  verified, but the second layer is not yet standing on it. Wiring the
  repository to Supabase is the remaining piece, and the acceptance criterion
  "RLS enabled on every exposed table **before its UI consumes it**" is met
  only in the sense that nothing consumes it yet.
- **A local database is not the deployed one.** These policies are proven
  against `supabase start`. A hosted project has its own roles, its own
  default privileges and its own extensions schema — and the defect above was
  caused precisely by a default privilege. Re-run `pnpm check:db` against any
  environment before trusting it there.

### 10.2 Authentication, and the development session that is not it

**This section said "There is no authentication" for most of this project's life, and it now
describes only the FIXTURES build.** Left as it was, a reader arriving here first would conclude the
project has no authentication at all, which is the opposite of what §12.0 verified.

There are two builds, chosen at request time by `IDENTIPET_DATA_SOURCE`:

- **`supabase` — the real one.** Supabase Auth issues the session; `getSupabaseViewer` verifies the
  token with the auth server on every request and loads the profile and its capability grants fresh.
  Row Level Security is running and is what refuses things: `pnpm check:db` proves 49 policy probes
  against it, and 52 end-to-end tests drive the application signed in as four real `auth.users`
  accounts. Sign-in was confirmed for every seeded account, staff accounts can be created and their
  passwords reset, and every refusal in the matrix is the database's, not the application's.
- **`fixtures` — the default for `pnpm dev`.** `lib/session/viewer.ts` reads an unsigned cookie to
  decide which seeded staff member you are viewing as. That is NOT authentication and the interface
  says so on every page, in an amber banner. It refuses to operate outside development and it grants
  nothing — and in that build nothing else grants anything either, because there is no database
  behind it to refuse anyone.

The distinction that matters: the dev session cannot become an authorization hole in the real build,
because `DEV_SESSION_ENABLED` gates it and `getViewer()` has exactly one answer in Supabase mode — a
verified token and a profile row, with no permissive default. That default is why `getExplicitViewer`
and `getApiViewer` exist at all; it shipped once on two API routes and served the whole register to
anonymous callers.

**The application had no Content Security Policy.** `next.config.ts` set one on
`/sw.js` and nothing else, so the pages holding household names, contact
numbers, photographs and exact coordinates had no script restriction at all.

`src/proxy.ts` now mints a nonce per request and attaches a policy. It has to
live there rather than in `next.config.ts`, because that file's headers are
static and a fixed nonce is not a nonce — it is a password an attacker can read
off the page they are attacking. Next stamps the nonce onto its own inline
scripts by reading it back off the request header, which is why the proxy sets
it on both request and response.

`style-src` allows inline styles and `script-src` does not. That asymmetry is
deliberate: MapLibre writes style attributes as it draws and `next/font` injects
a style block, so locking styles would break the map for no meaningful gain — a
style injection cannot exfiltrate a contact number, and a script injection can.

The only external origin permitted is the map tile host. Photographs, fonts and
every API response are same-origin by design, and a test asserts that the policy
names exactly one external origin, so adding a second is a deliberate act.

Verified in a real browser, not just by reading the header: zero
`securitypolicyviolation` events, the map renders, and the offline suite — which
registers the service worker and inspects the Cache API — passes under it.

**Two API routes served an anonymous caller as an administrator, and the whole
suite missed it.** Found by probing the running server, not by any test.

`getViewer()` falls back to administrator when no cookie is set. That is a
deliberate convenience for a browser and catastrophic on a route.
`/api/reports/[kind]` and `/api/map/households` both used it, so a request
carrying **no credential at all** received:

- HTTP 200 and the entire owner register as CSV, including exact coordinates
- HTTP 200 and every household point on the map

This is the same defect that shipped once on `/api/scan/resolve`, fixed there,
and then written again twice. The reason nothing caught it either time is that
every end-to-end test authenticates before it does anything, so the suite had no
description of a caller with no credential.

Three things changed, and the third matters most:

1. Both routes now use `getApiViewer(request)`.
2. `app.spec.ts` asserts every API route refuses an anonymous caller, and that
   the refusal body carries no data. Both are mutation-tested.
3. `tests/unit/api-routes-fail-closed.test.ts` reads the source of every
   `route.ts` under `src/app/api` **and every Server Action** under
   `src/app/actions`, failing if one calls `getViewer()` or never resolves a
   caller at all. Fixing two routes does not stop the third being written; this
   does.

Server Actions had the same defect and it was worse, because they write. Every
one of them now uses `getExplicitViewer()`. That costs a real user nothing: a
browser always has the cookie by the time it can submit a form, because
`proxy.ts` minted it on the navigation that delivered the form. The one
exemption is `actions/dev-session.ts`, the role switcher, which has no caller to
resolve — deciding who you are is what it does.

**A first visit now gets an explicit session, via `src/proxy.ts`.** This is worth knowing because
its absence caused a real defect that no test caught.

Page rendering used `getViewer()`, which falls back to administrator when no cookie is set. API
routes use `getExplicitViewer()`, which correctly refuses a request carrying no credential. So a
browser that had never touched the role switcher rendered the entire application as Ana Reyes while
every API call those same pages made returned 401. Photo upload — the first browser-driven API
feature built — simply did not work, with a generic error, until you switched roles once.

Every end-to-end test set the cookie itself before navigating, so none of them ever exercised a
first visit. There are two tests for it now: one asserting a fresh context is given a session and
can call the API, and one asserting an API client that never loads a page still gets nothing.

`proxy.ts` excludes `/api/*` and must keep doing so. Minting a session for an API request would hand
an anonymous caller an administrator, which is the defect `getExplicitViewer()` exists to prevent,
reintroduced from the other end. That exclusion is mutation-tested.

Note the file is `proxy.ts`, not `middleware.ts` — the middleware convention is deprecated in
Next.js 16 and renamed.

### 10.3 Data persists in the real build, and not in the fixtures one

**This section said "Data does not persist" flatly, which is now true of only one of the two
builds.**

With `IDENTIPET_DATA_SOURCE=supabase` every record is a row in PostgreSQL and survives everything
except `supabase db reset`. That is the build the database gates and the 52-test end-to-end suite
run against.

In the fixtures build all state lives on `globalThis` in the dev server's process, and restarting
loses it. That is deliberate and is what makes the 587-test suite fast and parallel — each worker
mutates a store the others cannot see — and it is also the blind spot every defect in §12.0 was
hiding in: an in-memory store has no policies, no CHECK constraints and no pattern matcher, so a
whole class of failure is invisible to all 587 of them at once.

### 10.4 Offline caching is runtime, not precache — and deliberately staying that way

A route works offline only after being visited online once. Acceptable for a pilot where staff sign
in before going out; still a real constraint.

**Considered and declined**, rather than left undone. This Next version's own guidance points at
Serwist for precaching, which means a build-time dependency and replacing the hand-written service
worker — whose deny-first rules are the thing standing between a household's address and a phone's
cache, and whose Authorization rule is currently the only one a test can hold in place
(`sw-authorization-never-cached`). Trading a mutation-proven guard for a cold-start convenience, in
a pilot where staff sign in at the office before going out, is the wrong way round. If it is
revisited, the deny-list coverage has to be rebuilt first, not afterwards.

### 10.5 Photographs: stored for real, and shrunk before upload

**This section said the bytes live in memory. That is now true of the fixtures build only** — the
migration it described as future work has happened.

Upload, validation, private serving and metadata stripping are built and tested. In the Supabase
build the bytes are in a private Storage bucket, confirmed against the real thing in both capability
directions: `store.supabase.ts` is the backend, `store.fixtures.ts` keeps the in-memory version for
the fast suite, and `store.ts` is the seam. The bucket's own policies are probed by `check:db` —
that it is private, that storing needs the capability, that field personnel may look and not
replace, and that direct SQL deletion is refused outright.

**Photographs are now shrunk before they are uploaded, which is the part that mattered.** A phone
camera produces several megabytes for a picture this application displays at a few hundred pixels,
and on a barangay's mobile connection those bytes are the slow part. `lib/photos/downscale.ts`
re-encodes in the browser with a canvas — longest edge to 1600px, JPEG at 0.82 — so the bytes never
cross the network. No server image codec was added: `sharp` and its native binaries would be a
large dependency for a localhost pilot to acquire for one feature, and a canvas is already in every
browser this runs in.

Two things about it are worth not misreading. It is **not** the metadata guard: re-encoding through
a canvas drops EXIF as a side effect, and nothing relies on that, because a client can send whatever
bytes it likes — `lib/photos/sanitise` still strips metadata on the server and still reports what it
removed, and it remains the only thing between a household's coordinates and every staff member who
can view a photograph. And it is **allowed to fail**: every failure path hands back the original and
the upload proceeds, because refusing a photograph because it could not be made smaller would trade
the feature for its optimisation. Eleven unit tests cover those paths — a browser with no
`createImageBitmap`, a decoder that refuses the file, a canvas with no context, a `toBlob` that
yields nothing, an image already small enough, and a re-encode that came out bigger, which is
discarded (`downscale-never-grows-a-photo` in the manifest).

There are still no separate THUMBNAILS: the list screens do not show pictures, so what was actually
costing something was the upload, and that is what changed. A distinct thumbnail rendition would
need a second stored object per animal and a reason to want one. One image per animal, capped at 8 MB, served to a signed-in staff member;
resizing would need an image codec this project deliberately does not carry.

**The part worth reading before touching any of it.** A photo taken at the household carries the
household's GPS in its EXIF, written there by the phone without anyone choosing to. This project
revokes exact location at the column level, gates it behind a capability or an earned scan, and
keeps it out of the audit trail — and a picture with the coordinates still inside it, viewable by
any active staff member, undoes all of that at once.

So metadata is stripped **on the way in**, not on the way out: bytes on disk that still contain the
coordinates are one misconfigured route away from being served. JPEG loses every APP segment and
comment, not an EXIF-only allowlist, because GPS has turned up in APP0, APP13 and XMP as well and
enumerating today's offenders leaks on the next phone model. PNG keeps only the chunks needed to
render. A format the sanitiser cannot parse is refused, because a format it cannot parse is one
whose metadata it cannot promise to have removed.

The format is decided by the file's leading bytes. The filename and Content-Type are supplied by
whoever is uploading, and neither survives contact with a renamed file.

Photo ids are 128-bit random and unrelated to the pet, so a leaked id reveals nothing and the ids
cannot be walked. There is no signed URL: the check runs on every request, because a link that works
for whoever holds it keeps working long after the person was deactivated.

Replacing or removing a photograph is the **only hard delete in the project**. Everything else is
soft-archived because the audit trail references it; keeping a superseded photograph of someone's
animal is the one case where retention is the worse outcome. The audit entry survives.

### 10.6 The accessibility audit covers the machine-checkable subset only

axe catches roughly a third of WCAG issues. The 18 audited states are clean at
WCAG 2.1 AA, which is worth having — it found and fixed two serious defects.

Since that was written, two of the four gaps it named have been closed by tests
rather than by inspection:

- **Keyboard order and reachability** — `e2e/keyboard.spec.ts` walks eight
  routes asserting nothing interactive is mouse-only, that the skip link is
  first and lands somewhere focus can rest, that tabbing never stops moving,
  and that a focused control still draws a ring.
- **Focus management on a refused submit** — `e2e/form-focus.spec.ts` and
  `tests/unit/form-message.test.tsx`. `FormMessage` carried `tabIndex={-1}`
  and a comment calling itself focusable after a failed submit, and nothing
  focused it: there was not one `.focus()` call in the application. Owner
  registration is a long form, so a clerk tabbed to Save, the server refused,
  and the reason rendered at the top of a form they then had to shift-tab back
  through. `role="alert"` announced the text, but announcing is not arriving.

A later pass with a UI/UX reference database closed a third gap and found two
defects that no compliance check would have reported, because the app passes
every rule involved:

- **Three status axes read as one.** A pet carries a registration status, a
  vaccination standing and a collar-tag state, all drawn as identical pills
  from one palette — so a row could show "Verified" beside "Up to date", two
  green badges, or "Pending" beside "Due soon", two amber ones. Every one had a
  text label, so the "never convey meaning by colour alone" rule was satisfied;
  the labels were simply ambiguous unless you already knew which axis each
  belonged to. A filled dot now means a decided state of the record and a ring
  means a standing that lapses, and each badge is preceded by hidden text
  naming its axis.

- **A skeleton nobody could ever see.** `ListSkeleton` was written, commented,
  and wired to nothing — no `Suspense`, no `loading.tsx`, no reference in the
  application. Since every route is `force-dynamic` for the CSP nonce, that
  meant each navigation held the previous page on screen until the whole
  payload arrived. Fixed on /owners, /pets and /audit.

**Still unchecked by a person:** screen-reader phrasing, and whether an error
message actually helps someone finish the task. Neither is machine-checkable
and neither should be claimed until somebody has sat with a screen reader.

**Also unaudited by axe:** the loading state itself. The skeleton exists only
mid-stream, so the 22 axe states never encounter it. Its `aria-busy` and
`aria-live` semantics are asserted in `e2e/streaming.spec.ts` instead, against
the markup immediately around the fallback rather than anywhere in the page.

### 10.7 The intermittent test failure — identified, and what it was hiding

This was previously recorded here as unexplained. It has been found, and it was
not a timing problem.

Each self-targeting panel in staff administration renders a **static** warning
paragraph — "You cannot deactivate your own account." — as soon as the panel is
opened, before anything is submitted. The server action returns the _same_
sentence in a `role="alert"` after refusing. The tests asserted with a bare
`getByText`, which matched the static paragraph on its first poll and went green
**whether or not the server had refused anything**. The intermittent red run was
the assertion occasionally catching both elements once the response landed — a
strict-mode violation that was the only outward sign that three tests were
asserting nothing.

Two consequences worth carrying forward:

- The assertions are now scoped to the action's `role="alert"`, and were
  **mutation-tested**: with the three `profileId === allowed.viewer.profile.id`
  guards neutralised in `src/app/actions/users.ts`, the tests fail. They did not
  fail before the fix. The self-lockout guards are now genuinely covered.
- A flake is worth reading as a symptom, not a scheduling annoyance. This one
  was the suite's only signal that its highest-stakes tests were vacuous.

A separate, genuine transient remains: an occasional `ECONNRESET` on a POST under
full parallel load. The sync endpoint was load-probed at 400 requests / 40
concurrent with zero resets and zero non-200s, so this is socket reuse in the
harness rather than the app buckling. `playwright.config.ts` allows one local
retry for it; Playwright reports a retried test as **flaky** rather than passed,
so it stays visible.

### 10.8 Staff accounts, and what is still missing from them

An administrator can now create a staff account and reset somebody's password,
and any signed-in person can change their own. Before this, the sign-in page
told people "accounts are created by an administrator" while no administrator
could: adding the fifth member of the office meant editing `supabase/seed.sql`
or opening Supabase Studio, and a forgotten password had no route back at all.

How it is put together, because the split is the security-relevant part:

- The `auth.users` row is created through the ADMIN client, because Supabase
  Auth owns that table and no application role may write it. That is the case
  `lib/supabase/admin.ts` was written for and its doc comment already named.
- The `public.profiles` row is inserted through the CALLER'S OWN client, so
  `profiles_admin_insert` decides whether this person may create staff. Using
  the admin client for both would have been shorter and would have made that
  policy decorative. Verified directly: a `veterinary_staff` caller attempting
  the insert is refused with "new row violates row-level security policy", while
  an administrator gets past RLS and fails only on the foreign key to a
  non-existent auth user — so the policy discriminates rather than blocking
  everyone.
- There is no transaction across the two systems. If the profile insert fails,
  the auth user is deleted again — a compensating action, not a rollback, and
  best-effort by nature. If that cleanup also fails the message says so and
  names the orphaned id rather than reporting a success.
- Passwords are generated, never chosen by the administrator, shown once, and
  absent from the audit log. Checked against the live database: no audit row
  contains any part of an issued password.
- Changing your own password uses `auth.updateUser` through the caller's own
  session, so it is incapable of touching another account — there is no id to
  pass and none to get wrong.

A guard was added for the part of that split which nothing else could catch.
`pnpm check:root-credential` (in `verify`) enforces two rules: the service-role
client may only be constructed in a module listed with a written reason, and
whatever it is assigned to may only be used for `auth.admin` operations —
never `.from`, `.rpc` or `.storage`. Swapping the profile insert onto the admin
client is a one-word edit that makes the feature behave identically for an
administrator and breaks nothing any other test watches, because the
end-to-end suite runs on fixtures, which have no policies, and the policy
matrix would go on proving the policy works while the application stopped
consulting it.

Worth recording how that check was nearly useless. Its first version matched
the identifier and the member access on one line, so when it was tested
against the real regression it reported success — Prettier had put the
`.from(` on the next line. It was rewritten to scan across line breaks and
given a self-test case for exactly that shape, then re-tested against the same
mutation and confirmed to fail with the right file, line and remedy. This is
the failure mode §9b is about: nothing distinguishes a guard that cannot fire
from one that never had to, except deliberately breaking the thing it guards.

**The compensating delete has now been proven, by injecting the fault.** It
could not be reached any other way: the application's `manage_users` check and
the `profiles_admin_insert` policy read the same capability so they always
agree, and every Zod limit is at least as strict as its column's CHECK — which
is a good property and meant the cleanup path had never once run.

A trigger was installed on `public.profiles` making every INSERT raise, an
account was created through the real form, and the trigger was then dropped.
GoTrue's own audit log settles what happened:

```
 user_signedup | fault.test@cdo.local | 12:04:29.400
 user_deleted  | fault.test@cdo.local | 12:04:29.434
```

The `auth.users` row was created, the profile insert failed, and the row was
deleted 34 milliseconds later. Counts returned to 4 and 4, no orphan for that
address, and the administrator saw the failure with **no one-time password
displayed** — correct, since no account exists to hold one. Creating an account
succeeded again immediately after the trigger was dropped, so the run had a
positive control rather than only a negative one. The database was reset to
pristine afterwards.

**What is still missing, and should be decided before a pilot:**

- **No email anywhere.** There is no mail server in this deployment, so there
  is no "forgot password" a staff member can start themselves. Recovery is an
  administrator resetting the password and handing it over in person. For a
  four-person office that is arguably correct; for a larger roll-out it is not,
  and it is a decision rather than an oversight.
- **A one-time password is not forced to be changed.** The screen tells the
  person to replace it and gives them somewhere to do it, but nothing stops
  them ignoring that indefinitely. Forcing it needs a "must change" flag and an
  interception on every request, which is a larger change than this one.
- **Email addresses cannot be corrected in the application.** A typo in an
  address means creating a second account and deactivating the first, because
  changing it is an `auth.users` write with its own confirmation semantics.
- **No account is ever deleted**, including one created by mistake. That is the
  existing soft-archive rule applied consistently — audit and scan history
  reference profiles — but it means a mistyped account stays in the list,
  deactivated.

### 10.9 Device revocation — built

**This section said the middle of the feature did not exist. It does now.**

`public.trusted_devices` had been a complete table since migration 003 with nothing reading or
writing it, and the service worker had a purge handler built for a message nothing sent. What
connects them:

- **Registration.** A successful browser sign-in records the device — a label derived from the user
  agent, the agent string verbatim beside it — and sets an unsigned `identipet_device` cookie naming
  the row. The cookie grants nothing: `device_is_trusted` checks the row belongs to `auth.uid()`, so
  pasting somebody else's device id makes a request less trusted rather than more. Signing in twice
  on one phone re-uses the row, because a list with a row per sign-in is a list nobody can act on.
- **Enforcement, on the device's NEXT REQUEST.** `getSupabaseViewer` refuses a session whose device
  has been revoked or expired, so a revoked phone is nobody rather than a signed-in person with
  fewer permissions. The session cookie is untouched by a revocation — what changes is a row the
  device has never seen — which is why the check runs per request and costs one query to do it.
- **The purge.** A refused device lands on `/sign-in?revoked=1`, which empties its Cache Storage and
  says why. That is the first moment anything can run on that phone again.
- **An administrator screen**, on `/users`, listing each person's devices with their status and a
  Revoke control that requires a reason. Revoked rows stay listed and name who cut them off; a list
  that hid them would make a phone that WAS dealt with look like one that was never registered.
- **Audit.** `revoke_device` writes the revocation and its entry in one transaction, so the two
  cannot come apart. `revoked_by` is stamped from `auth.uid()` by a trigger rather than supplied,
  because the policy lets a person write their own device rows and "who cut this phone off" is the
  entire value of the column. Un-revocation is refused outright: a revoked device is replaced by
  registering a new one, so the revocation stays on the record instead of being undone by a login.

**What it does NOT guarantee, and this belongs in whatever the office is told.** A revoked phone
switched off in a drawer keeps its cached pages until somebody opens it. There is no push channel in
a localhost pilot, and nothing runs on a device the server has stopped trusting. The guarantee is
about the next request, not the next hour — the difference between "revoked" and "wiped".

Two design errors were made and fixed along the way, both worth knowing because they are the same
mistake in opposite directions. The check first read the device cookie on EVERY request, so
`/api/auth/token` verifying a freshly minted session for one person checked a device belonging to
whoever the browser's cookies came from — and refused a correct password with the message it gives a
wrong one. `createClient` already states the rule for the other direction: "a bearer request presents
no cookie session, and must not inherit one." A device is a browser, so the check now runs for cookie
sessions only. Separately, the revoke form tried to show its own success message — but it renders
only while the device is live, so a successful revocation unmounts it. The row flipping from "in use"
to "revoked · by Ana Reyes" is the confirmation instead, which survives a navigation.

Four PostgreSQL end-to-end tests cover it, including the one that matters: a second browser signs in,
an administrator revokes it, and its next request is refused with its caches cleared.
`revoked-device-loses-its-session` is in the mutation manifest.

**The half fixed earlier still stands**: `purgeOfflineCaches` was documented as "call on sign-out and
on device revocation" and had no caller anywhere. Sign-out now purges before the action redirects,
covered by `tests/unit/sign-out-purges-caches.test.tsx` and mutation-proven as
`signout-purges-offline-caches`.

### 10.10 Pagination — built, and the duplicate check moved into the database

**This section previously said there was no pagination and that the register errored past a
thousand. That is fixed.** It is kept, rather than deleted, because one caller still reads
everything and it is worth knowing which.

The list screens are paged. `/owners` and `/pets` take `?page=` and `?pageSize=` — fifty by default,
two hundred at most — and the control below each list says where you are ("3–4 of 6 owners", "Page 2
of 3"), carries the search and filters through every hop, and clamps a page number past the end onto
the last page rather than showing an empty register to somebody following an old bookmark. It is
links and no client JavaScript, so the back button works and a page can be shared.

The paths that genuinely need the whole register — the three CSV exports, and the map's join of
households to animals — walk PostgREST's response cap in pages of a thousand instead. Verified
against a database carrying fifteen hundred households: the exports produce a complete file where
before this they produced 1000 of 1513 and said nothing.

**The duplicate check no longer reads the register either.** It used to fetch every household and
rank them in TypeScript, which `repository.supabase.ts` called "a deliberate first step, not the end
state" and would not move, for a stated reason: doing it in SQL means the two backends could rank
differently. That objection was discharged rather than ignored — `check:trigram-parity` proves the
two scoring implementations agree across 2,485 name pairs, and running it the first time found the
mirror genuinely wrong for every name containing `ñ`. So the wait was justified and the move is now
safe. Migration 018 adds `find_similar_owners`, INVOKER rights so `owners_select` still decides what
is visible, ranked against a trigram index on the expression the rule actually uses.

That last part is the detail that would have changed behaviour silently. The rule compares FIRST AND
LAST name only — middle names are recorded as full, initial or nothing, so including one makes
"Maria C. Santos" and "Maria Santos" look less alike than they are — while `owners.full_name`
includes the middle name and already carried the trigram index from migration 002. Ranking against
that index because it was already there would have been the easy mistake. `check:duplicate-parity`
compares the whole rule against the register, not just the scores: normalisation, the
three-character floor, exact matches scoring 1, the threshold, and the ORDER, since a warning
listing a 0.5 match above a 1.0 one is worse than no ordering at all. Its self-test folds the middle
name back in and fails if that does not disagree. Four PostgreSQL end-to-end tests cover the screen,
and `duplicate-rule-excludes-middle-name` is in the mutation manifest.

### 10.11 Other

- **`authenticated` may now only issue the commands its policies permit** (migration 043).
  Supabase grants that role every table privilege — including TRUNCATE, which **Row Level
  Security does not govern at all**: policies cover SELECT, INSERT, UPDATE and DELETE, and a
  truncate empties the table however correct they are. Nothing in this application issues one,
  and nothing could reach it through PostgREST, but the privilege was the only lock on that
  door and it was open. Revoked everywhere, along with REFERENCES and TRIGGER, which an
  application role has no use for.

  Also revoked: the writes no policy permits. `audit_events` and `scan_events` are written by
  SECURITY DEFINER functions and now hold SELECT alone — the trail is append-only at the
  privilege level rather than by policy alone — and DELETE is gone from `owners`, `pets` and
  `profiles`, which archive rather than delete. Nothing that a policy permits was touched, so
  no path that worked before can have stopped working; `scripts/check-grants.mjs` runs inside
  `pnpm check:db` and fails if a table ever grants a write with no policy behind it.

- **A removal no longer needs a reason, and that was a decision rather than a relaxation**
  (migration 041). Archiving an owner or a pet, retiring a tag and revoking a device all demanded
  one, in the form and in the database. What a required field actually bought was "duplicate" typed
  to get past it, which is less honest than a trail that says plainly that nobody gave a reason. The
  office can still insist as a matter of practice; the database no longer does. What is STILL
  refused is the incoherent row — a reason attached to an archive that never happened — and nothing
  changed for corrections, role changes, permission exceptions or password resets, which act on a
  person or amend a clinical record. An absent reason is stored as NULL, not as the sentence "no
  reason given" the tag path used to invent to satisfy the old constraint.

- **A signed-out browser used to be told an administrator had revoked it** (migration 042). The
  shell chose that sentence from the mere presence of a device cookie, so a lapsed session, a cookie
  from another environment, and a local `supabase db reset` under a signed-in browser all produced
  an accusation about an act nobody had performed — and the reader goes looking for the
  administrator who did it. `device_state()` now reports which of trusted/revoked/expired/unknown
  the caller's own device is in, and only a genuine revocation gets the sentence and the cache
  purge. `device_is_trusted` is untouched: the GATE still collapses every untrusted reason into one
  answer, which is the right shape for a gate and the wrong shape for a sentence.

- No address autocomplete — the geocoder adapter is stubbed and disabled by default, as specified.
- **All eighty barangays are seeded.** Migration 006 had the four pilot ones and said adding the rest
  was "an insert, not a schema change"; migration 020 is that insert — forty named and forty numbered
  ("Barangay 1" through "Barangay 40"). **The names have now been checked against the PSGC
  register**, which this file carried as an open risk while the list was compiled without access to
  it. The check found two: `Canitoan` is officially **Canito-an** — the hyphen is not decorative,
  since Camaman-an and Pigsag-an keep theirs — and `F.S. Catanico` is officially **F. S. Catanico**.
  Both are corrected, and both were exactly the predicted failure: a name that looks completely
  right on screen and fails an exact join to any national dataset. `tests/unit/psgc-barangays.test.ts`
  holds the list against `supabase/reference/psgc-cdo-barangays.json` (NAMRIA/PSA, CC BY-IGO) so it
  cannot drift again. The register's own codes stay local (`CDO-CARMEN`, `CDO-BRGY-07`); the PSGC
  code now travels with the boundary file instead, which is where a refresh needs it.

  The list is ordered naturally rather than lexically. Sorted as text the numbered ones come out 1,
  10, 11, … 19, 2, 20, which in an eighty-item select element is the difference between finding your
  barangay and scrolling past it twice. `barangay-order.ts` holds the rule and both backends use it,
  so they cannot order the same list differently.

- **The map draws district outlines now — when there are any.** `barangays.boundary` had existed
  since migration 002 with nothing reading it, so the map drew pins on a blank basemap and importing
  geometry would have changed nothing anybody could see. `barangay_boundaries()` (migration 021)
  returns active outlines as GeoJSON, simplified with `ST_SimplifyPreserveTopology` at about ten
  metres so shared edges between neighbours stay identical — a plain `ST_Simplify` per barangay opens
  white seams between districts. The source geometry is untouched, so `is_within_pilot_area()` still
  tests points at full precision. `/api/map/barangays` serves it behind `view_aggregate_map`, and the
  map adds fill, outline and label layers UNDER the household pins, fetched once rather than on every
  pan. The map is also bounded to the city now, so a stray drag cannot leave a clerk in the Bohol Sea
  wondering whether the register is empty.

- **Sharper outlines, a pin check, a real city edge and the accuracy of a fix.** Migration 034
  replaces 022's geometry with COD-AB release v03 (valid from 2025-02-13, CC BY-IGO), read straight
  out of HDX's `phl_admin_boundaries.shp.zip` without GDAL; the zip is not in the repository. Measured
  in PostGIS before loading: 80 of 80 valid, zero overlap, one polygon with no holes, and within
  403 m² of the release's own city outline. Over all edges the median fell from 230 m to 5.4 m, but
  that figure is vertex-weighted and flatters it: per barangay, 12 of 80 are drawn to 20 m or better,
  55 to 20–100 m, and 13 (Tagpangi, Taglimao, Tuburan and other upland barangays, plus four small
  poblacion blocks) are still coarser than 100 m. The migration's guard checks every outline's exact
  vertex count, so a code that stops matching cannot leave one barangay on the old geometry. The
  release writes PSGC codes with a ten-digit region prefix (`PH1004305001`), and the parity test now
  expects that. The location form compares a point — typed, pinned, from a fix, or already saved —
  with the barangay on the household's record and with the city (`pinAdvice` in the domain package),
  and warns past a margin of 30 m or the fix's own accuracy, whichever is larger. It never refuses a
  save. The pin picker draws the barangay, a dashed city edge and the fix's accuracy circle, amber
  past 100 m, and a poor fix is now announced as a warning rather than in green. `CITY_BOUNDS` shrank
  from a guessed envelope to the real outline plus about three kilometres, held equal between the map
  config and the importer by `city-envelope.test.ts`. The field app's capture screen runs the same
  check with the same words, city half only, because a household registered in the field has no
  barangay yet; the outline reaches both apps from one place, `@identipet/domain/city-outline`, kept
  out of the package index so screens that never check a point do not carry it. **Not done:**
  nothing server-side records whether a saved point was inside, which is a schema and audit change
  worth making only once the office decides what an out-of-area point should do (§12.5 item 20). The
  mobile warning is covered by a unit test of the rule it calls, not by a test of the screen; the
  field app has no screen tests.

- **Barangay boundary geometry is still not loaded, and the geometry is the missing half — not the
  code.** `is_within_pilot_area()` has existed since migration 002 and has never been able to answer
  anything: `boundary` is NULL on every row and the function returns FALSE when no active barangay
  has geometry, rather than silently accepting every point. `node supabase/import-barangay-boundaries.mjs
<file.geojson>` now reads a GeoJSON FeatureCollection, matches features to the four seeded pilot
  barangays by code or name, validates hard, reports what would be written, and writes nothing
  without `--apply`. Its `--self-test` runs in `pnpm verify` and refuses seven kinds of bad file,
  including the one that would be invisible: a transposed longitude/latitude, which puts Cagayan de
  Oro in the Pacific without any individual number looking wrong.

  **The polygons themselves have to come from an authoritative source** — the PSA's PSGC boundary
  files, the city's own GIS office, or OpenStreetMap's administrative relations. They were
  deliberately not invented here: these lines decide whether a real household's registration counts
  as inside the pilot, and a plausible-looking polygon drawn from nothing refuses people who live on
  the wrong side of a boundary that exists in no gazetteer.

  A PARTIAL import is refused by default, and this is the part worth reading before loading
  anything. The function fails closed only while NO active barangay has geometry; give one of them a
  boundary and it starts answering, and it answers FALSE for every point in the barangays that still
  have none. A half-loaded table silently turns "validation is off" into "validation refuses most of
  the pilot".

  Loading geometry still does not switch validation ON: nothing in the application calls the
  function, deliberately. Whether an out-of-area capture is refused, flagged for review, or merely
  recorded is a decision for the office — a household near a boundary, or one whose GPS fix is fifty
  metres out, must not be turned away by arithmetic.

- `vite-tsconfig-paths` emits a deprecation warning on every Vitest run; kept because this Next
  version's own testing guide still prescribes it.

---

## 11. Unverified items

**This table predates the live-database work in §12.0 and was left stale through it — the rows
below are corrected against what §12.0 actually verified; read that section for how each one was
checked.**

| Item                                        | Status                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All forty-three migrations                  | ✅ Applied clean on `db reset`, exercised live — see §12.0                                                                                                                                                                                                                                                                                                     |
| RLS policy matrix                           | ✅ 49 of 49 probes pass against a live database — see §12.0                                                                                                                                                                                                                                                                                                    |
| Physical NTAG215 read/write                 | ✅ Verified on an Android Galaxy A53 against a physical NTAG215 tag (offline blank-tag numbering, write, read-back confirmation, and tapping a registered tag to open its animal; permanent lock left off by default)                                                                                                                                          |
| Web NFC on a real Android device            | ✅ Verified on a real Android phone against a real NTAG215 tag (2026-09-12) — see `DEPLOYMENT.md` §3                                                                                                                                                                                                                                                           |
| Mobile NFC                                  | ✅ Read, write, offline numbering, and scan-to-open verified on an Android Galaxy A53 dev build with a physical NTAG215 tag; permanent locking intentionally kept off by default                                                                                                                                                                               |
| Supabase Auth                               | ✅ Real sign-in confirmed for all four seeded accounts — see §12.0                                                                                                                                                                                                                                                                                             |
| Private photo storage                       | ✅ Confirmed against the real private Storage bucket, both capability directions                                                                                                                                                                                                                                                                               |
| Performance targets on the pilot network    | 🟡 Not measured on the real network, and cannot be from here. Two floors ARE measured: the software's (§9c, localhost + fixtures) and one with a shaped connection against PostgreSQL — 1.6 Mbit, 150ms RTT — where a scan resolves at 203ms p95 against the brief's 2000ms. A real link adds jitter, loss, contention and a radio; all of those make it worse |
| Barangay boundary geometry                  | ✅ NAMRIA/PSA release v03 (migration 034) — 80 of 80, zero-overlap and zero-gap; unevenly detailed, so used to WARN about a household's point and never to refuse one, see §10.11                                                                                                                                                                              |
| Mobile screens                              | ✅ Rendered and driven for real in `expo start --web` — sign-in, scan lookup, offline capture, sync — see §12.1 item 6                                                                                                                                                                                                                                         |
| Mobile capture on a real device             | 🟡 The Capture screen ran and synced for real in a browser; camera, gallery and GPS permission prompts are still only exercised through the simulator's own stubs, not a phone's                                                                                                                                                                               |
| Session-refresh timing (idle tab, `/api/*`) | ✅ Measured directly — see §12.0 and §12.1 item 7                                                                                                                                                                                                                                                                                                              |
| `expo-secure-store` specifically            | ⛔ Web mode substitutes a `localStorage` shim; the real Keychain/Keystore path is untested                                                                                                                                                                                                                                                                     |
| Creating a staff account                    | ✅ Verified against a live database — account created, signed in with the generated password, RLS refusal for non-admins confirmed — see §10.8                                                                                                                                                                                                                 |
| Resetting / changing a password             | ✅ Verified live: old password dead, new one works, other sessions revoked (4 → 1), nothing logged — see §10.8                                                                                                                                                                                                                                                 |
| Password recovery by the staff member       | ⛔ No email in this deployment, so recovery is an administrator reset handed over in person — see §10.8                                                                                                                                                                                                                                                        |

**Still open, and the only items of substance left:**

1. **Pilot policy sign-offs, backup/restore rehearsal, and pilot-network measurement** — see
   `DEPLOYMENT.md`. Physical NTAG215 NFC read, write, and offline numbering are now verified on an
   Android Galaxy A53; permanent tag locking stays off by default pending the pilot owner's decision.
2. **Survey-precision barangay geometry, and the decision that depends on it.** Real outlines are
   loaded (§10.11), sharper since migration 034, and the location form warns when a point falls
   outside its barangay or the city. They are still not accurate enough to adjudicate a household:
   13 of 80 outlines have a median edge over 100 m, and the longest edge is a 7.86 km straight line
   where a real boundary follows a river or a ridge. So `is_within_pilot_area()` is still called by
   nothing. Turning it on needs boundaries from the city's own GIS office **and** a decision about
   what an out-of-area capture should do — a household near a boundary, or one whose fix is fifty
   metres out, must not be turned away by arithmetic.

Everything else that was listed here as missing has been built: pagination and the paged exports,
the duplicate check in the database, device revocation end to end, and photographs shrunk before
upload. Precaching the app shell was considered and deliberately declined — see §10.4.

---

## 12. Deployment checklist — **APPROVED 2026-09-12**

**Approval was given on 2026-09-12.** `DEPLOYMENT.md` at the repository root is the runbook that
follows from this section: the order to do things in, what only the pilot owner can decide, and what
the system now refuses to let a deployment get wrong. This section remains the REASONING — why each
item matters, and what was found when it was first attempted. Read it before executing the runbook.

**One thing changed in the code on approval.** A production server now refuses to start on an unsafe
deployment rather than serving pages that look correct: `src/lib/deploy/preflight.ts`, called from
`instrumentation.ts`, which Next.js awaits before the server accepts a request. It stops the process
on a backend that is not Supabase, an enabled development session, a missing database URL or
service-role key, a `NEXT_PUBLIC_` variable that looks like a secret by name or by its decoded
`role` claim, or `IDENTIPET_E2E=1` against a real database. Several of the items below were checks
somebody had to remember to perform; they are now conditions the server enforces on itself.

The reason this is not deployable has changed again, and the change is worth stating precisely
rather than leaving as a mood. The application now reads and writes through PostgreSQL, real
authentication exists on both the web app and the field app, and every seam has been checked
statically. What it has NOT done is run.

### 12.0 The single largest risk — partially closed today

**The application served requests against a live database for the first time today**, once Docker
started on this machine. It found three real, previously invisible defects — the first within
minutes, the other two while exercising the field app's server-side endpoints — which is the whole
reason this section insisted on doing it rather than trusting the static checks.

What was actually done: `npx supabase start`, `npx supabase db reset` (all eleven migrations
applied clean), then `IDENTIPET_DATA_SOURCE=supabase pnpm dev`, signed in through the real sign-in
form as three of the four seeded accounts in turn — `ana.reyes@cdo.local` (administrator),
`lito.santos@cdo.local` (veterinary staff), `jonas.uy@cdo.local` (field personnel) — genuine
Supabase sessions throughout, no dev cookie. Opened: the dashboard, the owners list, the pets list,
a pet detail page including its tag section, the household map (`households_in_bounds`, migration
008, never executed before today), the CSV owner export (`household_points_for_export`, likewise),
the audit log — which correctly showed the map's bulk-read entry with its point count — and user
management, showing all four accounts with their real effective permissions. Zero console errors
on any of them.

Also uploaded and read back a real photograph against the private Storage bucket, both directions
of the capability asymmetry: veterinary staff could write (201, EXIF stripped from 762 to 270
bytes) and read; field personnel were refused the write (403) but could still read what was
already there (200). Migration 011's revoke of `is_active_staff()` and `has_capability()` — the
functions the three `storage.objects` policies call — did not break either policy.

**What was found, first:** scanning the documented test tag code returned "not recognised" against
the real database. `hashTagToken()` hashes the bare 128-bit token; `supabase/seed.sql` had hashed
the full `identipet:v1:`-prefixed payload — a different digest, so the seeded row matched no lookup
the application could ever perform. Fixed in the seed; confirmed by scanning the same code again
and getting the correct `known` result with full pet and owner detail. Also confirmed a request
with no credential still gets a bare 401 against the real server, not just against the fixtures
mock of one.

**What was found, second:** exercising the field app's endpoints directly — `POST
/api/auth/token`, `GET /api/pets/search`, `POST /api/tags/issue`, all with real bearer tokens
against the live database — issuing a tag for a real pet and scanning it back BEFORE verifying it
(the ordinary state of every tag between those two steps) returned "This tag was deactivated,"
which is false. `resolve_scan`'s outcome was correct — any non-active status answers `inactive` by
design — but `resolve.ts`'s sentence for that outcome only distinguished `replaced` from
everything else, so `issued` fell through to wording that invents a revocation that never
happened. Fixed with a third branch; confirmed by re-issuing and re-scanning. Neither the E2E
suite nor any manual pass had ever scanned a tag in that specific gap before today.

**What was found, third, and the most significant of the three:** completing the field workflow
`POST /api/sync` had never been called against a live database at all until this session. A full
batch — register a household, register its pet, capture its location, all offline-queued in one
request — applied correctly and replayed idempotently, which is real evidence
`apply_sync_operation` works. But the SEPARATE case of attaching a location to a household that
ALREADY exists — the ordinary case, since most registered households are not new — surfaced a
defect neither the E2E suite nor the SQL test suite had a probe for: **field personnel could never
successfully capture a location for any VERIFIED household, however validly they had scanned it.**

`capture_household_location` and `apply_sync_operation`'s location branch both ran their UPDATE as
SECURITY INVOKER, on the documented reasoning that "`owners_update` should decide whether this
person may amend this household." `owners_update` was written for AMENDING a record generally —
gated on `edit_verified_records`, or the row still being draft or pending — and has no branch at
all for the entitlement this feature actually runs on, `can_view_exact_location`, earned per
household by a recent scan. `location.ts`'s own comment states the intended rule in as many words
— "Capturing is a field task, so Field Personnel may do it — but only for a household they are
currently working with" — and the database had never implemented it. The application-level check
was a mirror of a rule the table policy did not have a matching case for; the mirror said yes, the
database said no, silently, as "That household could not be updated."

An administrator or veterinary-staff probe could never have caught this: both hold
`edit_verified_records`, which satisfies `owners_update` on its own, masking the missing branch
completely. Only a field-personnel-plus-scan-plus-verified-household combination exercises the
gap, and no existing probe — in the SQL suite or in E2E — was shaped that way. Fixed with a new
`write_household_location`, SECURITY DEFINER, that re-checks `can_view_exact_location` itself and
writes only the location columns — so the entitlement is enforced in exactly one place rather than
duplicated between a policy that did not know about it and an application check that assumed it
did. `owners_update` is untouched; this function cannot reach any other column, so a scan-based
entitlement still cannot be used to rename a household or change its status. A new database probe
now exercises precisely this combination, and was confirmed to fail against the pre-fix code before
being confirmed to pass against the fix.

Nothing in the fixtures backend has this shape at all — it writes a Map entry with no separate
authorization layer — so all three defects above were invisible to every one of the 565 end-to-end
tests, which all run on fixtures. All three would have shipped.

**A second pass closed out everything above except one item.** `lorna.vergara@cdo.local` signed in
individually through the real form — Field Personnel dashboard, zero console errors, same as the
other three. Both remaining CSV report bodies were read directly (not just downloaded): `GET
/api/reports/vaccinations-due` and `GET /api/reports/pets` both returned real seeded data with the
correct UTF-8 BOM (`EF BB BF`) and `Content-Disposition` header, matching what the owner export had
already shown.

**Session-refresh timing (step 6) was measured, and the trade-off called out below reads worse than
it is.** `jwt_expiry` was dropped to 60 seconds, the stack restarted, a fresh sign-in performed, and
— from the same tab, with no intervening page navigation, so `proxy.ts` never ran — `GET
/api/reports/owners` was called once immediately (403, correctly authenticated-but-forbidden for
Field Personnel) and once again 80 real seconds later, past the token's lifetime. It still returned
403, not 401 — contrasted against a genuinely anonymous `curl` request to the same endpoint, which
correctly returns 401. The API route's own session resolution (`getSupabaseViewer` →
`supabase.auth.getUser()`) refreshes an expired token on its own: unlike a Server Component, a
Route Handler CAN write cookies, so `createClient()`'s `setAll` callback succeeds there instead of
being swallowed. The proxy's `/api/*` exclusion — real, and still mutation-tested as
`proxy-excludes-api` — turns out to matter only for the _dev-session cookie_, not for the Supabase
refresh: a tab left open past the access-token lifetime does not 401 on its next API call. This was
verified at the API layer directly, not by leaving an actual browser tab idle for an hour with the
map open — that longer, closer-to-real-usage version of the check is still open if anyone wants the
last mile of confidence, but the mechanism is now demonstrated rather than assumed.

**The two remaining untested RPCs were also run against the live database**, both as
`ana.reyes@cdo.local` on Bantay's record. `replace_nfc_tag`: replaced his active tag with a stated
reason, wrote and verified the new one — old tag shows `Replaced` with the reason attached, new tag
went from `Issued, not verified` to `Active` on verification. `correct_vaccination`: corrected his
Anti-Rabies record to add a manufacturer and batch/lot that had been left blank — the original now
shows `Corrected` with the reason, the replacement carries the new values and links back to it, and
the corrected record is excluded from vaccination-status counting as documented. Neither RPC had
ever been called against a live database before this pass; neither showed a defect.

**The Expo app has since actually run**, in `expo start --web`. `react-native-web`, `react-dom` and
`@expo/metro-runtime` were added to `apps/mobile/package.json` for this — no other code changed.
Metro bundled it clean and every screen rendered with zero console errors. Signed in as
`jonas.uy@cdo.local` through the app's own sign-in form for the first time (not `curl`); looked up
the seeded test tag by hand-typed code and got Bantay back correctly, with owner contact details
correctly withheld for the field-personnel role; registered a household and an animal offline
through the Capture screen, watched the outbox auto-sync, and confirmed the row landed for real in
`public.owners` with `registration_status: draft`. The scan screen's NFC-unsupported fallback —
"This phone cannot tap-to-scan" — rendered exactly as `src/nfc.ts` says it should, on a real running
instance. Full detail, including the throwaway CORS relay this needed and exactly why, is in §12.1
item 5.

**What was found, fourth — and only because the app finally ran.** Working through the §8 sign-in
checklist against the live server surfaced a defect no unit test could have, because `src/api.ts`
had no test file at all: when a session ends mid-shift — revoked, refresh refused, or the account
deactivated by an administrator — the scan screen reported **"Server error: No session."** The
session handling underneath was correct (the device did sign itself out, exactly as designed); the
sentence was not. "No session." is the server's phrase, correct in a log and useless at a doorstep,
and putting it under a heading that says the server is broken sends a field officer looking for an
outage when all they need is the Settings tab. The same phrase leaked through `problemMessage()`
into the two tag-assignment endpoints as "That search was refused: No session."

Fixed with a distinct `signed_out` outcome carrying one shared sentence — "This phone is no longer
signed in. Sign in again on the Settings tab." — rendered as a warning rather than an error, and a
401 check in `problemMessage()` so every endpoint says the same thing about the same event. A
genuine refusal still keeps the server's own words, since the server is the only thing that knows
why a particular tag could not be issued. `apps/mobile/tests/api.test.ts` is new and covers all of
it; each branch was mutation-proven — the 401 checks were broken one at a time and the matching
tests confirmed failing before being restored. This is the same shape as the second defect above:
a reachable, ordinary state described in words that were actively wrong.

**What remains is narrower than before, but real**: nothing that actually touches NFC hardware has
run, `expo-secure-store` was stood in for by a browser's `localStorage` in this pass rather than
exercised itself, and camera/gallery/GPS permission prompts are still only the simulator's own
stubs. None of those can be closed without a physical Android phone. `pnpm check:db` still passes
49/49, 23/23 and 47/47 across its three suites after this pass (no new probe was needed — nothing
in the database broke), and the full
587-test E2E suite, `pnpm verify`, and the mobile app's own `pnpm typecheck` and now 133-test
`pnpm test` all pass clean on a fresh run. The database was reset to a clean seeded state after
every testing pass in this section; nothing from any of it (Bruno's issued tag, Bantay's test
photograph and replaced tag and corrected vaccination, Carmela's re-captured location, Rosalinda
Nacario's mobile-captured household and her dog Chichay, Lorna's temporary deactivation) was left
behind.

What stands in for the rest, and what each thing does and does not prove:

| Check                        | Proves                                                                                                 | Does not prove                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `pnpm check:sql`             | Policies exist, definers pin `search_path`, the column revoke is real                                  | That any of it runs                                        |
| `pnpm check:columns`         | All 510 column references exist in the schema                                                          | That the right column is read from the right table         |
| `pnpm check:rpcs`            | All 11 RPC calls name a real function and pass what it declares                                        | That the function behaves                                  |
| `backend-parity.test.ts`     | Both backends implement every dispatched call                                                          | That the PostgreSQL one is correct                         |
| `pnpm check:db`              | 119 probes and invariants against a live database (49 policy, 23 schema, 47 sync/tags/storage)         | That the seeded DATA is what the app expects               |
| `pnpm check:root-credential` | The service-role client is built only where a written reason allows it, and used only for `auth.admin` | That the policy it defers to is itself correct             |
| `pnpm check:field-lengths`   | No form limit is looser than its column's CHECK constraint                                             | That the column's limit is the right one                   |
| `pnpm check:sync-payload`    | Every offline payload field is read by `apply_sync_operation`                                          | That it is then written to the right column                |
| 587 E2E (fixtures)           | The application's behaviour                                                                            | Anything about PostgreSQL — this suite runs on fixtures    |
| 45 E2E (`test:e2e:db`)       | The paths whose answer DIFFERS on PostgreSQL, signed in as real accounts                               | The paths it does not yet cover — it is deliberately small |

**A fifth defect, found by the new suite on its second day: permission
exceptions had never worked against PostgreSQL at all.**
`profile_capability_grants.granted_by` is `not null` with no default, and
`upsertCapabilityGrant` never supplied it — so every attempt failed on the
not-null constraint and the screen said "That exception could not be recorded."
The brief asks for exceptional permissions to be represented as explicit
capabilities rather than by hiding controls; the table, the policies and the
screen all existed, and the mechanism had never once recorded a row in the
database it is meant to run on.

Nothing could have caught it. The end-to-end suite runs on fixtures, where the
same function pushes an object into an array and the column does not exist.
`check:columns` is satisfied too, and correctly: every column the query NAMES
exists — the defect was a column it did not name. It surfaced only because a
test needed to grant `export_reports` to somebody without `view_exact_location`,
against Postgres, in order to ask a different question entirely.

Fixed in migration 013 with a `before insert or update` trigger stamping
`auth.uid()`. A trigger rather than a DEFAULT because `upsertCapabilityGrant` is
an upsert and a default does not apply on the UPDATE path, so a replaced
exception would go on naming whoever created the first one. And stamped rather
than accepted from the request, because reverting the trigger showed the second
half of the problem: a caller who supplies `granted_by` has it believed, so
"who gave this person export access" — the question an audit asks — was
forgeable. Both are covered by probes in `rls-matrix.sql`, each verified by
removing the migration and watching them fail.

**A sixth, found by sweeping for the same shape.** `granted_by` broke loudly
because it was `not null`. The schema has eight other `_by` columns and every
one of them is nullable, so the same omission there is silent — which is worse.
Checking each: `created_by` and `updated_by` on `owners`, `pets` and
`vaccination_records` were populated for seeded rows and for rows the offline
sync created, and left null by every write through the web form, whose column
list is built in TypeScript and does not include them.

Nothing broke, and that is the point. A column true for some rows and empty for
others answers "which households did this officer register?" with the field
captures alone, silently, and the answer looks complete. Verified by registering
a household through the real form against a live database and reading the row
back: `created_by is null`, beside seeded households that had it.

The loud-failure class was then swept exhaustively and is closed: every
`not null` column in `public` with no default and no generation expression — 32
of them — was checked against whatever writes it. `granted_by` was the only one
nothing supplied. The rest are either core form fields, written by
`apply_sync_operation` (which supplies all five of `sync_operations`' own,
`profile_id` from `auth.uid()`), seed-only reference data, or belong to
`trusted_devices`, which no code touches at all — see §10.9. Worth recording as
a negative result so the next person does not repeat it: after `granted_by`,
there is no second column of that shape waiting.

Migration 015 finishes the sweep on the same reasoning: `nfc_tags.issued_by`
(set by `replace_nfc_tag`, null when a tag was issued the ordinary way),
`nfc_tags.verified_by` (never set by anything — the row recorded `verified_at`
and could not say who confirmed it), `nfc_tags.revoked_by`, and
`archived_by` on owners and pets, where archiving wrote when and why and not
who. Stamped on the TRANSITION, so re-saving a verified tag does not rewrite
who verified it to whoever touched it last, and cleared again when a record is
restored. Two columns are deliberately left alone and the migration says why:
`profiles.deactivated_by`, because a trigger on the table every policy consults
is a cost on every request to fill a column nothing reads, and
`owners.location_verified_by`, because nothing verifies a captured point yet
and filling the actor for an event that never happens is inventing provenance.

Migration 014 fills both from `auth.uid()` in a trigger — `coalesce` rather than
overwrite, unlike 013, because the seed and future migrations legitimately write
rows with no authenticated caller and their attribution has to survive
`db reset`. Two probes in `rls-matrix.sql`, verified by removing the migration:
the author comes back as "nobody recorded".

**Part of that gap is now closed by a suite rather than by hand.**
`pnpm --filter @identipet/web test:e2e:db` runs a small end-to-end suite against
a production build pointed at PostgreSQL, signing in as real seeded accounts
through the real form — there is no development role switcher in that build, so
a session obtained this way carries a real JWT and every policy evaluates
against a real `auth.uid()`.

It is deliberately small. The point is not to re-run 587 tests against Postgres;
it is to run the handful whose ANSWER DIFFERS between the backends, and to keep
running them. Three of the four defects above now have a test that reproduces
them, each verified by putting the defect back:

| Defect                                                | Reverting it fails                                   |
| ----------------------------------------------------- | ---------------------------------------------------- |
| Seed digest hashed the whole `identipet:v1:` payload  | 3 scan tests                                         |
| `issued` tag reported as deactivated                  | the issued-but-unverified test                       |
| Location entitlement (`SECURITY DEFINER` → `INVOKER`) | the "verified household they have just scanned" test |

**The offline outbox is covered there too, and it is the one path with no
browser anywhere in it.** `e2e-db/sync.db.spec.ts` signs in against GoTrue the
way the field app does, gets a bearer token, and posts a batch to `/api/sync` —
which calls `apply_sync_operation`, an INVOKER function, so every policy still
decides. Nothing had exercised that whole chain: `check:db` calls the RPC
directly in SQL with no HTTP request and no token, and the fixtures suite posts
to the route but reaches an in-memory Map where `auth.uid()` does not exist.
Each half was covered and the seam between them was not, which is where this
project has found every one of its defects. It asserts that a household, its
animal and its point land in one batch and read back as a DRAFT from the
register; that a replayed batch returns `duplicate` with the same ids and
creates nothing, three times over; that a location for a household nobody
scanned is refused terminally rather than retried forever; and that the capture
reaches the audit trail attributed to the field worker, without the coordinates.
Its cookies are cleared to nothing, so the bearer token is the only credential
the requests carry — with a session cookie present the assertions would pass and
prove nothing about the path a phone actually uses.

**The mutation checker can now run against this suite.** An entry in
`scripts/mutations.json` carrying `"suite": "db"` runs under
`playwright.db.config.ts` instead of the fixtures config. Until that existed,
the thirty-odd tests asserting that a refusal comes from the DATABASE rather
than from TypeScript mirroring it were the only ones in the repository exempt
from the "break it and see" discipline — the worst possible place for the gap.
Nine guards are checked that way now, all KILLED: that the sync path really
reaches PostgreSQL rather than silently falling back to the in-memory ledger
(most of the suite would still pass if it did); that a synced location is
written to the trail and that its coordinates are not; that the audit trail
reaches the database at all, which the fixtures suite cannot see because it
asserts against an array `record()` pushes to directly; that the seed and the
application agree on what a tag digest is a digest of, which is the first
defect this suite ever found and is invisible to fixtures by construction; that
a scan resolved for field personnel carries no owner contact details, with a
real `auth.uid()` and the real register behind it; that the sign-in lockout
does not name which half of the credential failed; that a dated permission exception is in force
for the whole of the day it is dated; and that the interface stops offering a control when the
exception behind it lapses.

**Until 2026-09-11 a mutant in a MIGRATION was never tested at all.** The checker wrote the mutated
`.sql` file to disk and ran the database suite against a database migrated before the run began, so
the mutant never reached PostgreSQL. A full sweep showed the shape exactly: every database-suite
entry mutating TypeScript KILLED, every one mutating a migration SURVIVED. Those three verdicts were
not fake coverage; they were no test. The checker now re-applies the untouched migration first, to
prove it can be run twice, applies the mutant in one transaction, and re-applies the original
afterwards, stopping the whole run if that restore fails. Re-run with the fix,
`sync-db-audit-redaction` and `stale-write-refused-by-postgres` KILLED. `sync-db-location-audited`
still SURVIVED, which was a real gap: `sync.db.spec.ts` found the entry by household, reason and
actor but never read its action, so a successful capture filed as `location.write_refused` passed.
It now asserts the entry reads "Location captured". The same sweep found `audit-db-written`
untested for a different reason: the permission change its spec relied on now writes its entry
inside SQL, bypassing `record()`, so the spec now exports a report and checks that entry's time.

**The device-facing API is covered as well.** The Expo app never renders a page
of this application — it signs in for a bearer token and talks to
`/api/auth/token`, `/api/scan/resolve` and `/api/pets/search`. Every screen test
here goes through a cookie session instead, so none of them said anything about
that path. `e2e-db/api-device.db.spec.ts` does, and one of its rules can only be
checked here at all: the fixtures build has no auth service and answers 501 to
the whole sign-in endpoint, so the rule that a wrong password and an unknown
address are indistinguishable had no test anywhere in the repository. Writing it
found that the simple half of the rule is structural — both cases reach one
`refuse` call because GoTrue does not distinguish them either — and that the
half which can genuinely break is the LOCKOUT, where "too many attempts for this
account" would confirm the address is real in the one response somebody can
provoke deliberately. The first mutation aimed at that guard reported SURVIVED,
correctly, and the test was rewritten rather than the verdict explained away.

**A dated permission exception was broken at both ends, in opposite directions.** The interface and
the database each evaluate the expiry, deliberately — the policy so a lapsed grant cannot be used,
the session so the interface stops offering the control at the same moment — and
`supabase-session.ts` says as much, adding that if the two disagree the database wins because "a
button that is offered and refused is a bug". Nothing had ever checked whether they agree. The
answer was no, twice over. `profile_capability_grants.expires_at` is a `timestamptz` and the write
put the administrator's `YYYY-MM-DD` straight into it, so PostgreSQL read it as MIDNIGHT AT THE
START of that day and `has_capability` refused from the first second of the day the exception was
meant to cover — "until Thursday" was dead all Thursday. Meanwhile the session rebuilt an instant by
appending `T23:59:59Z` to the stored value, which works on the bare date the FIXTURE store holds but
not on the full timestamp PostgREST returns: the expression became
`"2026-09-04T00:00:00+00:00T23:59:59Z"`, an Invalid Date, and `NaN < now` is false — so every dated
exception was treated by the interface as having no expiry at all, permanently. Together they
produced exactly the failure that comment forbids, in its worst form: the /users screen listing a
permission against somebody's name forever while every request that used it was refused, and the
person seeing an empty audit log rather than a message. The expiry is now an INSTANT, computed once
in `packages/domain/src/grant-expiry.ts` as the end of the stated day in the pilot's timezone
(UTC+8, fixed — the Philippines has no daylight saving), asked through one shared `isGrantExpired`
by both session paths, and rendered back to a date for display. An unreadable value now counts as
EXPIRED: the shipped defect was an unreadable value granting a permission forever, and a control
somebody should have had is visible to an administrator in a way a household's privacy leaking is
not. `e2e-db/capability-expiry.db.spec.ts` asserts both halves together, because either alone can be
satisfied by the wrong fix — "the server allows it" passes if expiry stops being enforced, "the
interface shows it" passes if the interface never checks.

**`check:db` had the same fault, and it is the project's headline gate.** Two of its probes
asserted absolute state: one issued a tag on a seeded animal "which carries no tag in the seed",
and one counted the objects in the photo bucket and expected exactly 1. Both are true of a freshly
reset database and false of one the end-to-end suite has run against — which is the ordinary state
of a working session, since that suite leaves its records behind on purpose. The tag probe then
reported the policy DENYING a write the policy allows, and a gate that goes red for that reason
teaches whoever sees it to distrust the gate. The tag probe now registers its own animal inside the
transaction that rolls back, and the photo probe names the object it just stored instead of
counting the bucket — which is the better assertion anyway, since a bucket-wide count of one is
equally satisfied by somebody else's photograph and a store that silently did nothing. The two
gates have since been run in sequence, `test:e2e:db` then `check:db`, both green.

**Two tests in the end-to-end suite passed once per `db reset` and could not have passed
twice.** They issued a tag on a seeded animal "which has no live tag in the
seed" — true on a fresh reset, and `409 This pet already has a live tag` on
every run after it — and counted rows on an animal whose history the previous
run had already added to. That is exactly the hazard the config's own comment
tells its reviewer to watch for, and it went unnoticed because nothing had ever
run the suite twice without resetting in between. Both now register their own
animal through the ordinary form (`e2e-db/support/records.ts`), which cannot
have been touched before whatever earlier runs did. The suite has since been run
twice back to back with no reset, green both times.

It has its own config and script rather than joining `pnpm test:e2e`, because
Playwright starts every `webServer` in a config whenever any project in it runs
— folding it in would make the ordinary suite require Docker. Same convention as
`check:db` being kept out of `verify`.

Today proved the gap those leave is real, not hypothetical: a defect sat in every row's blind spot
at once — correct policies, correct columns, correct RPC signatures, a passing `check:db` — and
only showed up when a human signed in and scanned a tag.

### 12.1 Run it, before anything else

1. [x] Start Docker and `npx supabase start`. Apply every migration; fix what breaks. — Done. All
       twenty-one applied clean on `db reset`.
2. [x] Run `pnpm check:db`. Target: 100%. Every unauthorised action in the brief blocked at the
       database, not in the application. — 49 of 49 policy probes as of this write-up, up from 36 at
       the start of this section's work, plus 35 schema invariants and 47 sync/tags/storage probes;
       see §12.0 for the probes added along with the fixes.
3. [x] Run `pnpm --filter @identipet/web test:e2e:db`. — The end-to-end suite against PostgreSQL,
       signed in as real seeded accounts through the real form rather than a role cookie, so every
       policy evaluates against a real `auth.uid()`. Forty-five tests covering the paths whose answer
       differs from the fixtures backend, and three of the four defects in §12.0 have a test here
       that was verified by putting the defect back: reverting the seed digest fails three of them,
       reverting the `issued` scan message fails one, and reverting the location fix's
       `SECURITY DEFINER` to `INVOKER` fails another with the defect's exact symptom. Needs Docker
       and a seeded database, like `check:db`, and is deliberately not part of `pnpm test:e2e` —
       Playwright starts every `webServer` in a config whenever any project in it runs, so folding
       it in would make the ordinary suite require a daemon.

4. [x] Set `IDENTIPET_DATA_SOURCE=supabase` and open every screen. — Opened: dashboard, owners
       list, pets list, a pet detail page with its tag section, the household map, all three CSV
       exports (owners, vaccinations-due, pets — each read directly and confirmed against real
       seeded data with the correct BOM and headers), the audit log, and user management. The
       in-memory store throws loudly if anything still reaches for it, so an unwired path is a
       visible error rather than fixture data appearing beside real records — none did, on any
       screen.
5. [x] Sign in as each of the four seeded staff accounts and confirm each sees exactly what the
       capability matrix says. — Signed in as all four: `ana.reyes@cdo.local` (administrator),
       `lito.santos@cdo.local` (veterinary staff), `jonas.uy@cdo.local` (field personnel), and
       `lorna.vergara@cdo.local` (field personnel) — the Field Personnel dashboard rendered
       correctly for her with zero console errors, same as the other three.
       [x] **Upload and view a photograph specifically.** Done, both directions of the capability
       asymmetry. As veterinary staff: uploaded a real JPEG to Bantay's record — 201, EXIF-stripped
       from 762 to 270 bytes, 2 metadata segments removed, written to the private bucket — then
       read it back with the correct content-type and `Cache-Control: private, no-store`. As field
       personnel: the same upload was refused with 403 (`edit_verified_records` missing), while
       reading the photo already on file still succeeded with 200 (`is_active_staff` is the only
       gate on reads). Migration 011's revoke did not break either policy.
6. [~] Repeat the exercise on the field app, signed in, against the same server. — The field app's
   four server-side endpoints (sign-in, pet search, tag issue, sync) were all called directly
   with real bearer tokens against the live database. A full offline batch — register a
   household, register its pet, capture its location, all in one request, then replayed to
   confirm idempotency — applied correctly. A tag was issued for a real pet, and scanning it back
   before verification surfaced the wrong scan message fixed above. Attaching a location to an
   EXISTING verified household as field personnel surfaced the entitlement defect fixed above,
   confirmed both broken and then fixed against the live database. `correct_vaccination` and
   `replace_nfc_tag` — the two RPCs left untested after that pass — were since exercised too,
   end to end through the real browser UI as an administrator: a tag replaced and its replacement
   verified, a vaccination record corrected with the original retained and marked. Neither showed
   a defect.

   **The Expo app itself has since actually run**, in `expo start --web` (`react-native-web`,
   `react-dom` and `@expo/metro-runtime` added to `apps/mobile/package.json` for exactly this).
   Metro bundled it clean, and every screen rendered with zero console errors: the scan screen
   correctly reported "This phone cannot tap-to-scan — it needs NFC hardware and a build that
   includes it" — `checkNfc()`'s `unsupported` fallback in `src/nfc.ts`, working as written, on a
   real running instance rather than only by inspection. Signed in as `jonas.uy@cdo.local` through
   the app's own Settings tab and sign-in form — the first time that screen has ever run, not
   just its endpoint via `curl`. Looked up the seeded test tag by hand-typed code (the same
   fallback path a real phone without NFC, or a tag typed off a printed QR, would use) and got
   Bantay back correctly, **without owner contact details** — the field-personnel redaction
   enforced correctly through the app's own UI. Registered a household and an animal offline
   through the Capture screen; the outbox auto-synced against the live server with zero manual
   action, and a direct query against `public.owners` afterward confirmed the row landed for real,
   `registration_status: draft`, exactly as documented. Zero defects found in any of it.

   One thing this run needed and is worth recording: `expo start --web` runs the app's own fetch
   calls through an actual browser, which enforces CORS — a native build does not. The web app has
   no `Access-Control-Allow-Origin` on `/api/auth/token` (rightly; a native app is the only client
   that needs it, and CORS is not a control this project relies on), so the browser blocked the
   request outright. Rather than loosen the server's CORS posture to suit a testing method the
   production app will never use, a throwaway local relay (`cors-proxy.mjs`, in the session
   scratchpad, never committed) forwarded to the real server with permissive headers added only on
   that relay. Genuinely NFC-dependent behaviour — actually reading or writing a tag over the
   radio — is a hardware limitation `--web` cannot touch at all and remains exactly as unverified
   as before. **What plainly does remain unverified**: any physical NFC operation, `expo-secure-store`
   specifically (web's `localStorage` shim stood in for it here, which is not the same code path),
   and anything native-only (camera capture, GPS, gallery picker) that a browser's own permission
   model does not exercise the same way a phone's does.

7. [x] **Leave a browser tab idle past the access-token lifetime, then use the map.** Measured
       directly rather than left as a guess: `jwt_expiry` was dropped to 60s, the stack restarted,
       and — from one signed-in tab, with no page navigation in between, so `proxy.ts` never ran —
       an API call was made once immediately (403, correctly authenticated) and again 80 real
       seconds later. Still 403, not 401. `getSupabaseViewer()` calls `supabase.auth.getUser()`
       directly inside the API route, and a Route Handler (unlike a Server Component) CAN write
       cookies, so that call refreshes the token and persists the new one on its own — the proxy's
       `/api/*` exclusion, real and still mutation-tested as `proxy-excludes-api`, turns out to
       matter only for the dev-session cookie, not for the Supabase refresh path. `jwt_expiry` was
       restored to 3600 and the stack restarted again afterward. This was checked at the API layer;
       an actual browser tab left idle for a full hour with the map open is the closer-to-real-usage
       version nobody has run yet, but the mechanism itself is now demonstrated, not assumed.

### 12.2 Remove the development session

It is currently GATED, not gone: `DEV_SESSION_ENABLED` is false whenever the data source is
Supabase, so the cookie, the role switcher and the `x-identipet-dev-role` header all stop working
together. That is the right mechanism for a build that must still run on fixtures for its tests, and
it is not the right thing to ship.

6. [x] Confirm the gate holds: with `IDENTIPET_DATA_SOURCE=supabase`, a request carrying only
       `x-identipet-dev-role: administrator` must be refused. — Done, and made permanent rather than
       performed once. `e2e-db/dev-session-gate.db.spec.ts` sends the header alone, cookie jar
       emptied, at the scan endpoint, pet search, tag issuance and a protected page, for every role
       the switcher accepts, and asserts each is refused; it covers the `identipet_dev_role` cookie
       as well as the header, since item 7 warns that leaving either is a way in. It also asserts
       the counterfactual, which is what makes the rest mean anything: the SAME scan answers 200 to
       a real bearer token in the same build, so the refusals are the header being ignored rather
       than the register being down. A check performed by hand once, before the last change anybody
       makes, is a check that expires — and what it guards against is a header that grants
       administrator to whoever sends it. One measured detail so nobody hunts it later: the
       protected page answers 307 to `/sign-in` and the server ALSO logs `Error: listOwnersPage` on
       that request, because a layout and the page inside it render in parallel in the App Router,
       so the page's read begins before the layout's redirect wins and RLS refuses it for having no
       `auth.uid()`. The redirect is therefore not what stops that read — the policies are, which is
       the right order and the reason that log line is noise rather than a leak.
7. [ ] Then delete it outright — `viewerFromDevHeader`, the cookies in `src/proxy.ts`, the role
       switcher in the header, and the field app's role chips. All of them together; any one left is
       a way in. Read this whole item before planning it, because the cost and the risk are both
       different from what that line implies. WHAT IT WOULD COST: fixtures mode has no
       authentication of any kind — there is no auth service to ask, `/api/auth/token` answers 501,
       and the dev session IS how a viewer is identified — so deleting it does not leave fixtures
       mode with weaker sign-in, it leaves it with none, and the 675-test fixtures E2E suite cannot
       run at all. Doing it properly means either retiring fixtures mode outright or moving those
       675 tests onto PostgreSQL, trading a deterministic suite for one that needs Docker on every
       run. That is a decision about how this project is tested, not a tidy-up before deployment.
       WHAT THE RISK IS: smaller than "a way in" suggests, and now measured rather than argued.
       `DEV_SESSION_ENABLED` is `DATA_SOURCE === "fixtures"` and fixtures mode reads memory, so a
       forged `x-identipet-dev-role` header reaches seeded fakes and nothing else. Fixtures is the
       DEFAULT, so the misconfiguration worth worrying about is a deployment that forgets
       `IDENTIPET_DATA_SOURCE` entirely: it boots, it serves, the switcher works, and everybody is
       an administrator over invented data — embarrassing, and not a disclosure. It would stop being
       merely embarrassing the moment one `.supabase` module were imported somewhere that does not
       check `DATA_SOURCE`, because the same forged header would then read live households, and
       nothing would have caught it: the fixtures suite never sets the variable so the call is never
       taken, and the database suite always sets it so the gate is never exercised.
       `tests/unit/fixtures-cannot-reach-postgres.test.ts` now enforces it — it DISCOVERS the six
       PostgreSQL-backed modules rather than being handed a list, and fails if any is imported by
       anything but its own dispatcher or if a dispatcher stops asking `DATA_SOURCE`.
       `backend-parity.test.ts` does not cover this: it works from a hand-written list of four
       seams, and `audit/record` and `location/access` are not on it. So the honest ordering is that
       this item is no longer the most urgent thing on the list, and the property that makes it safe
       to defer is now enforced instead of asserted. Delete the switcher when fixtures mode is
       retired, and use item 6's spec to confirm the deletion landed.

### 12.3 Decisions the pilot owner must make, not the code

8. [ ] **Lock tags, or not.** The field app offers it and defaults to off. A locked NTAG215 is
       permanently read-only, so a collar recovered from a deregistered animal is scrap rather than
       stock. An unlocked tag is not unprotected — a rewritten one stops resolving and reports as
       unknown, which is visible.
9. [ ] **Accept or replace `react-native-nfc-manager@4.0.0-beta.7`.** It is a pre-release, and it is
       the only version that can load: v3 supports only React Native's legacy architecture, which
       Expo SDK 57 removed outright.
10. [ ] Agree a data-retention and deletion policy before any real owner data is entered.
        Photographs need their own answer: replacing one deletes the previous bytes outright, which
        is the only hard delete in the system.
11. [ ] Obtain written sign-off that consent language and privacy handling meet local requirements.
        Three separate consents exist — household location, photographs, and registration itself.

### 12.4 Infrastructure

12. [ ] Verify no `NEXT_PUBLIC_*` variable contains a secret. Run `pnpm check:bundle` **in the
        deployment environment**, with the real variables set — its strongest rule matches the
        VALUES of the secrets actually present, so on a machine with an empty environment it
        silently proves less. It says so in its own output.
13. [ ] **Set `SUPABASE_SERVICE_ROLE_KEY` server-side.** The PROVING half is already done and
        stays done: `e2e-db/staff-accounts.db.spec.ts` creates an account through the real screen
        against the real auth server — which is what reaches `createAdminClient()` — and then signs
        in as that person with the one-time password the screen showed. It runs in `test:e2e:db`,
        so the code path cannot rot unnoticed. What is left here is setting the variable in
        whatever environment the pilot actually runs in, which is a deployment action and not
        something this repository can do or check for you.
        This became a real runtime dependency only recently: until staff-account administration
        existed, `createAdminClient()` had no callers at all, so a deployment could omit the key
        entirely with nothing to show for it. Creating an account and resetting a password both need
        it now, because Supabase Auth owns `auth.users`, no application role may write that table,
        and so there is no version of those two features that Row Level Security could carry
        instead. The failure mode is late and quiet, which is why this is a checklist item and not a
        note — the application boots, every screen works, sign-in works, and the first person to
        find the omission is an administrator adding their first colleague. `createAdminClient()`
        throws a message naming the missing variable, so it is obvious once reached; reaching it is
        what takes weeks. It is a ROOT credential: server-side only, never a `NEXT_PUBLIC_` name,
        never in the client bundle. Item 12 is the check for that, and `pnpm check:root-credential`
        in `verify` keeps its use confined to `auth.admin` operations.

14. [x] **All five rate limiters share one store.** — Done. Scanning
        (`/api/scan/resolve`), syncing (`/api/sync`), sign-in (`lib/auth/attempts.ts`), tag issuance
        (`/api/tags/issue`) and pet search (`/api/pets/search`) held their windows in process
        memory, which was honest for a single-instance pilot and wrong beyond it: each instance
        granted its own full allowance, multiplying the effective limit by the instance count, and a
        restart forgot every window. Sign-in mattered most, being the only thing between a guessable
        address and unlimited password attempts. This item said "three" until
        `tests/unit/rate-limiters.test.ts` was written and counted them, and migrating three while
        leaving two is the failure that reads as done. Against PostgreSQL the windows now live in
        `rate_limit_windows`, behind `rate_limit_consume` and `rate_limit_signin`;
        `lib/rate-limit/limiter.ts` is the ONLY module that may construct a limiter, and that test
        now fails if a second construction site appears or an endpoint stops asking. Only the
        storage changed: `supabase/tests/rate-limit.sql` runs the same window semantics the unit
        tests run, and `pnpm check:rate-limit-parity` compares the budgets in the database against
        the constants in `@identipet/domain`, because a rule written once in TypeScript and once in
        SQL is a rule that drifts. Neither of those says the APPLICATION is wired to any of it, so
        `e2e-db/rate-limit.db.spec.ts` scans past the budget against the real server and asserts the
        429 and its `Retry-After` — until it existed, every database test passed just as happily
        against a build whose limiter had been deleted, because none of them ever asked an endpoint
        to say no. Three decisions are worth knowing before changing any of it: the
        budgets live in SQL rather than being passed in, because a limit the caller chooses is not a
        limit; the KEY is derived from `auth.uid()` rather than supplied, or any signed-in member of
        staff could exhaust a colleague's budget by naming their profile id; and the sign-in bucket
        is keyed by a SHA-256 of the address, so the table never becomes a list of who has tried to
        sign in. A missing migration fails CLOSED and loudly, while a transient database fault fails
        OPEN — every endpoint behind these limiters needs the same database, so refusing first would
        only change the error message.

15. [ ] Serve over HTTPS. Web NFC, geolocation, the camera and service workers all require a secure
        context, so four separate features fail quietly without it.
16. [ ] Move every header in `next.config.ts` into the CDN or proxy configuration if static hosting
        is used — `headers()` is not emitted by a static export, and neither are Route Handlers or
        Server Actions.
17. [ ] Agree a backup and restore procedure, and rehearse a restore.

### 12.5 Hardware and data

18. [ ] Complete the physical NFC checklist (§8) on the actual pilot hardware, including the
        field app sign-in checks and the write-and-lock checks.
19. [ ] Build the field app as a custom development build and exercise capture, photographs,
        location and provisioning on a real device. Expo Go cannot reach NFC.
20. [ ] Replace the drawn barangay geometry with survey-precision boundaries from the city's own
        GIS office, and then decide what pilot-area validation should DO. Migration 034 loads the
        NAMRIA/PSA v03 outlines and the form warns against them, but 13 of 80 still have a median
        edge over 100 m, so they cannot adjudicate a household near a line.
        `is_within_pilot_area()` is still called by nothing.
21. [ ] Measure the acceptance targets on the real pilot network, not a laptop. The two-second
        scan-to-status budget is the one most likely to move.
22. [x] **Make a write and its audit entry commit together.** The FOUR PERMISSION WRITES now do:
        `set_profile_role_audited`, `set_profile_active_audited`,
        `upsert_capability_grant_audited` and `remove_capability_grant_audited` each write the row
        and call `record_audit` in one transaction. Those first because an unaudited permission
        change is the worst case an audit trail exists to catch — somebody gains an ability and
        nothing says who gave it to them. Three things are worth knowing before extending this to
        the rest. A TRIGGER cannot do it: the entry carries a reason typed by a person and an action
        name finer than "an update happened", and the usual answer — a transaction-local setting the
        trigger reads back — is impossible through PostgREST, where each table write is its own
        transaction with no way to run a `SET` in front of it. So every remaining write must move
        into a function; there is no shortcut, and that is the whole cost of this item. The
        SNAPSHOTS are passed IN rather than rebuilt in SQL: their shape is a convention owned by
        `toSnapshots`, and rebuilding it in SQL makes one rule with two spellings, where the half
        that drifts is the audit trail. And the audit is written by the WRITES layer in BOTH
        backends now, not by the action, so the two trails cannot come to differ in shape or in
        whether they exist — the write also decides the entity table and row, so a role change
        cannot be filed against the wrong one. `schema-invariants.sql` proves both directions,
        including the half no request can reach: a failed audit entry takes the change with it.
        ARCHIVING now does too, through `set_owner_archive_audited` and `set_pet_archive_audited` —
        second because archiving is this project's substitute for deletion, so a record vanishing
        from every search with nothing saying who removed it is the event somebody would come
        looking for. Those return an OUTCOME rather than the row: the caller's column list carries a
        join, and rebuilding its nested shape in SQL would duplicate something the query owns, so
        the caller re-reads through the select it already had. That second trip is a READ; what had
        to be atomic already was. The probes cover the interaction worth knowing about —
        `archive_keeps_households_whole` raises INSIDE the function, so an archive the database
        refuses takes its audit entry with it rather than recording something that never happened.
        OWNER create and update now do too, through `create_owner_audited` and
        `update_owner_audited`; the owner invariant probes force an actual audit-table constraint
        failure after the update, proving the change rolls back with its missing entry. Pet create
        and update now do too, through `create_pet_audited` and
        `update_pet_audited`; their invariant probes likewise force the audit-table constraint to
        reject the second half and prove the animal row rolls back. Vaccination creation and
        correction now use `create_vaccination_audited` and `correct_vaccination_audited`; the
        latter keeps its existing original-archive/replacement transaction and folds the audit
        entry into it. Tag issue, verification, replacement and deactivation now do too, through
        `issue_nfc_tag_audited`, `verify_nfc_tag_audited`, `replace_nfc_tag_audited` and
        `deactivate_nfc_tag_audited`; the rollback probes force each audit insert to fail after the
        corresponding tag change and prove the prior tag state remains. Photo paths now do too,
        through `set_pet_photo_path_audited`: storage cannot join PostgreSQL's transaction, but the
        pointer that makes an object reachable and the event explaining it either commit together or
        leave the prior pointer intact. Every register write reachable from the application now has
        this property; those probes have now run against a database rebuilt from scratch, and pass. Verifying that work found two gaps, both fixed: in fixtures mode the web action's location change wrote no audit entry at all and the sync path's entry said "captured" even for a replacement, so both now go through `recordFixtureLocationAudit`, which mirrors `write_household_location`; and in PostgreSQL, moving the entry into that function had dropped the "synced from a device" reason, so it now takes `p_reason`, `apply_sync_operation` passes it, and `location-audit-reason.test.ts` keeps that SQL literal equal to `SYNCED_LOCATION_REASON`.

**Until every box above is ticked, this build is for localhost evaluation only.**

Mobile sync logs upload to `/api/sync-logs` at up to 60 batches per staff account per minute. Exports allow 10,000 rows per CSV. Add `from` and `to` (UTC dates in YYYY-MM-DD, exclusive end) to select a shorter period.
