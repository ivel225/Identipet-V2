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

**The application has now served requests against a live database**, on this machine. Twelve
migrations apply cleanly, `pnpm check:db` runs 106 Row Level Security probes and schema invariants
across three suites against a real PostgreSQL, and real Supabase sessions — signed in through the
actual form, as all four seeded staff accounts, covering all three distinct roles — loaded the
dashboard, every list, a pet detail page, the household map, all three CSV exports, the audit log
and user management
with zero console errors. A photograph was uploaded and read back against the private Storage
bucket in both directions of its capability check. A full offline sync batch — register a
household, register its pet, capture its location, all in one request — applied correctly and
replayed idempotently.

Doing that found three real defects that no static check could have. First, the seed's test tag
was hashed with the wrong input, so scanning the documented test code returned "not recognised"
against a live database despite every policy, column and RPC signature being correct. Second, a
tag scanned between being issued and being verified — the ordinary state of every tag between
those two steps — reported "This tag was deactivated," which was simply false. Third, and the most
significant: field personnel could never successfully capture a location for any **verified**
household, however validly they had scanned it, because the write depended on a policy
(`owners_update`) that was never given a branch for that entitlement at all — a defect an
administrator or veterinary-staff account could never surface, since both satisfy that policy on
their own and mask the missing case completely. All three fixed and reconfirmed; the third with a
new database probe that was proven to fail against the pre-fix code before being proven to pass
against the fix. None of the three would have been caught by opening the browser and looking — each
needed the actual sequence a person in the field follows.

It is the reason this section does not say "verified" — this run proves the mechanism works for the
paths it walked, not that every path has been. A second pass closed most of what was open: the
fourth staff account signed in cleanly, both remaining CSV report bodies were read and matched the
first, the two RPCs left untested (`correct_vaccination`, `replace_nfc_tag`) were exercised through
the real UI with no defect found, and session-refresh timing was measured directly rather than left
as a guess — an idle tab's next API call turns out to refresh its own session rather than 401,
because the route handler resolving it can write cookies where a page render cannot.

**The Expo app has since actually run**, in `expo start --web`. Signed in through its own sign-in
form for the first time — not `curl` — as field personnel, looked up a tag by hand-typed code and
got the right animal back with owner contact details correctly withheld, registered a household and
its animal offline through the Capture screen, and watched the outbox sync for real: the row landed
in the live database with `registration_status: draft`, exactly as documented.

Running it found a fourth defect, in the same family as the second: when a session ends mid-shift —
revoked, or the account deactivated by an administrator — the scan screen reported "Server error: No
session." The session handling underneath was right; the sentence was not. That is the server's
phrase, correct in a log and useless at a doorstep, under a heading claiming the server is broken —
so a field officer goes looking for an outage instead of to the Settings tab. Fixed, with the same
sentence now shared by every device endpoint, and covered by a new test file (`api.ts` had none),
each branch mutation-proven.

What a browser genuinely cannot stand in for is what remains: any operation that touches NFC
hardware, the real `expo-secure-store` path (web substitutes `localStorage`, so session persistence
across a restart is untestable there), and camera/gallery/GPS permission prompts, which still only
run through the simulator's own stubs. `HANDOFF.md` §12.0 and §12.1 item 5 have the full account.

What stands in for the rest: `pnpm verify` statically checks that every dispatched call exists in
both backends, that all 510 column references exist in the schema, and that all 11 RPC calls name a
real function and pass exactly what it declares. Those catch the mistakes that would otherwise
surface as a runtime error in the pilot — and did, once, before this session ran the real thing.
None of them, on their own, would have caught any of the three defects above — that is what running
the application against the database, rather than only checking each side of it separately, is for.

Authentication is real on both apps — Supabase Auth in the browser, bearer tokens on the field app.
Both halves are now confirmed against a live server; only a physical device is not.

Staff accounts are administered from inside the application: an administrator can create an account
and reset a password, and anybody signed in can change their own. That closes a gap where the
sign-in page told people "accounts are created by an administrator" while no administrator could —
adding the fifth member of the office meant editing a seed file, and a forgotten password had no
route back at all. Credentials are generated rather than chosen, shown once, and never written to
the audit log. The `auth.users` row needs the service-role key and the profile row deliberately does
not: it is inserted as the caller so the `manage_users` policy, not the application, decides who may
create staff. There is still no email in this deployment, so a staff member cannot start their own
recovery — `HANDOFF.md` §10.8 has that and the other open decisions.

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

One of those deserves naming, because it guards a decision rather than a value.
`check:root-credential` enforces that the service-role client — which bypasses every
policy — is only constructed in modules that say in writing why RLS cannot do the
job, and is only ever used for `auth.admin` operations. Creating a staff account
needs both clients in one function: the admin client for the `auth.users` row, and
the caller's own client for the `profiles` row so the `manage_users` policy decides.
Swapping the second for the first is a one-word edit that every other test would
still pass, because the end-to-end suite runs on fixtures, which have no policies at
all. The first version of that check missed exactly that regression — it matched on
one line and the formatter had split the call across two — which is recorded in the
script, because a guard that cannot fail looks identical to one that never had to.

`check:field-lengths` enforces the rule `schemas.ts` already states in its own
header — that its limits mirror the database's CHECK constraints, and that where
they disagree the database wins. Raise a Zod `max` above its column's limit and
the form accepts a value PostgreSQL then refuses, so the clerk sees a constraint
violation on a screen that told them a different number. Fifteen field/column
pairs are compared; the one it cannot pair is printed rather than passed over.

`check:sync-payload` guards the seam between the offline contract and the SQL
that applies it. The sync payload schemas are the same ones the web forms use,
so adding a field to a form adds it to what the mobile app queues — and
`apply_sync_operation` reads keys one at a time in PL/pgSQL, so a key it does not
name is dropped. Nothing fails: the record syncs, the operation reports applied,
and the field is simply absent on everything captured at a doorstep while the
same form on a desk saves it correctly.

```bash
pnpm check:db
```

The database gates: 36 Row Level Security probes, 23 schema invariants, 47 more probes covering
offline sync, tags and Storage, and a capability parity check. Needs Docker and
`npx supabase start`; it refuses to run rather than passing without them, which is why it is not
part of `verify`.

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
