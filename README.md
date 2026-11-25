# IdentiPet

A pet registry for a City Veterinary Office, built for a pilot in **Cagayan de Oro City**. Staff
register households and their animals, issue NFC collar tags, record vaccinations, and identify a
found animal by tapping its tag.

> ## Deployment status
>
> Deployment was approved on **2026-09-12**. See [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the live
> runbook (Vercel + Supabase + Android release builds) and [`HANDOFF.md`](./HANDOFF.md) §12 for the
> reasoning and preflight safety gates. Complete the pilot owner policy sign-offs in
> `DEPLOYMENT.md` §1 before entering real citizen data.

## What state it is in

Working, on either of two backends chosen by `IDENTIPET_DATA_SOURCE`: in-memory fixtures (the
default) or PostgreSQL. **It has served real requests against a live database**, signed in through
the actual form as all four seeded staff accounts, covering every distinct role.

What that covers today: every screen, all three CSV exports, photograph upload and read-back against
the private Storage bucket in both directions of its capability check, a full offline sync batch
applied and replayed idempotently, and the field app itself driven through its own sign-in, scan,
capture and outbox — not `curl` standing in for it.

Staff accounts are administered from inside the application. An administrator can create an account
and reset a password; anybody signed in can change their own. Credentials are generated rather than
chosen, shown once, and never written to the audit log — the `auth.users` row needs the service-role
key, and the profile row deliberately does not, so the `manage_users` policy rather than the
application decides who may create staff.

### What is NOT verified

- **Permanent tag locking and broad device coverage.** Physical NTAG215 NFC read, write, and
  offline blank-tag numbering have been verified on an Android Galaxy A53 against a real tag (both
  the web scan path and the native field app). Permanent tag locking remains intentionally untested
  and off by default until the pilot owner decides whether tags should be locked.
- **The real `expo-secure-store` path**, camera, gallery and GPS prompts. The field app ran in
  `expo start --web`, where a browser substitutes `localStorage` and its own permission model.
- **Password recovery a staff member can start themselves.** There is no email in this deployment,
  so recovery is an administrator reset handed over in person. `HANDOFF.md` §10.8.
- **What revocation means on a phone that is switched off.** Device revocation itself is built and
  covered: an administrator cuts a device off, its next request is refused, and its cached pages are
  emptied when it lands on the sign-in page. What is NOT claimed is that a handset sitting in a
  drawer is wiped — nothing runs there, and a localhost pilot has no push channel. `HANDOFF.md`
  §10.9.

### Why this is stated so carefully

Running the application against a real database found **six defects that every static check and
every end-to-end test had missed**, because those tests run on fixtures, which have no policies. The
worst: field personnel could never capture a location for a _verified_ household however validly
they had scanned it — invisible to an administrator or veterinary-staff account, because both
satisfy the policy on their own and mask the missing branch. `HANDOFF.md` §12.0 has all six.

One of the six was found by that new suite rather than by a person: permission exceptions — the
brief's mechanism for granting a capability outside a role — had never recorded a single row against
PostgreSQL, because a `not null` column was never supplied. The screen said so plainly and nobody had
ever seen it, since every test of that feature runs on fixtures where the column does not exist.

Two more came from asking a different question — not "does this pass?" but "would this fail if the
thing it guards were removed?" Two service-worker tests asserting the brief's caching rules stayed
green with the rule deleted; an allow-list was quietly doing the work. And signing out did not clear
the offline caches, so a shared phone kept the previous officer's household pages readable offline —
the purge function existed, was documented as "call on sign-out", and had no caller.

A green suite is not evidence about a path it never walks. `pnpm verify` and `pnpm check:db` exist to
narrow that gap, and the list above is what they do not close.

## Running it

Requires Node 20+ and pnpm.

```bash
pnpm install
```

```bash
pnpm dev
```

Then open <http://localhost:3000>. On fixtures — the default — there is no login: a development
session picks a role for you, and a banner says so on every page. Use the role switcher in the
header to see the application as an administrator, veterinary staff, or field personnel; the
differences are enforced on the server, not by hiding buttons.

That session disappears the moment `IDENTIPET_DATA_SOURCE=supabase` is set. The switcher, the
cookies and the `x-identipet-dev-role` header are all gated on one flag, so a build pointed at real
records has real sign-in and nothing else.

## Checking it

```bash
pnpm verify
```

Format, lint, typecheck, unit tests, a production build, a scan of the built client bundle for
secrets, and the static checks that each guard a seam the compiler cannot see:

| Check                   | Refuses                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `check:sql`             | A policy missing, or a definer function without a pinned `search_path`                  |
| `check:columns`         | A column reference that does not exist in the schema                                    |
| `check:rpcs`            | An RPC call that names no real function, or omits a required argument                   |
| `check:root-credential` | The service-role client built somewhere unlisted, or used for anything but `auth.admin` |
| `check:field-lengths`   | A form limit looser than its column's CHECK constraint                                  |
| `check:sync-payload`    | An offline payload field that `apply_sync_operation` never reads                        |
| `check:assertions`      | A negative assertion that can never fail                                                |
| `check:contrast`        | A colour pairing that fails its contrast requirement                                    |

Each has a `--self-test` that breaks its own rules to prove they fire, because a check that cannot
fail reads exactly like a codebase with nothing wrong. One of them, `check:mutations`, checks the
checkers: it confirms every entry in the mutation manifest still finds the guard it claims to
break, since a renamed function silently disarms one otherwise. Their headers say what each one is for and,
where it applies, the regression that motivated it.

```bash
pnpm check:db
```

The database gates: Row Level Security probes, schema invariants, further probes covering offline
sync, tags and Storage, a privilege audit, and three parity checks — the capability matrix; the
trigram similarity the duplicate warning ranks by, scored over 2,485 name pairs in both TypeScript
and `pg_trgm` and compared; and the scan-resolution rule, run through all nine states a scan can
find in both `resolve_scan` and its TypeScript twin.

The privilege audit is the second lock, and answers a question the policies cannot: RLS governs
SELECT, INSERT, UPDATE and DELETE, so nothing it says can stop a TRUNCATE emptying a table. That
privilege — and every write privilege no policy permits — is revoked, and `check-grants.mjs` fails
if one ever comes back. Needs Docker and `npx supabase start`; it refuses to run rather than
passing without them, which is why it is not part of `verify`.

```bash
pnpm test:e2e
```

The end-to-end suite, against a production build on port 3200. Port 3000 stays yours.

```bash
pnpm --filter @identipet/web test:e2e:db
```

The same idea against PostgreSQL. The suite above runs on fixtures, which have no policies, no
CHECK constraints and no Row Level Security — so a whole class of defect is invisible to every one
of them at once, which is how six real ones reached a human instead of a test. This suite signs in
as real seeded accounts through the real form, so every policy evaluates against a real
`auth.uid()`. It is deliberately small: the point is the handful of paths whose ANSWER DIFFERS
between the two backends, not a second copy of the suite. Needs Docker and `npx supabase start`,
which is why it has its own config and its own script rather than joining `test:e2e`.

### Database-backed release checks

Run `pnpm verify:db` after `pnpm verify` before releasing database or API changes. Start a
disposable local Supabase stack with the current migrations and seed, and install Playwright
Chromium. Export `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` using the values from that local stack. The command checks that the
Supabase API URL is on this machine and matches the only running Supabase database container.
It runs the SQL permission/consistency suites and the database-backed browser tests, including the
large CSV, mobile pagination, offline snapshot and revocation cleanup regressions. The browser
suite creates test records, so use a disposable database with the repository seed.

```bash
node apps/web/scripts/mutation-check.mjs
```

Breaks each security and correctness guard in turn and checks its tests actually fail. Run it
alone — it writes broken code to disk and restores it, so nothing else may touch the tree while it
runs. It is not part of `verify` for that reason.

## Where to read next

| File         | What is in it                                                            |
| ------------ | ------------------------------------------------------------------------ |
| `HANDOFF.md` | Architecture, how to run everything, known limitations, what is unproven |
| `PLAN.md`    | The chunk plan and its progress log                                      |
| `DESIGN.md`  | Aesthetic direction, tokens, and the rules the interface follows         |
| `AGENTS.md`  | Notes for coding agents — this Next.js version has breaking changes      |

`apps/web/src/lib/data/repository.ts` is the seam. Every screen reads through it and it chooses a
backend per call, so pointing the application at PostgreSQL is an environment variable rather than
an edit. The in-memory store throws if anything reaches for it while `IDENTIPET_DATA_SOURCE=supabase`,
so a path that was never wired fails loudly instead of serving fixture data beside real records.

## Layout

```
apps/web/        Next.js 16 — the staff application
apps/mobile/     Expo — the field app (offline capture, tag scanning)
packages/domain/ rules both apps must agree on; duplicating any of it is how they drift
supabase/        migrations, a static lint, and the database test suites (pnpm check:db)
```
