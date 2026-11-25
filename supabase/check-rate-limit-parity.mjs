/**
 * `public.rate_limit_budget` and the constants in `@identipet/domain` must
 * agree, number for number.
 *
 *   node supabase/check-rate-limit-parity.mjs --self-test
 *   node supabase/check-rate-limit-parity.mjs
 *
 * Deployment checklist item 14 moved five sliding windows out of process memory
 * and into PostgreSQL, and said of itself that "only the storage changes, not
 * the decision logic". The budgets are part of the decision, and they are now
 * written twice: once as `SCAN_RATE_LIMIT` and its four siblings, once as a
 * VALUES table inside the migration.
 *
 * A rule written once in TypeScript and once in SQL is a rule that drifts,
 * silently, because no single test exercises both. That sentence is quoted from
 * `scan-contract.ts` and it is the reason `check-scan-parity.mjs` exists; this
 * is the same argument applied to the numbers.
 *
 * ## Why the numbers could not simply live in one place
 *
 * They cannot be passed in. A function taking `(key, limit, window_ms)` lets
 * any caller ask for a limit of one million against their own key, and a limit
 * the limited party chooses is not a limit. So the SQL has to hold its own
 * copy, and the copy has to be checked.
 *
 * ## What drifting actually costs
 *
 * Not an outage — the limiter goes on working, at the wrong number, with
 * nothing to show for it. Sign-in is the one to think about: the constant says
 * ten attempts in five minutes, and if the SQL said ten in five SECONDS the
 * application would still refuse and still look correct, while a guessable
 * address got seven hundred and twenty guesses an hour instead of a hundred
 * and twenty.
 *
 * The live function is asked rather than the migration text parsed, because
 * what runs in the pilot is the function. A migration that was written
 * correctly and never applied would pass a text comparison.
 */

