/**
 * Mutation check for the guards that must never fail silently.
 *
 * A passing test suite proves nothing on its own. Three of this project's
 * self-lockout tests were green while asserting against a static warning
 * paragraph rather than the server's refusal — they would have passed with the
 * guards deleted. That was found by accident, via an unrelated flake.
 *
 * This script finds that class of defect on purpose. For each entry in
 * `mutations.json` it breaks one guard, runs the tests that claim to cover it,
 * and restores the file. A guard whose tests still pass while it is broken is
 * not covered, whatever the green tick says.
 *
 *   node scripts/mutation-check.mjs                  # all mutations
 *   node scripts/mutation-check.mjs scan-auth        # one, by id
 *   node scripts/mutation-check.mjs --from=scan-auth # that one onward, to resume
 *   node scripts/mutation-check.mjs --manifest       # do the entries still match? (fast)
 *
 * An entry's `spec` decides how it runs: a `.test.ts` under `tests/` goes to
 * Vitest, anything else to Playwright. An entry carrying `"suite": "db"` uses
 * `playwright.db.config.ts` instead, so guards whose only honest coverage is
 * against a real PostgreSQL can be checked the same way as the rest. Those
 * need Docker and a seeded stack, exactly as `pnpm test:e2e:db` does.
 *
 * KILLED   = tests failed while the guard was broken. The guard is covered.
 * SURVIVED = tests passed while the guard was broken. The coverage is fake.
 * VACUOUS  = the spec/grep matched no tests, so nothing ran and neither verdict
 *            would have meant anything. The entry is stale.
 *
 * This is a diagnostic, not part of `verify`: it deliberately writes broken
 * code to disk, so it must never run concurrently with anything else touching
 * the tree. Every mutation is restored in a finally block, and the script
 * checks the tree is clean before it exits.
 */

