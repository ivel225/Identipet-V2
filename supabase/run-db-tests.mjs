/**
 * Run every database test suite against the local stack.
 *
 *   node supabase/run-db-tests.mjs
 *
 * This is the project's own hard gate — "100% of unauthorized actions blocked"
 * — and it is the one check here that cannot be faked without a database. Every
 * other guard in this repository is application-level: it proves the app does
 * not ASK for something it should not have. This proves the database would
 * refuse if it did.
 *
 * Deliberately NOT part of `pnpm verify`. Verify has to run on a machine with
 * no Docker, and a gate that is skipped when a daemon is down is a gate that
 * reports success for the wrong reason. Run this explicitly, and before any
 * deployment.
 *
 * It talks to the container rather than to a connection string because psql is
 * inside the image and is not otherwise a dependency of this project.
 */

import { execFileSync, execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const testDir = join(here, "tests");

/*
  Discovered rather than listed. A suite added to this directory and forgotten
  in a hardcoded array is a suite that never runs, and nothing would say so.
*/
const suites = existsSync(testDir)
  ? readdirSync(testDir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
  : [];

if (suites.length === 0) {
  console.error(`No .sql suites found in ${testDir}`);
  process.exit(2);
}

/** The database container, found by name rather than assumed. */
function findContainer() {
  let names = "";
  try {
    names = execSync('docker ps --format "{{.Names}}"', { encoding: "utf8" });
  } catch {
    console.error(
      "Docker is not responding.\n\n" +
        "This gate needs the local Supabase stack:\n" +
        "  npx supabase start\n",
    );
    process.exit(2);
  }

  const databases = names
    .split(/\r?\n/)
    .map((n) => n.trim())
    .filter((n) => n.startsWith("supabase_db_"));
  const requested = process.env.IDENTIPET_DB_CONTAINER;
  if (requested && !databases.includes(requested)) {
    console.error(`Requested database container ${requested} is not running.`);
    process.exit(2);
  }
  if (!requested && databases.length > 1) {
    console.error(
      "Multiple local databases are running. Set IDENTIPET_DB_CONTAINER to the disposable test database.",
    );
    process.exit(2);
  }
  const db = requested || databases[0];
  if (!db) {
    console.error(
      "No supabase_db_* container is running.\n\n" +
        "  npx supabase start\n\n" +
        "Containers currently up:\n  " +
        (names.trim().split("\n").join("\n  ") || "(none)"),
    );
    process.exit(2);
  }
  return db.trim();
}

const container = findContainer();
console.log(`Running ${suites.length} database suite(s) against ${container}.\n`);

/*
  ON_ERROR_STOP matters. Each suite ends with a DO block that RAISES when any
  probe failed or when too few probes ran; without this flag psql reports that
  error and still exits 0, so a failing gate would look like a passing one.
*/
function runSuite(file) {
  try {
    const out = execFileSync(
      "docker",
      [
        "exec",
        "-i",
        container,
        "psql",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-v",
        "ON_ERROR_STOP=1",
        "-f",
        "-",
      ],
      // Read directly rather than shelling out to `type`/`cat`: one fewer shell
      // in the chain, and no platform assumption about which one exists.
      { input: readFileSync(join(testDir, file), "utf8"), encoding: "utf8" },
    );
    console.log(out);
    return true;
  } catch (error) {
    console.log(String(error?.stdout ?? ""));
    console.error(String(error?.stderr ?? "").trim());
    console.error(`\n${file} FAILED. The table above shows which probes.`);
    return false;
  }
}

/*
  Every suite runs even when an earlier one fails. Stopping at the first
  failure hides how much else is broken, and these suites are independent —
  each opens its own transaction and rolls it back.
*/
const failed = suites.filter((file) => !runSuite(file));

console.log("─".repeat(70));
for (const file of suites) {
  console.log(`${failed.includes(file) ? "FAIL" : " ok "}  ${file}`);
}

if (failed.length > 0) {
  console.error(`\n${failed.length} of ${suites.length} database suite(s) failed.`);
  process.exit(1);
}

console.log(`\nAll ${suites.length} database suite(s) passed against a real database.`);
