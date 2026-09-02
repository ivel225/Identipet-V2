# IdentiPet

A pet registry for a City Veterinary Office, built for a pilot in **Cagayan de Oro City**. Staff
register households and their animals, issue NFC collar tags, record vaccinations, and identify a
found animal by tapping its tag.

> ## Do not deploy this.
>
> This is a localhost-only MVP. It creates no cloud resources, and it is not to be deployed,
> published, or pointed at real personal data.
>
> `HANDOFF.md` §12 holds a deployment checklist explicitly labelled **DO NOT RUN UNTIL APPROVED**.
> It is a description of what would have to be true before anyone deploys — not an invitation.
>
> _(This section replaced the `create-next-app` "Deploy on Vercel" boilerplate, which offered a
> one-click deploy button on the front page of a project whose first constraint is not to deploy.)_

## What state it is in

Working, against **in-memory fixtures**. Every screen and API route runs; none of them has ever
talked to a database.

**The database has never been executed.** Six migrations are written — schema, Row Level Security
policies, capabilities, audit trail, seeds — and not one line of that SQL has run, because Docker
cannot start on the development machine (WSL is not installed). RLS is the layer that actually
protects household addresses and contact details, so **the project's own hard gate is not met**.
`HANDOFF.md` §10.1 is honest about what that means and what it does not.

Physical NFC is likewise unverified: it needs an Android phone and an NTAG215 tag, and the claim
is not being made until someone has held one.

## Running it

Requires Node 20+ and pnpm.

```bash
pnpm install
```

```bash
pnpm dev
```

Then open <http://localhost:3000>. There is no login: a development session picks a role for you,
and a banner says so on every page. Use the role switcher in the header to see the application as
an administrator, veterinary staff, or field personnel — the differences are enforced on the
server, not by hiding buttons.

## Checking it

```bash
pnpm verify
```

Format, lint, typecheck, the SQL / assertion / contrast checks, unit tests, a production build, and
a scan of the built client bundle for secrets.

```bash
pnpm test:e2e
```

The end-to-end suite, against a production build on port 3200. Port 3000 stays yours.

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

`apps/web/src/lib/data/repository.ts` is the seam. Every screen reads through it, so when the
database is running that file's bodies become Supabase queries and no screen changes.

## Layout

```
apps/web/        Next.js 16 — the staff application
apps/mobile/     Expo — the field app (offline capture, tag scanning)
packages/domain/ rules both apps must agree on; duplicating any of it is how they drift
supabase/        migrations, a static lint, and the database test suites (pnpm check:db)
```