import { execFileSync, execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const manifest = JSON.parse(readFileSync(join(here, "mutations.json"), "utf8"));

/**
 * The tree as it stands BEFORE any mutation.
 *
 * The restore check compares against this, not against HEAD: uncommitted work
 * in progress is normal and is not evidence that a mutation leaked. Comparing
 * to HEAD reported a false "not restored" on every run with a dirty tree,
 * which is the fastest way to teach someone to ignore the warning.
 */
function treeState() {
  return execSync("git status --porcelain --untracked-files=no -- .", {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

const baseline = treeState();

const only = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : undefined;

/**
 * Resume a full sweep from one entry onward.
 *
 *   node scripts/mutation-check.mjs --from=self-lockout
 *
 * The full sweep is a build and a test run per entry, so it takes the better
 * part of an hour and there is no partial credit: a machine that sleeps, a
 * session that ends, or a Ctrl-C at entry sixty throws away sixty verdicts and
 * leaves whichever file was mutated at that moment still mutated. That has now
 * happened, and the cost is not just the time — it is that "run the whole
 * thing" quietly becomes something nobody does, which is how a manifest rots.
 *
 * Splitting the sweep is the difference between a check that gets run and one
 * that gets meant to be run.
 */
const fromArg = process.argv.find((arg) => arg.startsWith("--from="));
const from = fromArg?.slice("--from=".length);

let selected = only ? manifest.filter((m) => m.id === only) : manifest;

if (from) {
  const at = selected.findIndex((m) => m.id === from);
  if (at === -1) {
    console.error(
      `No mutation matches --from=${from}. Known ids: ${manifest.map((m) => m.id).join(", ")}`,
    );
    process.exit(2);
  }
  selected = selected.slice(at);
}

if (selected.length === 0) {
  console.error(
    `No mutation matches "${only}". Known ids: ${manifest.map((m) => m.id).join(", ")}`,
  );
  process.exit(2);
}

/**
 * The port the mutation runs actually use.
 *
 * Read from `e2e/support/origins.ts` rather than written here, because the
 * defect described below was two copies of a port number drifting apart.
 */
function portOf(constant) {
  const origins = readFileSync(join(here, "..", "e2e", "support", "origins.ts"), "utf8");
  const port = new RegExp(`${constant}\\s*=\\s*"http://localhost:(\\d+)"`).exec(origins)?.[1];
  if (!port) throw new Error(`could not read ${constant}'s port from e2e/support/origins.ts`);
  return port;
}

const SUITE_PORT = portOf("APP_ORIGIN");

/**
 * The database suite's port, for entries carrying `"suite": "db"`.
 *
 * Those run `playwright.db.config.ts` against a build pointed at PostgreSQL,
 * on its own port rather than the fixtures suite's. Killing the wrong one
 * between mutations would leave a stale server serving unmutated code to the
 * next run — which is a version of the exact defect this script exists to find
 * in other people's tests, and it is why the port is read from one place
 * instead of typed twice.
 */
const DB_SUITE_PORT = portOf("DB_ORIGIN");

/**
 * Each mutation leaves the in-memory store in whatever state the broken run
 * produced — one of them genuinely demotes the seeded administrator. Restart
 * between runs so no mutation can influence the next one's verdict.
 *
 * This killed port 3000 for most of its life, and therefore did NOTHING it
 * claimed. Mutations run `--project=chromium`, which targets the suite's own
 * port; 3000 is `pnpm dev`, which these runs never touch. So the isolation
 * promised here never existed — the demoted-administrator state named above as
 * the reason for it was carried from one mutation into the next — and the one
 * thing the function did reliably was kill whatever server someone had open in
 * a browser, which is exactly what moving the suite off 3000 was meant to stop.
 *
 * It was written when the suite did use 3000. The port moved and this did not,
 * which is why the number is now read from one place instead of typed twice.
 */
function stopServer(port = SUITE_PORT) {
  try {
    const out = execSync("netstat -ano", { encoding: "utf8" });
    const pids = new Set(
      out
        .split("\n")
        .filter((l) => l.includes(`:${port}`) && l.includes("LISTENING"))
        .map((l) => l.trim().split(/\s+/).pop())
        .filter((p) => p && p !== "0"),
    );
    for (const pid of pids) {
      try {
        execSync(`taskkill /PID ${pid} /F`, { stdio: "ignore" });
      } catch {
        /* already gone */
      }
    }
  } catch {
    /* netstat unavailable; the test run will start its own server */
  }
}

/**
 * Match against LF-normalised source.
 *
 * These files do not agree on line endings, so a multi-line `find` written with
 * 
 silently matches nothing in a CRLF file and the mutation is reported
 * STALE. The mutated text is written with LF; that only affects the throwaway
 * intermediate, since the restore writes the untouched original back verbatim.
 */
function apply(mutation, source) {
  let next = source;
  for (const edit of mutation.edits) {
    const found = next.split(edit.find).length - 1;
    if (found !== edit.occurrences) {
      return {
        error: `expected ${edit.occurrences} occurrence(s) of \`${edit.find.slice(0, 48)}…\`, found ${found}. The code moved; update mutations.json.`,
      };
    }
    next = next.split(edit.find).join(edit.replace);
  }
  return { source: next };
}

/**
 * Source with comment and string bodies blanked out.
 *
 * A mutation entry is a plain string match with no notion of code versus
 * prose, so a `find` that also occurs in a doc comment rewrites the comment
 * too. That has happened here: the Postgres version clause is both the guard
 * and the sentence above it explaining the guard, and the entry hit both.
 *
 * That case announced itself, because the replacement carried a marker
 * containing a comment terminator, which closed the enclosing block comment
 * and stopped the file compiling — reported as BROKEN, loudly. The dangerous
 * version is the quiet one: a find matched only in prose and replaced with
 * something comment-safe. No code changes, the guard is never broken, the
 * tests pass, and the verdict is SURVIVED — indistinguishable from coverage
 * that is genuinely fake, and pointing the blame at the tests rather than at
 * the entry. The plain manifest check cannot see it either, because the entry
 * really does match.
 *
 * Bodies are blanked rather than deleted so newlines survive and a multi-line
 * `find` cannot be joined across the gap.
 *
 * BLOCK comments only, and deliberately not line comments or string literals.
 * Both of those were tried and both are worse than the problem:
 *
 *   * Blanking string literals breaks the find strings themselves. Almost
 *     every guard in this manifest names a column or a key, so its find text
 *     legitimately contains `"version"` or `"owners"`; blank those and seven
 *     sound entries are reported as prose. That is not a stricter check, it is
 *     a check nobody can leave switched on.
 *   * Line comments cannot be found reliably without them: an `http://` inside
 *     a string looks exactly like the start of one, and blanking from there
 *     swallows the rest of a line of real code.
 *
 * Block comments are where this project keeps its reasoning, so they are where
 * a guard's own wording gets repeated back — which is the case actually seen.
 * A find string hiding in a trailing `//` note is left uncaught; the full
 * check's SURVIVED verdict is the backstop for that, as it was before.
 */
function withoutProse(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (text) => text.replace(/[^\n]/g, " "));
}

/**
 * Do the manifest's edits still find the code they name?
 *
 *   node scripts/mutation-check.mjs --manifest
 *
 * A mutation entry is a string match against a source file. Rename a function,
 * reword a condition or reformat a line, and the entry stops matching — the
 * guard is then untested and nothing says so until somebody runs the full
 * check, which takes a build and a test run per entry and is therefore run
 * rarely. Between those runs a manifest can rot quietly, and a rotted manifest
 * looks exactly like a clean one.
 *
 * So this half is separated out: it applies every edit in memory, writes
 * nothing, runs no tests, and finishes in under a second. That makes it cheap
 * enough for `pnpm verify`, which is the only way it gets run often enough to
 * be useful.
 *
 * It does NOT say a guard is covered — only that the manifest still points at
 * real code. KILLED is still the full check's word.
 */
function staleEntries(entries) {
  const stale = [];

  for (const mutation of entries) {
    const file = join(root, mutation.file);
    let original;
    try {
      original = readFileSync(file, "utf8");
    } catch {
      stale.push({ id: mutation.id, detail: `${mutation.file} does not exist` });
      continue;
    }

    const normalised = original.replace(/\r\n/g, "\n");
    const mutated = apply(mutation, normalised);
    if (mutated.error) {
      stale.push({ id: mutation.id, detail: mutated.error });
      continue;
    }

    /*
      The edits match — but do they match CODE? An entry aimed at prose breaks
      no guard, so its eventual SURVIVED verdict would be a false statement
      about the tests rather than a true one about the entry.
    */
    const code = withoutProse(normalised);
    for (const edit of mutation.edits) {
      const inCode = code.split(edit.find).length - 1;
      if (inCode < edit.occurrences) {
        stale.push({
          id: mutation.id,
          detail:
            `matches ${edit.occurrences} time(s) in ${mutation.file} but only ${inCode} ` +
            "in code — the rest are inside a comment or a string. Mutating prose breaks " +
            "no guard. Anchor the find to surrounding code.",
        });
      }
    }
  }

  return stale;
}

/** The same list, reported. Split so the self-test can drive the check itself. */
function checkManifest() {
  const stale = staleEntries(selected);

  console.log(
    `Mutation manifest: ${selected.length} entr${selected.length === 1 ? "y" : "ies"} checked ` +
      "against the code they name.\n",
  );

  if (stale.length === 0) {
    console.log("  ok    every entry still finds the guard it breaks.");
    console.log(
      "\n  This says the manifest points at real code, not that the guards are\n" +
        "  covered. `node scripts/mutation-check.mjs` is what decides that.",
    );
    return 0;
  }

  console.log(
    `  FAIL  ${stale.length} ` +
      `${stale.length === 1 ? "entry no longer matches" : "entries no longer match"}:\n`,
  );
  for (const entry of stale) console.log(`        ${entry.id}: ${entry.detail}`);
  console.log(
    "\nEach of those guards is currently untested and nothing else would have said\n" +
      "so. Update scripts/mutations.json to point at where the code moved to — and\n" +
      "re-run that entry, because a `find` that matches again is not evidence that\n" +
      "the guard is still covered.",
  );
  return 1;
}

if (process.argv.includes("--manifest")) {
  /*
    A checker that cannot fail is not a checker, and this one is quiet by
    nature: it prints the same reassuring line whether it examined 47 entries
    or silently examined none. So before trusting it, hand it an entry naming a
    string no source file contains and require it to object.
  */
  if (process.argv.includes("--self-test")) {
    const impossible = [
      {
        id: "self-test",
        file: selected[0].file,
        edits: [
          {
            find: "// a line no source file in this repository contains //",
            replace: "",
            occurrences: 1,
          },
        ],
      },
    ];

    if (staleEntries(impossible).length === 0) {
      console.error(
        "[self-test] FAILED — an entry naming a string that does not exist was " +
          "reported as matching. The manifest check is not looking at anything.",
      );
      process.exit(2);
    }
    console.log("[self-test] ok       an entry that names missing code is reported stale\n");

    /*
      And the harder one: an entry whose find string is present, but only in a
      comment. It matches, so the plain check passes it, and the full run then
      breaks nothing and reports SURVIVED — which reads as fake coverage when
      the truth is a misaimed entry.

      The fixture is this file's own explanation of what block comments are
      for, which exists to be prose and nothing else. Kept as a live match
      rather than a made-up string so the self-test would notice if the
      blanking silently stopped working.
    */
    const proseOnly = [
      {
        id: "self-test-prose",
        file: "scripts/mutation-check.mjs",
        edits: [
          {
            find: "Block comments are where this project keeps its reasoning",
            replace: "mutated",
            occurrences: 1,
          },
        ],
      },
    ];

    if (staleEntries(proseOnly).length === 0) {
      console.error(
        "[self-test] FAILED — an entry matching only inside a comment was reported " +
          "as matching code. A mutation aimed at prose breaks no guard, and its " +
          "SURVIVED verdict would be blamed on the tests.",
      );
      process.exit(2);
    }
    console.log("[self-test] ok       an entry that only matches prose is reported stale\n");
  }

  process.exit(checkManifest());
}

/**
 * Which workspace package an entry's SPEC belongs to.
 *
 * `file` has always been able to point outside `apps/web` — several entries
 * mutate `../../packages/domain/src/...` — but `spec` could not, because the
 * runner's working directory was hardcoded to this package. So `apps/mobile`
 * was not partly covered; it was structurally uncoverable, and the manifest
 * said nothing about it because an entry naming a mobile spec simply could not
 * be written.
 *
 * That is the worst shape a gap can have. The field app is where a household is
 * captured with no signal and a photograph waits in a queue, so it is where
 * losing data is silent, permanent, and somebody's whole day of work — and
 * every mobile module read by hand has had a real defect in it. Reading does
 * not repeat and does not stop a regression.
 *
 * `"package": "mobile"` moves the spec run into `apps/mobile`. Anything else,
 * including omitting it, keeps today's behaviour.
 */
function specRoot(mutation) {
  return mutation.package === "mobile" ? join(root, "..", "mobile") : root;
}

/**
 * Run a mutation against a Vitest spec.
 *
 * Same three verdicts as the Playwright path and the same scepticism: the run
 * is only trusted once the output proves tests actually executed. Vitest has no
 * `--list`, so the count is read from its own summary line — a `-t` filter that
 * matches nothing reports zero passed and zero failed, which is VACUOUS rather
 * than a result.
 */
function runUnitSpec(mutation) {
  const args = ["vitest", "run", mutation.spec];
  if (mutation.grep) args.push("-t", JSON.stringify(mutation.grep));

  let output = "";
  let threw = false;
  try {
    output = execFileSync("npx", args, {
      cwd: specRoot(mutation),
      stdio: "pipe",
      shell: true,
      encoding: "utf8",
    });
  } catch (error) {
    threw = true;
    output = String(error?.stdout ?? "") + String(error?.stderr ?? "");
  }

  const passed = Number(/Tests\s+.*?(\d+) passed/.exec(output)?.[1] ?? "0");
  const failed = Number(/Tests\s+(\d+) failed/.exec(output)?.[1] ?? "0");

  if (passed + failed === 0) {
    return {
      ...mutation,
      verdict: "VACUOUS",
      detail: mutation.grep
        ? `no test in ${mutation.spec} matches -t "${mutation.grep}". The test was renamed or removed; this guard has no coverage.`
        : `${mutation.spec} ran no tests. The spec was renamed or removed; this guard has no coverage.`,
    };
  }

  return threw
    ? { ...mutation, verdict: "KILLED", detail: "tests failed with the guard broken" }
    : { ...mutation, verdict: "SURVIVED", detail: "tests passed with the guard broken" };
}

/**
 * Whether a mutation is to a migration the database suite runs against.
 *
 * Writing such a file changes nothing the tests can see. The database was
 * migrated before the run began and nothing here migrates it again, so for as
 * long as these entries existed a mutant in a migration reached disk and never
 * reached PostgreSQL. Every one of them reported SURVIVED — three in one
 * sweep, beside every TypeScript mutant in the same suite reporting KILLED —
 * which reads as three guards with fake coverage when the truth was that none
 * of the three had been tested at all.
 */
function mutatesDatabase(mutation) {
  return mutation.suite === "db" && /supabase\/migrations\/[^/]+\.sql$/.test(mutation.file);
}

/** The running Supabase database container, or undefined. */
function databaseContainer() {
  try {
    return execSync('docker ps --format "{{.Names}}"', { encoding: "utf8" })
      .split("\n")
      .map((name) => name.trim())
      .find((name) => name.startsWith("supabase_db_"));
  } catch {
    return undefined;
  }
}

/**
 * Runs a migration's SQL against the live database, in one transaction.
 *
 * One transaction so a file that fails halfway leaves nothing behind: the
 * verdict is then BROKEN, and the database is exactly as it was.
 */
function applyToDatabase(sql) {
  const container = databaseContainer();
  if (!container) return { ok: false, error: "no supabase_db_* container is running" };
  try {
    execFileSync(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-q",
        "-1",
        "-f",
        "-",
      ],
      { input: sql, stdio: "pipe", encoding: "utf8" },
    );
    return { ok: true };
  } catch (error) {
    const message = String(error?.stderr ?? error).trim();
    return {
      ok: false,
      error: message.split("\n").find((line) => line.includes("ERROR")) ?? message,
    };
  }
}

function run(mutation) {
  const file = join(root, mutation.file);
  const original = readFileSync(file, "utf8");

  const mutated = apply(mutation, original.replace(/\r\n/g, "\n"));
  if (mutated.error) return { ...mutation, verdict: "STALE", detail: mutated.error };

  /*
    The original is applied BEFORE anything is mutated, to prove it can be
    applied twice. Restoring the database afterwards means running it again, so
    a migration that cannot be re-run would leave the mutant in PostgreSQL for
    every later entry and every later test run. Better to refuse here, with the
    database untouched.
  */
  const database = mutatesDatabase(mutation);
  if (database) {
    const baseline = applyToDatabase(original);
    if (!baseline.ok) {
      return {
        ...mutation,
        verdict: "BROKEN",
        detail:
          `${mutation.file} cannot be re-applied (${baseline.error}), so its mutant cannot be put in ` +
          "front of the database. Make the migration re-runnable: create or replace, drop ... if exists.",
      };
    }
  }

  try {
    writeFileSync(file, mutated.source);

    if (database) {
      const applied = applyToDatabase(mutated.source);
      if (!applied.ok) {
        return {
          ...mutation,
          verdict: "BROKEN",
          detail: `the mutated migration does not apply (${applied.error}); a mutant PostgreSQL refuses proves nothing.`,
        };
      }
    }

    /*
      A mutation that does not compile makes the tests fail for the wrong
      reason, and "KILLED" would then mean nothing. Typecheck first: a broken
      mutation is a defect in this manifest, not evidence about the guard.
    */
    try {
      execFileSync("npx", ["tsc", "--noEmit"], { cwd: root, stdio: "pipe", shell: true });
    } catch {
      return {
        ...mutation,
        verdict: "BROKEN",
        detail:
          "the mutated source does not typecheck, so any test failure would be meaningless. Fix the mutation.",
      };
    }

    stopServer(mutation.suite === "db" ? DB_SUITE_PORT : SUITE_PORT);

    /*
      Unit specs run under Vitest, not Playwright.

      Until this existed the checker could only validate guards covered by an
      end-to-end spec, so every guard whose real coverage lived in a unit test
      was simply not mutation-testable — and there was nothing to say so. A
      guard is not "not covered"; it was "not checkable", and the two look
      identical from outside.

      The split is on the filename because that is what already distinguishes
      the two suites in this repo: `e2e/*.spec.ts` against a built server,
      and unit specs named `.test.ts` or `.test.tsx` under tests/, in jsdom.
    */
    if (/\.test\.tsx?$/.test(mutation.spec)) {
      return runUnitSpec(mutation);
    }

    /*
      A package with no end-to-end suite must say so rather than fall through.

      `apps/mobile` has Vitest and nothing else. An entry there naming a
      `.spec.ts` would otherwise be handed to this package's Playwright config,
      which would look for the file, not find it, and report VACUOUS — a
      verdict that reads as "the entry is stale" when the truth is "that suite
      does not exist". Those are different problems and only one of them is
      the author's.
    */
    if (mutation.package) {
      return {
        ...mutation,
        verdict: "BROKEN",
        detail: `package "${mutation.package}" has no end-to-end suite; name a .test.ts spec.`,
      };
    }

    /*
      Which suite, and therefore which config and which project.

      Until this existed the checker could only reach `playwright.config.ts`,
      so every guard whose real coverage lives in `e2e-db/` — the suite that
      runs against PostgreSQL, where the policies actually decide — was not
      mutation-testable at all. That is the worst place to have the gap: those
      thirty tests are the ones asserting that a refusal comes from the
      database rather than from a TypeScript branch mirroring it, and an
      untested assertion of that shape is exactly the "passes with the guard
      deleted" case this script was written for.

      The database entries cost more than the fixtures ones — each run builds
      and starts a server pointed at Docker — so they are opt-in per entry
      rather than the default, and `mutations.json` says which is which.
    */
    const args =
      mutation.suite === "db"
        ? [
            "playwright",
            "test",
            "--config=playwright.db.config.ts",
            mutation.spec,
            "--project=postgres",
            "--reporter=line",
          ]
        : ["playwright", "test", mutation.spec, "--project=chromium", "--reporter=line"];
    /*
      QUOTED. `shell: true` joins these args with spaces and hands the string
      to a shell, which re-splits it on whitespace — so a multi-word grep like
      "no API route answers a caller with no credential" arrived as `-g no`
      followed by "API", "route", "answers" as FILE filters.

      Fourteen of the fifteen grep-carrying entries were multi-word, so almost
      every one of them ran a selection other than the one it named. Most still
      reported KILLED, which is why it went unnoticed: a wrong selection that
      happens to include a failing test looks exactly like a right one.
    */
    if (mutation.grep) args.push("-g", JSON.stringify(mutation.grep));

    /*
      Check the selection is non-empty BEFORE trusting its result.

      A `spec` or `grep` that matches nothing makes Playwright exit cleanly
      having run no tests, which this read as SURVIVED — "tests passed with the
      guard broken" — when in truth no test ran at all. Both verdicts are
      meaningless against an empty selection, and the wrong one is dangerous:
      had the exit code gone the other way it would have reported KILLED and
      certified a guard that nothing was checking.

      This is not hypothetical. `proxy-excludes-api` named a test that had been
      renamed out of existence, so the guard on the proxy never minting a
      session for an API request sat uncovered behind a green-looking entry.

      A mutation checker that cannot detect its own vacuous entries has exactly
      the defect it exists to find.
    */
    let listed = "";
    try {
      listed = execFileSync("npx", [...args, "--list"], {
        cwd: root,
        stdio: "pipe",
        shell: true,
        encoding: "utf8",
      });
    } catch (error) {
      // Playwright exits non-zero on "No tests found", which is exactly the
      // case being detected — so a throw here means zero, not a malfunction.
      listed = String(error?.stdout ?? "");
    }
    const total = Number(/Total:\s+(\d+)\s+test/.exec(listed)?.[1] ?? "0");
    if (total === 0) {
      return {
        ...mutation,
        verdict: "VACUOUS",
        detail: mutation.grep
          ? `no test in ${mutation.spec} matches -g "${mutation.grep}". The test was renamed or removed; this guard has no coverage.`
          : `${mutation.spec} selected no tests. The spec was renamed or removed; this guard has no coverage.`,
      };
    }

    try {
      execFileSync("npx", args, { cwd: root, stdio: "pipe", shell: true });
      return { ...mutation, verdict: "SURVIVED", detail: "tests passed with the guard broken" };
    } catch {
      return { ...mutation, verdict: "KILLED", detail: "tests failed with the guard broken" };
    }
  } finally {
    writeFileSync(file, original);

    if (database) {
      const restored = applyToDatabase(original);
      if (!restored.ok) {
        // Every later verdict would be measured against a mutated database.
        console.error(
          `\nFAILED to restore ${mutation.file} in the database (${restored.error}).\n` +
            "PostgreSQL may still hold the mutant. Stopping; run `npx supabase db reset`.\n",
        );
        process.exit(4);
      }
    }
  }
}

const results = [];
for (const mutation of selected) {
  process.stdout.write(`- ${mutation.id} ... `);
  const result = run(mutation);
  results.push(result);
  process.stdout.write(`${result.verdict}\n`);
}

// Both, because a run may have started either kind of server and leaving one
// listening is how the next run silently tests a build nobody mutated.
stopServer(SUITE_PORT);
stopServer(DB_SUITE_PORT);

console.log("\n-------------------------------------------------------------");
for (const r of results) {
  const mark = r.verdict === "KILLED" ? "[ok]" : r.verdict === "SURVIVED" ? "[XX]" : "[??]";
  console.log(`${mark} ${r.verdict.padEnd(9)} ${r.id}`);
  console.log(`          ${r.guard}`);
  if (r.verdict !== "KILLED") console.log(`          -> ${r.detail}`);
}

if (treeState() !== baseline) {
  console.error("");
  console.error("The working tree does not match its pre-run state.");
  console.error("A mutation may not have been restored. Inspect and revert before continuing:");
  console.error(treeState());
  process.exit(3);
}

const bad = results.filter((r) => r.verdict !== "KILLED");
console.log(
  bad.length === 0
    ? `\nAll ${results.length} guards are genuinely covered.`
    : `\n${bad.length} of ${results.length} guards are NOT covered by the tests that claim to.`,
);
process.exit(bad.length === 0 ? 0 : 1);
