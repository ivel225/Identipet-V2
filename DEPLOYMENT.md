# Deploying IdentiPet

The order to do things in, what only the pilot owner can decide, and what the system now refuses to
let you get wrong.

`HANDOFF.md` §12 is the reasoning behind each item — why it matters, and what was found when it was
first tried. This file is the runbook. Where they disagree, §12 is the argument and this is the
sequence.

---

## What changed when the go-ahead was given

The server now **refuses to start** on a deployment that is unsafe, rather than serving pages that
look correct. `src/lib/deploy/preflight.ts` runs from `instrumentation.ts`, which Next.js calls once
per server instance and awaits before any request is handled. In production it stops the process if:

| Fault                                          | Why it would otherwise go unnoticed                                                                                                                                                                                                       |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IDENTIPET_DATA_SOURCE` is not `supabase`      | It defaults to fixtures. The app boots and serves a register of **invented households** that staff would read as real.                                                                                                                    |
| The development session is enabled             | It grants a role to whoever sends a header.                                                                                                                                                                                               |
| `NEXT_PUBLIC_SUPABASE_URL` is unset            | No database to read.                                                                                                                                                                                                                      |
| `SUPABASE_SERVICE_ROLE_KEY` is unset           | Audited corrections and staff account creation fail later, at the worst moment.                                                                                                                                                           |
| A `NEXT_PUBLIC_*` variable looks like a secret | Every `NEXT_PUBLIC_` value is compiled into the JavaScript every visitor downloads. Checked by name **and** by decoding the token's `role` claim, because `NEXT_PUBLIC_SUPABASE_KEY` holding a service-role key sounds entirely innocent. |
| `IDENTIPET_E2E=1` against a real database      | That flag reopens the role switcher inside a production build. It belongs only to the test harness, which runs on fixtures.                                                                                                               |

It reports **every** fault at once, not the first, so a misconfigured deployment is fixed in one
attempt rather than one restart per mistake.

`apps/web/.env.production.example` names every variable, which are public by design, and which must
never be. `pnpm check:deploy-env` holds the two together: it fails if the gate can refuse to start
over a variable the template does not mention. The template was written first with a sentence the
gate did not honour, which is the drift that check exists for.

---

## The sequence

### 1. Decisions that are not the code's to make

These block the pilot, not the build. §12.3 has the detail.

- [ ] **Lock tags, or not.** A locked NTAG215 is permanently read-only: a collar recovered from a
      deregistered animal becomes scrap rather than stock. The field app defaults to off.
- [ ] **Accept or replace `react-native-nfc-manager@4.0.0-beta.7`.** It is a pre-release, and the
      only version that loads on Expo SDK 57.
- [ ] **Agree a data-retention and deletion policy** before any real owner data is entered.
      Photographs need their own answer — replacing one deletes the previous bytes outright, the
      only hard delete in the system.
- [ ] **Written sign-off that the consent language meets local requirements.** Three consents
      exist: household location, photographs, and registration itself.

### 2. Infrastructure

- [x] **A Supabase project**, and every migration in `supabase/migrations/` applied to it in order.
      **Done 2026-09-12**: project `identipet` (`vsnusxvqqvdzdcgosazf`, ap-northeast-1, PostgreSQL
      17.6), all forty-three applied by `supabase db push` against an empty database. `seed.sql` was
      NOT applied and must not be — it holds invented households, and a register that opens with
      five fictional families in it is one nobody can trust the shape of. The migrations carry
      reference data only: the vaccine catalogue and the barangay geometry. Verified afterwards with
      `supabase db diff --linked`, which reports only a `citext` rendering artefact on
      `owners_email_check` — do not apply it, since casting that column to `text` would make the
      address pattern case-sensitive.

- [ ] **Secrets in the host's secret store**, from `.env.production.example`. Never in a file in the
      repository: `.env.local` is gitignored, `.env.production` is not, and a key committed once is
      a key that must be rotated.
- [x] **HTTPS.** Not optional — Web NFC, geolocation, the camera and the service worker all require
      a secure origin, so on plain HTTP the scan page silently does nothing. Vercel serves HTTPS on
      every deployment, so this came for free; a custom domain inherits it.
- [x] **Security headers.** Declared in `next.config.ts` and served by the Next.js server, which
      Vercel runs. Confirmed intact against the live origin on 2026-09-13 by the probe below, which
      is the only way to know a proxy has not stripped them.
- [ ] **Run `pnpm check:bundle` in the deployment environment**, with the real variables set. Its
      strongest rule matches the _values_ of the secrets actually present, so on a machine with an
      empty environment it silently proves less — it says so in its own output.
- [ ] **A backup and restore procedure, rehearsed.** See below.

### 2a. Hosting on Vercel

`vercel.json` lives at the **repository root**, not in `apps/web`, and that is the whole trick.

Linking the project from inside `apps/web` looks right and fails: Vercel then uploads only that
directory, never sees `pnpm-workspace.yaml`, falls back to `npm install`, and npm cannot resolve
`workspace:*` —

    npm error Unsupported URL Type "workspace:": workspace:*

So the project is linked at the root, with `installCommand` and `buildCommand` naming the workspace
explicitly and `outputDirectory` pointing into `apps/web/.next`. That way the whole monorepo is
uploaded, pnpm installs from the root, and `@identipet/domain` resolves.

**Region.** `hnd1` (Tokyo), because the database is in `ap-northeast-1`. Every page in this
application is server-rendered and talks to PostgreSQL, so a server on the other side of the world
pays that round trip on every request — and the pilot has a two-second budget to meet on a field
connection. Put the compute next to the data. On a Hobby plan only one region is available; check
that it took effect rather than assuming.

**Deployment comments must be off.** With the Vercel Toolbar's comments enabled, every deployment —
preview and production alike — builds successfully and then fails while uploading:

    Cannot patch preview comments when immutable static file upload is enabled.
    Upgrade to next@v16.3.0-canary.32 or newer to resolve this.

The advice there is stale: this project is on Next 16.3.3, well past the canary it names, and the
failure persists regardless. It is a project setting, and on a fresh project both flags are `null`,
meaning "inherit the team default" — which is on. Turn them off in **Project Settings → Vercel
Toolbar**, or set them directly:

```bash
curl -X PATCH "https://api.vercel.com/v9/projects/<project-id>"   -H "Authorization: Bearer $VERCEL_TOKEN" -H "Content-Type: application/json"   -d '{"enablePreviewFeedback": false, "enableProductionFeedback": false}'
```

Worth knowing before it costs an afternoon: the build log says `Build Completed` immediately before
the error, so it reads like a flake worth retrying rather than a setting worth changing. It was
retried four times here.

**The build cache must be off.** The second production deployment failed with 74 copies of

    Module not found: Can't resolve '@identipet/domain'

on code that had built cleanly an hour earlier. The difference was one line of the log: `Restored
build cache from previous deployment`, followed by `pnpm install` reporting "Already up to date" in
1.3 seconds. The restored `node_modules` did not carry the link to the workspace package, and pnpm,
seeing its own bookkeeping intact, did not recreate it. The first deployment had worked only because
it had no cache to restore.

`VERCEL_FORCE_NO_BUILD_CACHE=1` is therefore set on Production. Every build now logs `skipping build
cache step` and installs for real, about twenty seconds longer. A one-off `vercel deploy --force`
also works, but only once — the next plain deploy restores the same cache and fails the same way,
which is exactly how this was found.

**Project settings in the Vercel dashboard**

- **Root Directory: `apps/web`.** This is a pnpm workspace; Vercel detects that and installs from
  the repository root, which is what makes `@identipet/domain` resolve.
- **Framework: Next.js**, detected. Do not set a custom build command — `next build` is what the
  repository's own `pnpm build` runs.
- **Node: 22.x or later.**

**Environment variables**, from `.env.production.example`, set for **Production _and_ Preview**:

| Variable                        | Value                                                    |
| ------------------------------- | -------------------------------------------------------- |
| `IDENTIPET_DATA_SOURCE`         | `supabase`                                               |
| `NEXT_PUBLIC_SUPABASE_URL`      | the project URL                                          |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the anon key — check its `role` claim really says `anon` |
| `SUPABASE_SERVICE_ROLE_KEY`     | the service-role key. Never with a `NEXT_PUBLIC_` prefix |

Leaving any of them out does not produce a half-working site. The preflight gate refuses to start
and every request returns 500 — deliberately, because the alternative is a server quietly presenting
invented households as the register. If the first deployment 500s on every route, read the runtime
logs: the gate names exactly what is missing.

**Preview deployments deserve a decision.** Every pull request gets a URL, and with the same
variables that URL reaches the real database holding real household addresses. Either give Preview
its own Supabase project, or turn Preview deployments off. A preview environment is not a lesser
environment when it is pointed at production data.

**Headers survive.** They are declared in `next.config.ts` and emitted by the Next.js server, which
Vercel runs — this is not a static export, so nothing needs restating in a CDN. Confirm it anyway
with the probe below; that is what it is for.

**A custom domain** gives HTTPS automatically, which Web NFC, geolocation, the camera and the
service worker all require. The `.vercel.app` domain is also HTTPS and fine for testing.

**Deployed 2026-09-13.** Project `identipet1/identipet`, production at
`https://identipet-two.vercel.app`. `pnpm check:deployment` against that origin passes every rule:
ten register endpoints refuse an anonymous caller with 401, none leaks a row in its refusal body, a
forged `x-identipet-dev-role: administrator` header is ignored, and the security headers survived.

