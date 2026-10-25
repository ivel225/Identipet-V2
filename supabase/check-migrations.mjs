/**
 * Structural invariant checks over the migrations, read as text.
 *
 * A LINT, and not a substitute for running the policies. It cannot tell you
 * whether a policy expression is CORRECT — only that structural rules the
 * project committed to are not silently missing: RLS enabled, every exposed
 * table carrying policies, definers pinning `search_path`, versioned tables
 * bumping their version, the column revoke being real rather than described.
 *
 * The policies themselves ARE executed, by `pnpm check:db`, which runs the
 * matrix probes and schema invariants against a real PostgreSQL and refuses to
 * run at all when Docker is down. This runs in `pnpm verify` because it needs
 * nothing installed; that one does not, because it needs a database. See
 * HANDOFF.md section 10.1.
 *
 *   node supabase/check-migrations.mjs             # check the migrations
 *   node supabase/check-migrations.mjs --self-test # prove the checks can fail
 *
 * The self-test exists because two of these rules were written wrong and
 * passed anyway — a regex whose escapes collapsed inside a template literal,
 * and comment-stripping that did nothing on CRLF files. A check that cannot
 * fail is not a check. `--self-test` feeds each rule a deliberately broken
 * schema and asserts the rule notices, and fails if any rule has no such case.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "migrations");

/**
 * Normalise CRLF before stripping line comments. These files do not agree on
 * line endings, and JS `.` does not match a carriage return, so on a CRLF line
 * the comment pattern matches nothing and the comment survives — which made
 * this checker read prose ABOUT security definer functions as if it were one.
 */
