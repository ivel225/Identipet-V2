/**
 * The TypeScript capability matrix and the database's must be identical.
 *
 *   node supabase/check-capability-parity.mjs
 *
 * Two copies of the same authorization rule exist by design. `has_capability()`
 * in SQL is what actually stops a request; `capabilitiesFor()` in TypeScript is
 * what decides whether the interface offers the control at all. Both are
 * necessary — hiding a button is not authorization, and an application that
 * cheerfully renders actions the server will refuse is unusable.
 *
 * What is NOT acceptable is the two disagreeing, and until the database ran
 * there was no way to compare them. The handoff has said for most of this
 * project's life that access rules are enforced by "TypeScript that mirrors the
 * SQL" and that "a mirror is not the thing". This is the check that makes the
 * mirror verifiable.
 *
 * The failure modes are asymmetric and both bad:
 *
 *   * TypeScript grants what SQL does not — the UI offers an action, the user
 *     takes it, and the database refuses. Looks like a broken application.
 *   * SQL grants what TypeScript does not — a capability the office is entitled
 *     to is invisible, so nobody knows it exists. Looks like a missing feature,
 *     and will be "fixed" by granting something else.
 *
 * This matters more after the repository is wired to Supabase, not less: today
 * a divergence is latent, and the day the app reads through Postgres it becomes
 * an authorization bug.
 */

import { execFileSync, execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "packages", "domain", "src", "capabilities.ts");

/** The roles the schema knows. Field personnel hold nothing by default. */
const ROLES = ["administrator", "veterinary_staff", "field_personnel"];

/**
 * Parse ROLE_DEFAULTS out of the TypeScript.
 *
 * That constant describes itself, in its own docstring, as a "client-side
 * mirror of public.role_default_capabilities (migration 001)". This is the
 * check that the mirror still reflects.
 *
 * Read from source rather than imported, because the import would need a
 * TypeScript loader and this has to run as a plain script beside the SQL gates.
 * The parse is deliberately strict: a shape it does not recognise is an error,
 * never an empty list, because "no capabilities found" would otherwise look
 * exactly like agreement with a database that also had none.
 */
