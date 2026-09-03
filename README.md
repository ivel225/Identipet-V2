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

Working. Every screen and API route runs, on either of two backends chosen by
`IDENTIPET_DATA_SOURCE`: in-memory fixtures (the default) or PostgreSQL.

**The application and the database have each been exercised, and never together.** Ten migrations
apply cleanly, and `pnpm check:db` runs 36 Row Level Security probes, 23 schema invariants and a
capability parity check against a real PostgreSQL — it refuses to run when Docker is down, so a
pass is a pass. What has never happened is a Next.js server answering a request with
`IDENTIPET_DATA_SOURCE=supabase` set. Until that has been done, no application query has ever
reached those policies.

What stands in for it: `pnpm verify` statically checks that every dispatched call exists in both
backends, that all 456 column references exist in the schema, and that all 11 RPC calls name a real
function and pass exactly what it declares. Those catch the mistakes that would otherwise surface
as a runtime error in the pilot. None of them proves the queries return the right rows.

Authentication is real on both apps — Supabase Auth in the browser, bearer tokens on the field app
— and has not been exercised against a live server either.

Physical NFC is likewise unverified. Reading, writing and locking a tag are implemented; the claim
is not being made until someone has held an Android phone and an NTAG215 tag. `HANDOFF.md` §8 is
the checklist for when they do.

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

Format, lint, typecheck, the SQL / column / RPC / assertion / contrast checks, unit tests, a
production build, and a scan of the built client bundle for secrets.

```bash
pnpm check:db
```

The database gates: 36 Row Level Security probes, 23 schema invariants, and a capability parity
check. Needs Docker and `npx supabase start`; it refuses to run rather than passing without them,
which is why it is not part of `verify`.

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