function stripComments(sql) {
  return sql
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/**
 * Tables meant to deny everything. Adding to it requires a reason.
 *
 * `rate_limit_windows` holds sliding-window state and is reachable only through
 * the SECURITY DEFINER functions beside it. It has no policy because there is
 * no caller who should read it: the sign-in namespace would otherwise say which
 * addresses somebody has tried to sign in as, which in an office of four people
 * with predictable addresses is a disclosure in itself. RLS with no policy plus
 * a revoke is the closed door; the functions are the only way in.
 *
 * `trusted_device_sessions` links each device to every sign-in made on it, so
 * revoking the device can end them all. It is written only by a trigger and
 * read only by the revocation trigger. A client that could delete a link could
 * keep a sign-in alive past its device's revocation, and one that could read
 * them would learn session ids; so nobody gets either.
 */
const DELIBERATELY_DENY_ALL = new Set([
  "public.rate_limit_windows",
  "public.trusted_device_sessions",
]);

const RULES = [
  {
    id: "rls-enabled",
    describe: "every table created has RLS enabled",
    run(code, fail) {
      const created = [
        ...code.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(public\.\w+)/gi),
      ].map((m) => m[1].toLowerCase());
      const enabled = new Set(
        [...code.matchAll(/alter\s+table\s+(public\.\w+)\s+enable\s+row\s+level\s+security/gi)].map(
          (m) => m[1].toLowerCase(),
        ),
      );
      for (const table of created) {
        if (!enabled.has(table)) fail(`${table} is created but never has RLS enabled`);
      }
      return { tables: created.length };
    },
  },
  {
    id: "policy-present",
    describe: "every RLS-enabled table has at least one policy",
    run(code, fail) {
      const enabled = [
        ...code.matchAll(/alter\s+table\s+(public\.\w+)\s+enable\s+row\s+level\s+security/gi),
      ].map((m) => m[1].toLowerCase());
      const withPolicy = new Set(
        [...code.matchAll(/create\s+policy\s+\w+\s+on\s+(public\.\w+)/gi)].map((m) =>
          m[1].toLowerCase(),
        ),
      );
      for (const table of enabled) {
        if (!withPolicy.has(table) && !DELIBERATELY_DENY_ALL.has(table)) {
          fail(
            `${table} has RLS enabled but no policy. If denying everything is intended, add it to DELIBERATELY_DENY_ALL with a reason.`,
          );
        }
      }
    },
  },
  {
    id: "version-bump-trigger",
    describe: "every table with a version column bumps it on update",
    /*
      Optimistic concurrency is `.eq("version", baseVersion)` in the UPDATE
      itself, so it detects a lost update only if something increments that
      column. If a versioned table has no bump trigger, every row stays at
      version 1 forever, every conditional update matches, and two people
      saving the same record silently overwrite each other.

      Nothing else notices. The application code is identical either way, the
      types are identical, and the tests pass — because with one writer there
      is no conflict to miss. It surfaces as a record that quietly loses an
      edit, months later, with no error anywhere.
    */
    run(code, fail) {
      const versioned = [
        ...code.matchAll(
          /create\s+table\s+(?:if\s+not\s+exists\s+)?public\.(\w+)\s*\(([\s\S]*?)\n\);/gi,
        ),
      ]
        .filter((m) => /^\s*version\s+integer/m.test(m[2]))
        .map((m) => m[1].toLowerCase());

      const bumps = new Set(
        [
          ...code.matchAll(
            /create\s+trigger\s+\w+\s+before\s+update\s+on\s+public\.(\w+)\s+for\s+each\s+row\s+execute\s+function\s+public\.tg_bump_version\(\)/gi,
          ),
        ].map((m) => m[1].toLowerCase()),
      );

      for (const table of versioned) {
        if (!bumps.has(table)) {
          fail(
            `public.${table} has a version column but no tg_bump_version trigger. Optimistic concurrency would never detect a conflict on it.`,
          );
        }
      }
    },
  },
  {
    id: "definer-search-path",
    describe: "every SECURITY DEFINER function pins search_path",
    run(code, fail) {
      /*
        String literals are blanked first.

        `stripComments` removes `--` lines, and nothing removed the inside of a
        quoted string -- so a `comment on function ... is '... SECURITY DEFINER
        ...'` counted as a function that failed to pin its search_path, and the
        rule reported a violation against code that had none. That is the
        failure this rule's own note warns about one paragraph down: a rule that
        cries wolf on correct work is a rule people learn to override. Blanked
        locally rather than in `stripComments`, because the policy rules read
        capability names out of quoted `using (...)` clauses and would go blind
        if strings disappeared for everybody.
      */
      const prose = code.replace(/'(?:[^']|'')*'/g, "''");
      const total = (prose.match(/security\s+definer/gi) ?? []).length;
      /*
        Any dollar-quote TAG, not just the bare `$$`.

        This looked for `as $$` literally and so could not recognise a
        correctly-pinned `as $fn$` function — it counted such a function in the
        total and not in the pinned, and reported a violation against code that
        had none. The failure direction was safe, but a rule that cries wolf on
        correct work is a rule people learn to override.

        Tagged quoting is not a stylistic flourish: a function whose body
        itself contains `$$` cannot be written with `$$` delimiters at all.
      */
      const pinned = [
        ...prose.matchAll(/security\s+definer([\s\S]{0,200}?)as\s+\$[A-Za-z_]*\$/gi),
      ].filter((m) => /set\s+search_path\s*=/i.test(m[1])).length;
      if (pinned !== total) {
        fail(`${total} SECURITY DEFINER function(s), only ${pinned} pin search_path`);
      }
    },
  },
  {
    id: "definer-not-public",
    describe: "every SECURITY DEFINER function is revoked from public and anon",
    /*
      PostgreSQL grants EXECUTE on a new function to PUBLIC, and `anon` belongs
      to PUBLIC. PostgREST publishes everything in the exposed schema as
      `/rpc/<name>`. So a SECURITY DEFINER function is, by default, a way for an
      unauthenticated caller to run privileged code.

      That is not hypothetical here: six helpers written as internals for
      policies were reachable that way, `record_audit` among them — a function
      whose entire purpose is writing to a table with no INSERT policy.

      The rule looks for a revoke naming the function. It cannot check the
      argument types line up, so a revoke against the wrong overload would
      still satisfy it; that is the gap `pnpm check:db` closes by executing.
    */
    run(code, fail) {
      /*
        Bounded by the function's own body delimiter, not by a character
        budget. A window of "the next 800 characters" reaches past the end of a
        short function into the next one's `security definer`, and reports the
        wrong name — it flagged `tg_audit_events_immutable`, a trigger function
        that is not a definer at all. `[^$]*?` stops at the `as $tag$` that
        opens the body, so each header is read on its own.
      */
      const definers = [
        ...code.matchAll(
          /create\s+or\s+replace\s+function\s+public\.(\w+)\s*\(([^$]*?)\bas\s+\$/gi,
        ),
      ]
        .filter((m) => /\bsecurity\s+definer\b/i.test(m[2]))
        /*
          A trigger function is exempt, and not as a convenience. PostgREST
          will not call a function returning `trigger`, and PostgreSQL refuses
          to execute one outside a trigger context, so an EXECUTE grant on it
          reaches nothing.
        */
        .filter((m) => !/\breturns\s+trigger\b/i.test(m[2]))
        .map((m) => m[1].toLowerCase());

      const revoked = new Set(
        [
          ...code.matchAll(/revoke\s+(?:all|execute)[\s\S]{0,40}?on function\s+public\.(\w+)/gi),
        ].map((m) => m[1].toLowerCase()),
      );

      for (const fn of new Set(definers)) {
        if (!revoked.has(fn)) {
          fail(
            `public.${fn}() is SECURITY DEFINER but never revoked from public/anon. PostgREST exposes it as /rpc/${fn} to unauthenticated callers.`,
          );
        }
      }
    },
  },
  {
    id: "postgis-qualified",
    describe: "PostGIS calls are schema-qualified",
    run(code, fail) {
      for (const m of code.matchAll(/(\w*\.)?\b(st_[a-z_0-9]+)\s*\(/gi)) {
        if (!m[1]) fail(`unqualified PostGIS call ${m[2]}() — needs an extensions. prefix`);
      }
    },
  },
  {
    id: "column-revoke",
    describe: "the exact household point is not readable by `authenticated`",
    /*
      This rule used to look for

        revoke select (household_location, location_accuracy_m)
          on public.owners from authenticated;

      and it found it, every time, and the statement it found DID NOTHING.

      In PostgreSQL a table-level SELECT grant subsumes column-level ones, so
      revoking a column privilege while the table privilege stands removes
      nothing — and Supabase's default privileges grant ALL on every new table
      in `public` to `authenticated`. A field_personnel account holding no
      capability, for whom `get_household_location()` correctly returned
      nothing, could read every household's exact point with a plain
      `select household_location from public.owners`, leaving no audit record.

      The old rule was not badly written. It was a careful, well-commented
      check of the wrong thing: it verified that a statement was PRESENT, and
      presence is not effect. Nothing in a static lint can tell the difference,
      which is why `node supabase/run-rls-matrix.mjs` now exists and executes
      the SQL against a real database.

      What this can still usefully do is insist on the shape that works: drop
      the table-level grant, then grant back the permitted columns. It cannot
      prove the outcome, and it no longer claims to.
    */
    run(code, fail) {
      const flat = code.replace(/\s+/g, " ").toLowerCase();

      if (!flat.includes("revoke select on public.owners from authenticated")) {
        fail(
          "owners never has its table-level SELECT revoked from `authenticated`. " +
            "A column-level revoke alone is a no-op while the table grant stands — " +
            "see run-rls-matrix.mjs, which checks the privilege rather than the text.",
        );
      }

      if (!flat.includes("grant select (") || !flat.includes("on public.owners to authenticated")) {
        fail(
          "owners has no column-level SELECT grant back to `authenticated`, so either " +
            "the table is unreadable or the protection was removed entirely.",
        );
      }

      /*
        The two protected columns must not be granted back. Checked separately
        from the two rules above, because the dangerous mistake is not omitting
        the grant — it is writing a correct-looking grant that happens to
        include the columns being protected.
      */
      for (const column of ["household_location", "location_accuracy_m"]) {
        const grantedBack = flat
          .split("grant select (")
          .slice(1)
          .some((tail) => {
            const close = tail.indexOf(")");
            if (close === -1) return false;
            const columns = tail
              .slice(0, close)
              .split(",")
              .map((c) => c.trim());
            const target = tail.slice(close + 1).trimStart();
            return (
              columns.includes(column) && target.startsWith("on public.owners to authenticated")
            );
          });
        if (grantedBack) {
          fail(`owners.${column} is granted back to \`authenticated\` — it must never be readable`);
        }
      }
    },
  },
  {
    id: "tag-hash-only",
    describe: "nfc_tags stores a hash, never a plaintext token",
    run(code, fail) {
      const table = code.match(/create\s+table\s+public\.nfc_tags\s*\(([\s\S]*?)\n\);/i);
      if (!table) return fail("could not find the nfc_tags definition to check");
      if (/^\s*token\s/im.test(table[1])) {
        fail("nfc_tags has a plaintext token column; only a hash may be stored");
      }
    },
  },
  {
    id: "no-password-column",
    describe: "no password column anywhere",
    run(code, fail) {
      if (/^\s*(password|password_hash|passwd)\s/im.test(code)) {
        fail("a password column is defined; credentials belong to auth.users");
      }
    },
  },
];

function check(code) {
  const violations = [];
  let stats = {};
  for (const rule of RULES) {
    const result = rule.run(code, (detail) => violations.push({ rule: rule.id, detail }));
    if (result) stats = { ...stats, ...result };
  }
  return { violations, stats };
}

if (process.argv.includes("--self-test")) {
  const BASE = [
    "create table public.thing (id uuid primary key);",
    "alter table public.thing enable row level security;",
    "create policy thing_read on public.thing for select to authenticated using (true);",
    "create table public.nfc_tags (",
    "  id uuid primary key,",
    "  token_hash bytea not null",
    ");",
    "alter table public.nfc_tags enable row level security;",
    "create policy tags_read on public.nfc_tags for select to authenticated using (true);",
    "create table public.owners (id uuid primary key);",
    "alter table public.owners enable row level security;",
    "create policy owners_read on public.owners for select to authenticated using (true);",
    // The shape that actually removes the privilege: drop the table-level
    // grant, then grant back only the columns that may be read.
    "revoke select on public.owners from authenticated;",
    "grant select (id, first_name, last_name) on public.owners to authenticated;",
    "create or replace function public.f() returns boolean language sql security definer",
    "set search_path = public, pg_temp as $$ select extensions.ST_X(null) is null $$;",
    "revoke all on function public.f() from public, anon;",
    "grant execute on function public.f() to authenticated;",
    /*
      A doc string that TALKS about security definer, which is not one.

      This belongs in the clean baseline rather than in a failing case: the
      bug it guards against is the rule firing on CORRECT code. It stays here
      so that a future tightening of `definer-search-path` has to keep quoted
      prose out of its count, instead of quietly making documentation
      unwritable.
    */
    "comment on function public.f() is 'A SECURITY DEFINER helper. See notes.';",
  ].join("\n");

  const cases = [
    ["rls-enabled", BASE + "\ncreate table public.leaky (id uuid primary key);"],
    [
      "policy-present",
      BASE +
        "\ncreate table public.silent (id uuid);\nalter table public.silent enable row level security;",
    ],
    [
      "definer-search-path",
      BASE +
        "\ncreate function public.g() returns int language sql security definer as $$ select 1 $$;",
    ],
    /*
      The same violation behind a TAGGED dollar quote. Without this fixture the
      widened regex above is only proven to accept correct code, not to keep
      rejecting incorrect code — and widening a rule until it stops complaining
      is exactly how a check quietly stops meaning anything.
    */
    [
      "definer-search-path",
      BASE +
        "\ncreate function public.h() returns int language sql security definer as $fn$ select 1 $fn$;",
    ],
    ["postgis-qualified", BASE.replace("extensions.ST_X", "ST_X")],
    /*
      The violation fixture is the real historical defect: a column-level
      revoke with the table grant left standing. It reads as protection and is
      a no-op, and this rule existed for a long time while happily accepting
      it.
    */
    [
      "column-revoke",
      BASE.replace(
        "revoke select on public.owners from authenticated;",
        "revoke select (household_location, location_accuracy_m) on public.owners from authenticated;",
      ),
    ],
    ["tag-hash-only", BASE.replace("  token_hash bytea not null", "  token text not null")],
    ["no-password-column", BASE + "\ncreate table public.bad (\n  password text\n);"],
    /*
      A versioned table with no bump trigger.

      The violation is invisible in every other way: the application code is
      identical, the types are identical, and the tests pass, because with one
      writer there is no conflict to miss. It surfaces as a record that quietly
      loses an edit.
    */
    /*
      A SECURITY DEFINER function with no revoke — which is simply what writing
      one and stopping there produces, since PostgreSQL grants EXECUTE to
      PUBLIC on its own.
    */
    [
      "definer-not-public",
      BASE.replace("revoke all on function public.f() from public, anon;", ""),
    ],
    [
      "version-bump-trigger",
      BASE +
        "\ncreate table public.unversioned (\n  id uuid primary key,\n  version integer not null default 1\n);" +
        "\nalter table public.unversioned enable row level security;" +
        "\ncreate policy u_read on public.unversioned for select to authenticated using (true);",
    ],
  ];

  let failures = 0;

  const clean = check(BASE);
  if (clean.violations.length > 0) {
    failures += 1;
    console.error("[self-test] FAILED   the baseline schema should be clean but reported:");
    for (const v of clean.violations) {
      console.error(`                       [${v.rule}] ${v.detail}`);
    }
  } else {
    console.log("[self-test] ok       baseline schema is clean");
  }

  for (const [id, broken] of cases) {
    const caught = check(broken).violations.some((v) => v.rule === id);
    console.log(`[self-test] ${caught ? "ok      " : "FAILED  "} ${id} detects its violation`);
    if (!caught) failures += 1;
  }

  // A rule with no case would sit here passing forever without ever proving it
  // can fail. That is the exact defect this file exists to prevent.
  for (const rule of RULES.filter((r) => !cases.some(([id]) => id === r.id))) {
    console.error(`[self-test] FAILED   ${rule.id} has no self-test case`);
    failures += 1;
  }

  console.log(
    failures === 0
      ? `\nAll ${RULES.length} rules can fail. The checks are real.`
      : `\n${failures} self-test failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

const files = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const source = stripComments(files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n"));
const { violations, stats } = check(source);

console.log(
  `Checked ${files.length} migration(s), ${stats.tables} table(s), against ${RULES.length} rules.\n`,
);

if (violations.length === 0) {
  console.log("All structural invariants hold.");
  console.log(
    "\nThis says nothing about whether the policy EXPRESSIONS are correct.\n" +
      "Run `pnpm check:db` for that — it needs Docker and the local stack.",
  );
  process.exit(0);
}

for (const v of violations) console.error(`[${v.rule}] ${v.detail}`);
console.error(`\n${violations.length} violation(s).`);
process.exit(1);