function typescriptMatrix() {
  const code = readFileSync(source, "utf8");
  const start = code.indexOf("ROLE_DEFAULTS");
  if (start === -1) throw new Error(`ROLE_DEFAULTS not found in ${source}`);

  const matrix = {};
  for (const role of ROLES) {
    const at = code.indexOf(`${role}:`, start);
    if (at === -1) throw new Error(`role ${role} is missing from the TypeScript matrix`);

    const open = code.indexOf("[", at);
    const close = code.indexOf("]", open);
    if (open === -1 || close === -1) throw new Error(`could not read ${role}'s capability list`);

    matrix[role] = [...code.slice(open, close).matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort();
  }
  return matrix;
}

/** The running database, or a refusal that says how to start one. */
function containerName() {
  let container;
  try {
    container = execSync('docker ps --format "{{.Names}}"', { encoding: "utf8" })
      .split("\n")
      .find((n) => n.trim().startsWith("supabase_db_"))
      ?.trim();
  } catch {
    container = undefined;
  }

  if (!container) {
    console.error(
      "No supabase_db_* container is running, so the two matrices cannot be compared.\n" +
        "  npx supabase start\n",
    );
    process.exit(2);
  }
  return container;
}

/** The same matrix, from the running database. */
function databaseMatrix() {
  const container = containerName();

  const out = execFileSync(
    "docker",
    [
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-tAc",
      "select role::text, capability::text from public.role_default_capabilities order by 1, 2;",
    ],
    { encoding: "utf8" },
  );

  const matrix = Object.fromEntries(ROLES.map((r) => [r, []]));
  for (const line of out.split("\n")) {
    const [role, capability] = line.trim().split("|");
    if (!role || !capability) continue;
    if (!(role in matrix)) {
      console.error(`The database has a role the TypeScript does not know: ${role}`);
      process.exit(1);
    }
    matrix[role].push(capability);
  }
  for (const role of ROLES) matrix[role].sort();
  return matrix;
}

/**
 * Whether either side was read so badly that comparing them proves nothing.
 *
 * Counted in TOTAL rather than per role, deliberately: field personnel hold
 * nothing by default, so a per-role emptiness check would refuse every honest
 * run.
 */
function tooEmptyToCompare(tsMatrix, dbMatrix, roles = ROLES) {
  const count = (m) => roles.reduce((n, r) => n + (m[r] ?? []).length, 0);
  return count(tsMatrix) === 0 || count(dbMatrix) === 0;
}

if (process.argv.includes("--self-test")) {
  let failures = 0;
  const say = (ok, what) => {
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${what}`);
    if (!ok) failures += 1;
  };

  const TRUTH = {
    administrator: ["manage_users", "view_audit_log"],
    veterinary_staff: ["manage_tags"],
    field_personnel: [],
  };
  const copy = (m) => JSON.parse(JSON.stringify(m));

  say(compareMatrices(TRUTH, copy(TRUTH)).length === 0, "identical matrices compare clean");

  const uiOnly = copy(TRUTH);
  uiOnly.field_personnel = ["manage_users"];
  say(
    compareMatrices(uiOnly, TRUTH).some((problem) => problem.includes("the server refuses")),
    "a capability only the interface grants is reported",
  );

  const dbOnly = copy(TRUTH);
  dbOnly.field_personnel = ["manage_users"];
  say(
    compareMatrices(TRUTH, dbOnly).some((problem) => problem.includes("never offers")),
    "a capability only the database grants is reported",
  );

  say(!tooEmptyToCompare(TRUTH, TRUTH), "a role that legitimately holds nothing is still compared");
  say(
    tooEmptyToCompare({ administrator: [], veterinary_staff: [], field_personnel: [] }, TRUTH),
    "a matrix read as entirely empty is refused rather than compared",
  );

  /*
    The parse itself, on the real file. `ROLE_DEFAULTS` is read with string
    indexing and a regex, so the failure worth catching is it quietly finding
    nothing -- which would make every future run agree with anything.
  */
  const parsed = typescriptMatrix();
  const total = ROLES.reduce((n, r) => n + parsed[r].length, 0);
  say(total > 0, `ROLE_DEFAULTS parses out of source (${total} assignments)`);
  say(
    parsed.administrator.length > parsed.field_personnel.length,
    "and the parse is not returning the same list for every role",
  );

  // The other half of the same model, and its own separate parse.
  const window = typescriptScanWindowMs();
  say(window > 0, `LOCATION_SCAN_WINDOW_MS parses out of source (${window} ms)`);

  console.log("");
  console.log(
    failures === 0
      ? "Every comparison fires when it should. The check is real."
      : `${failures} self-test failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

const ts = typescriptMatrix();
const db = databaseMatrix();

/*
  Sanity-check the inputs before comparing them. Two empty matrices agree
  perfectly and prove nothing — the exact shape a parse that silently found
  nothing would take.
*/
const totalTs = ROLES.reduce((n, r) => n + ts[r].length, 0);
const totalDb = ROLES.reduce((n, r) => n + db[r].length, 0);
if (tooEmptyToCompare(ts, db)) {
  console.error(
    `Refusing to compare: TypeScript has ${totalTs} capability assignments and the ` +
      `database has ${totalDb}. One of the two was not read correctly.`,
  );
  process.exit(2);
}

/**
 * Every way the two matrices can disagree, as sentences.
 *
 * Extracted so `--self-test` can run it against deliberately wrong matrices and
 * prove it reports rather than passes. This was the only parity gate in the
 * project with no self-test, which mattered more here than elsewhere: the
 * TypeScript side is PARSED OUT OF SOURCE with a regex, and a regex that
 * silently matches nothing is the classic way a gate goes green for ever.
 *
 * The empty-matrix refusal above guards that direction. The sibling risk is the
 * COMPARISON never firing, which was verified by hand once while this was
 * written -- granting `manage_users` to `field_personnel` was reported
 * correctly -- and a check verified by hand once, before the last change
 * anybody makes, is a check that expires.
 */
function compareMatrices(tsMatrix, dbMatrix, roles = ROLES) {
  const found = [];

  for (const role of roles) {
    for (const capability of tsMatrix[role] ?? []) {
      if (!(dbMatrix[role] ?? []).includes(capability)) {
        found.push(
          `${role}: TypeScript grants \`${capability}\` and the database does not -- ` +
            "the UI will offer an action the server refuses",
        );
      }
    }
    for (const capability of dbMatrix[role] ?? []) {
      if (!(tsMatrix[role] ?? []).includes(capability)) {
        found.push(
          `${role}: the database grants \`${capability}\` and TypeScript does not -- ` +
            "the office is entitled to something the interface never offers",
        );
      }
    }
  }

  return found;
}

const problems = compareMatrices(ts, db);

console.log("Default capabilities, TypeScript vs database:\n");
for (const role of ROLES) {
  const agree = ts[role].join(",") === db[role].join(",");
  console.log(
    `  ${agree ? " ok " : "FAIL"}  ${role.padEnd(18)} ${ts[role].length} capability(ies)`,
  );
  if (!agree) {
    console.log(`          typescript: ${ts[role].join(", ") || "(none)"}`);
    console.log(`          database:   ${db[role].join(", ") || "(none)"}`);
  }
}

/*
  The other half of the same authorization model: the window.

  `view_exact_location` is held outright by administrators and veterinary
  staff, and EARNED per household by field personnel through a recent scan of
  one of that household's animals. How recent is a privacy decision — a field
  officer needs the address of the household whose dog is in front of them, not
  a browsable directory of where everyone in the city lives — and it is written
  in two places: `location_scan_window()` in SQL, and `LOCATION_SCAN_WINDOW_MS`
  in `lib/location/access.ts`, whose comment says only "Mirrors
  location_scan_window()".

  Nothing checked that. Shortening the SQL window for privacy would leave the
  fixture-backed suite passing against the old number, and the two would
  disagree about how long a field officer may see an address with nothing
  anywhere going red.
*/
function typescriptScanWindowMs() {
  const path = join(here, "..", "apps", "web", "src", "lib", "location", "access.ts");
  const match = /LOCATION_SCAN_WINDOW_MS\s*=\s*([^;]+);/.exec(readFileSync(path, "utf8"));
  if (!match) throw new Error(`LOCATION_SCAN_WINDOW_MS not found in ${path}`);

  /*
    Evaluated rather than matched against the literal `60 * 60 * 1000`. What
    has to agree is the VALUE, and a check that recognises only one spelling of
    an hour breaks the moment somebody writes it another way — which then reads
    as the rule being broken rather than the parser.

    Constrained to plain arithmetic first, so this cannot run whatever a future
    edit happens to put on that line.
  */
  const expression = match[1].trim();
  if (!/^[\d\s*+_]+$/.test(expression)) {
    throw new Error(
      `LOCATION_SCAN_WINDOW_MS is \`${expression}\`, which this will not evaluate. ` +
        "Keep it plain arithmetic, or teach this check to read the new shape.",
    );
  }
  return Number(new Function(`return (${expression.replace(/_/g, "")});`)());
}

function databaseScanWindowMs(container) {
  const out = execFileSync(
    "docker",
    [
      "exec",
      container,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-tAc",
      "select extract(epoch from public.location_scan_window()) * 1000;",
    ],
    { encoding: "utf8" },
  );
  return Number(out.trim());
}

const tsWindow = typescriptScanWindowMs();
const dbWindow = databaseScanWindowMs(containerName());
const windowsAgree = tsWindow === dbWindow;
const minutes = (ms) => `${ms / 60000} minute(s)`;

console.log("\nHow long a scan keeps justifying access:\n");
console.log(
  `  ${windowsAgree ? " ok " : "FAIL"}  location_scan_window   ` +
    `${minutes(tsWindow)} in TypeScript, ${minutes(dbWindow)} in the database`,
);

if (!windowsAgree) {
  problems.push(
    `the scan window is ${minutes(tsWindow)} in TypeScript and ${minutes(dbWindow)} in the ` +
      "database — the two disagree about how long a field officer may see a household's address",
  );
}

if (problems.length > 0) {
  console.error(`\n${problems.length} disagreement(s):\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  `\nThe two matrices are identical across ${ROLES.length} roles and ` +
    `${totalTs} capability assignments, and both sides time-box a scan the same way.`,
);