`/sign-in` answering 200 is itself evidence the deployment is on the real database: that page exists
only in Supabase mode and redirects away under fixtures. The preflight gate let the server start,
which means all four variables are present and correct.

### 2b. The first administrator

A freshly migrated project has **no accounts at all**, and it cannot create one for itself. The
policy that guards `public.profiles` is `profiles_admin_insert`, which requires
`has_capability('manage_users')` — a capability that comes from being an active administrator. With
zero profiles, nobody holds it, so the ordinary staff-creation screen has nothing to let anybody in
through. That is the correct design and it means the first account is a bootstrap.

It is deliberately two steps, and the split matters: the password never passes through anything but
the person choosing it.

**1. Create the auth user.** Dashboard → Authentication → Users → Add user. Use the real address
the office will sign in with, set the password there, and tick "Auto Confirm User" — without
confirmation the account exists and cannot sign in.

**2. Give it a profile, in the SQL editor.** Substitute the address and the name:

```sql
insert into public.profiles (id, display_name, role, active)
select id, 'Ana Reyes', 'administrator', true
from auth.users
where email = 'ana.reyes@cagayandeoro.gov.ph'
on conflict (id) do update set role = 'administrator', active = true;
```

It looks the id up by address rather than asking you to copy a UUID, and it is safe to run twice.