import { execFileSync, execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const domain = (file) => pathToFileURL(join(here, "..", "packages", "domain", "src", file)).href;

/*
  Imported and executed, not parsed, for the reason check-scan-parity gives:
  a rule cannot be compared by reading it. The constants live in two files
  because the scan and sync budgets belong to the limiter itself while the
  other three belong to the device contract -- so both are loaded rather than
  one being retyped here, which would make this a third copy.
*/
const { SCAN_RATE_LIMIT, SYNC_RATE_LIMIT, SYNC_LOG_RATE_LIMIT } = await import(
  domain("rate-limit.ts")
);
const { AUTH_RATE_LIMIT, TAG_ISSUE_RATE_LIMIT, PET_SEARCH_RATE_LIMIT } = await import(
  domain("device-contract.ts")
);

/**
 * Bucket name in the database, against the constant it must equal.
 *
 * Every limiter in the application appears here. `tests/unit/rate-limiters.test.ts`
 * counts the limiters that exist and fails if this list stops covering them —
 * the same reason the deployment checklist had to be corrected from "three" to
 * five. A parity gate that silently omits a limiter is worse than none, because
 * it reads as coverage.
 */
const BUCKETS = [
  ["scan", SCAN_RATE_LIMIT, "SCAN_RATE_LIMIT"],
  ["sync", SYNC_RATE_LIMIT, "SYNC_RATE_LIMIT"],
  ["sync_logs", SYNC_LOG_RATE_LIMIT, "SYNC_LOG_RATE_LIMIT"],
  ["signin", AUTH_RATE_LIMIT, "AUTH_RATE_LIMIT"],
  ["tag_issue", TAG_ISSUE_RATE_LIMIT, "TAG_ISSUE_RATE_LIMIT"],
  ["pet_search", PET_SEARCH_RATE_LIMIT, "PET_SEARCH_RATE_LIMIT"],
];

function container() {
  let name;
  try {
    name = execSync('docker ps --format "{{.Names}}"', { encoding: "utf8" })
      .split("\n")
      .find((n) => n.trim().startsWith("supabase_db_"))
      ?.trim();
  } catch {
    name = undefined;
  }

  if (!name) {
    console.error(
      "No supabase_db_* container is running, so rate_limit_budget cannot be\n" +
        "compared against the constants it mirrors.\n" +
        "  npx supabase start\n",
    );
    process.exit(2);
  }
  return name;
}

/** Every bucket the database knows, as `bucket|max_hits|window_ms`. */
function budgetsFromDatabase(name) {
  const sql = [
    "select b.bucket, g.max_hits, g.window_ms",
    "  from (values ('scan'),('sync'),('signin'),('tag_issue'),('pet_search'),('sync_logs')) as b(bucket)",
    "  cross join lateral public.rate_limit_budget(b.bucket) g",
    " order by b.bucket;",
  ].join("\n");

  const out = execFileSync(
    "docker",
    [
      "exec",
      "-i",
      name,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-tAf",
      "-",
    ],
    { encoding: "utf8", input: sql },
  );

  const found = new Map();
  for (const line of out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const [bucket, max, window] = line.split("|");
    found.set(bucket, { limit: Number(max), windowMs: Number(window) });
  }
  return found;
}

/**
 * Compare, and say which side is which.
 *
 * Extracted so the self-test can run it against a deliberately wrong map and
 * prove it reports rather than passes.
 */
export function compare(found, buckets = BUCKETS) {
  const problems = [];

  for (const [bucket, constant, constantName] of buckets) {
    const db = found.get(bucket);

    if (!db) {
      problems.push(`${bucket}: rate_limit_budget knows no such bucket (${constantName} exists)`);
      continue;
    }
    if (db.limit !== constant.limit) {
      problems.push(
        `${bucket}: database allows ${db.limit} per window, ${constantName} says ${constant.limit}`,
      );
    }
    if (db.windowMs !== constant.windowMs) {
      problems.push(
        `${bucket}: database window is ${db.windowMs}ms, ${constantName} says ${constant.windowMs}ms`,
      );
    }
  }

  /*
    A bucket in the database with no constant is also a drift, and the more
    dangerous direction: it is a limiter the application does not know it has,
    so nothing enforces it and nothing removes it.
  */
  for (const bucket of found.keys()) {
    if (!buckets.some(([name]) => name === bucket)) {
      problems.push(`${bucket}: the database has this bucket and no constant claims it`);
    }
  }

  return problems;
}

if (process.argv.includes("--self-test")) {
  let failures = 0;

  const truth = new Map(BUCKETS.map(([bucket, c]) => [bucket, { ...c }]));

  const clean = compare(truth);
  if (clean.length === 0) {
    console.log("[self-test] ok       matching budgets compare clean");
  } else {
    failures += 1;
    console.error("[self-test] FAILED   matching budgets should compare clean:", clean);
  }

  const wrongLimit = new Map(truth);
  wrongLimit.set("signin", { limit: 1000, windowMs: AUTH_RATE_LIMIT.windowMs });
  if (compare(wrongLimit).some((p) => p.startsWith("signin:"))) {
    console.log("[self-test] ok       a loosened sign-in limit is reported");
  } else {
    failures += 1;
    console.error("[self-test] FAILED   a loosened sign-in limit went unreported");
  }

  const wrongWindow = new Map(truth);
  // The case from the header: same count, window shortened from minutes to
  // seconds. Everything still refuses; the budget is six times looser an hour.
  wrongWindow.set("signin", { limit: AUTH_RATE_LIMIT.limit, windowMs: 5000 });
  if (compare(wrongWindow).some((p) => p.includes("window"))) {
    console.log("[self-test] ok       a shortened window is reported");
  } else {
    failures += 1;
    console.error("[self-test] FAILED   a shortened window went unreported");
  }

  const missing = new Map(truth);
  missing.delete("tag_issue");
  if (compare(missing).some((p) => p.includes("no such bucket"))) {
    console.log("[self-test] ok       a bucket the database lost is reported");
  } else {
    failures += 1;
    console.error("[self-test] FAILED   a missing bucket went unreported");
  }

  const extra = new Map(truth);
  extra.set("shadow", { limit: 5, windowMs: 1000 });
  if (compare(extra).some((p) => p.startsWith("shadow:"))) {
    console.log("[self-test] ok       a bucket no constant claims is reported");
  } else {
    failures += 1;
    console.error("[self-test] FAILED   an unclaimed bucket went unreported");
  }

  console.log(
    failures === 0
      ? "\nEvery comparison fires when it should. The check is real."
      : `\n${failures} self-test failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

const found = budgetsFromDatabase(container());
const problems = compare(found);

console.log(`Rate limit budgets, TypeScript vs rate_limit_budget: ${BUCKETS.length} compared.\n`);

if (problems.length === 0) {
  for (const [bucket, constant, constantName] of BUCKETS) {
    console.log(
      `  ok    ${bucket.padEnd(11)} ${String(constant.limit).padStart(3)} per ${
        constant.windowMs / 1000
      }s  (${constantName})`,
    );
  }
  console.log("\n  Both copies of every budget say the same number.");
  process.exit(0);
}

console.log(`  FAIL  ${problems.length} difference(s):\n`);
for (const problem of problems) console.log(`        ${problem}`);
console.log(
  "\nThe budgets are written twice: once in packages/domain, once in the VALUES\n" +
    "table inside supabase/migrations/*_rate_limit_shared_store.sql. The SQL is what\n" +
    "runs in the pilot. Decide which number is right, change the other, and say in\n" +
    "the migration comment why it moved.",
);
process.exit(1);
