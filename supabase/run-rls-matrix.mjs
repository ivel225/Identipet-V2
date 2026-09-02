/**
 * Run the RLS policy matrix against the local database.
 *
 *   node supabase/run-rls-matrix.mjs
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

const here = dirname(fileURLToPath(import.meta.url));
const matrix = join(here, "tests", "rls-matrix.sql");

if (!existsSync(matrix)) {
  console.error(`Missing ${matrix}`);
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

  const db = names.split("\n").find((n) => n.trim().startsWith("supabase_db_"));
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
console.log(`Running the RLS policy matrix against ${container}.\n`);

/*
  ON_ERROR_STOP matters. The matrix ends with a DO block that RAISES when any
  probe failed or when too few probes ran; without this flag psql reports that
  error and still exits 0, so a failing gate would look like a passing one.
*/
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
    { input: readFileSync(matrix, "utf8"), encoding: "utf8" },
  );
  console.log(out);
  console.log("The database refuses every unauthorized action the matrix probes.");
} catch (error) {
  console.log(String(error?.stdout ?? ""));
  console.error(String(error?.stderr ?? "").trim());
  console.error("\nThe RLS policy matrix FAILED. The table above shows which probes.");
  process.exit(1);
}