**Then stop using the SQL editor.** Every subsequent member of staff is created through User
Management in the application, which writes an audit entry naming who created them and shows a
one-time password once. A profile inserted by hand has no such entry, so the register's own history
would begin with an account nobody can account for.

**Verify it worked** by signing in as that account and opening User Management. If the page refuses,
the profile row is missing or `active` is false; if sign-in refuses, the auth user was not confirmed.

### 3. Hardware and data

- [x] **The physical NFC checklist (§8) on the pilot hardware.** Both the WEB app's scan path
      (2026-09-12) and the FIELD app's native NTAG215 workflows (offline blank-tag numbering, write,
      confirmation, reconnect sync, and tapping a registered tag to open its animal) have been verified
      on a real Android Galaxy A53 against a physical NTAG215 tag (tags left rewritable; permanent lock
      remains off by default).

  **Building the field app with EAS** (Expo project `@imelmar1/identipet-field`). From
  `apps/mobile`, logged in with `npx eas-cli login`:
  - `npx eas-cli build -p android --profile preview` — an installable APK for staff phones.
  - `npx eas-cli build -p android --profile production` — an app bundle (`.aab`) for the Play Store.

  Both profiles set `EXPO_PUBLIC_API_URL=https://identipet-two.vercel.app` in `eas.json` and sign
  with the city's key through `credentialsSource: "local"`. That reads a gitignored
  `apps/mobile/credentials.json`, regenerated from `~/.gradle/gradle.properties` and never
  committed. The keystore is sent to Expo's build worker for each build and is not stored in Expo's
  credential service. The root `.easignore` keeps secrets, env files and `artifacts/` out of the
  uploaded archive; it replaces every `.gitignore` for EAS, so add new secret patterns to both.

  A local build gives the same signed APK without Expo: `gradlew assembleRelease` in
  `apps/mobile/android`, which reads the server address from `apps/mobile/.env.production`.

  **Release order: the website and its migrations go live BEFORE the new APK reaches a phone.** The
  field app links queued collar tags by tag ID through `POST /api/tags/:id/link` (migration 064). A
  server without that route answers 404, which the phone treats as final: the link is marked failed
  and never retried. So: apply the migrations, deploy the website, check the route answers (a
  signed-in request for an unknown tag gives 404 with a message, not the framework's page), and only
  then build and install the APK.

- [ ] **Survey-precision barangay boundaries** from the city's own GIS. The current outlines are
      drawn approximations, fine for a pin's neighbourhood and not for a boundary dispute.
- [ ] **Measure the acceptance targets on the pilot network**, not a laptop. The two-second budget
      was measured over loopback and again under a throttled profile; neither is a field connection.

---

## Before you give anybody the URL

```bash
pnpm check:deployment https://your-deployment
```

It probes the live origin **with no credentials**, as a stranger would, and exits non-zero if
anything is wrong. Ten endpoints that return register data must refuse; a refusal that still
mentions `ownerName` or `coordinates` in its body counts as a failure, because
`/api/map/households` once answered 200 with every household's position to an anonymous request. It
also sends a forged `x-identipet-dev-role: administrator` header, which must be ignored, checks the
security headers survived whatever proxy sits in front, and looks at the sign-in page for the tells
of a server accidentally running on fixtures.

None of that can be established locally. The code is identical whether a proxy strips the headers,
an environment variable is missing, or somebody set `IDENTIPET_E2E` to get a build out — only the
live origin can be asked.

What it does NOT prove: that a signed-in field officer sees the right subset. That is `pnpm
check:db`, against the database's own policies.

---

## Backup and restore

Nothing in this system is deleted — archives are soft, corrections supersede rather than overwrite —
so the thing a backup protects is the whole history, not just the current rows.

**What must be backed up**

1. **The database.** Supabase's own scheduled backups, plus a `pg_dump` written somewhere the
   database's own failure cannot reach.
2. **The photograph bucket.** Separate from the database, and not covered by a `pg_dump`. A restored
   database with no photographs leaves every animal's record pointing at bytes that no longer exist.
3. **The migrations**, which are in the repository and are how an empty database becomes this one.

**Restoring**

```bash
# Into an EMPTY project. Restoring over a live one merges rather than replaces.
supabase db reset --db-url "$TARGET"     # applies every migration in order
psql "$TARGET" < backup.sql              # then the data
```

**Rehearse it before going live, not after.** Restore into a scratch project and check three things:
a household's location still resolves for somebody entitled to see it, a seeded tag still scans, and
the audit log still holds the entries that were there before. An untested backup is a belief.

---

## Verification status, honestly

Run before the go-ahead, all green: **1298 web unit tests, 225 mobile, 96 database end-to-end, 761
fixtures end-to-end, 140/140 mutants killed, 12 static checks, production build.**

Two caveats as of this writing, neither a defect in the application:

- **The full suite has not been re-run since the deployment-preflight code was added.** `pnpm
install` cannot complete while the Expo bundler holds `node_modules`, and the web test runner
  needs that install to resolve `react-dom`. The preflight module typechecks and its own tests are
  written; they have not been executed. **Run `pnpm verify` with the bundler stopped before
  deploying.**
- **NFC is verified on hardware — for the web app, and only there.** On 2026-09-12 the pilot owner
  scanned a real NTAG215 with Chrome on an Android phone: the permission prompt appeared, denying it
  showed the permission-denied state rather than crashing, a registered tag opened the correct pet,
  and an unregistered one reported "unknown". That is the journey from collar to record proved end
  to end on hardware for the first time.

  **The FIELD APP's own NFC is still unverified**, and it is a different code path — the web app uses
  the browser's `NDEFReader`, the field app uses `react-native-nfc-manager` compiled into the build.
  It also does something the web app cannot: WRITE a tag. The APK exists with the permission in its
  manifest; it has not been installed on a phone, so neither its read nor its write path has touched
  a chip.

- **The offline round trip is verified on hardware.** Also 2026-09-12: a capture made with no
  connection on the Expo build queued on the device and drained to the server on reconnect. This was
  the largest thing the automated suites could only test in halves — they can prove the queue's
  logic and the sync endpoint's idempotency, and neither can turn a radio off.

---

## Not in this release

Deliberate, and each is a decision rather than an omission — see `HANDOFF.md` §10 and §11.

- The development role switcher still exists in fixtures mode. §12.2 item 7 explains why deleting it
  is a decision about how this project is tested, not a tidy-up: fixtures mode has no authentication
  at all, so removing the switcher removes the 675-test fixtures suite with it. It cannot reach a
  real database — `tests/unit/fixtures-cannot-reach-postgres.test.ts` enforces that by discovering
  the PostgreSQL-backed modules rather than trusting a list — and the production build now refuses to
  start if it is ever enabled.
- Editing records, restoring from the archive, CSV export, the audit log and user management are
  console work. The field app does not carry them.
