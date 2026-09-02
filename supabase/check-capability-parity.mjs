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

/** The same matrix, from the running database. */
function databaseMatrix() {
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

const ts = typescriptMatrix();
const db = databaseMatrix();

/*
  Sanity-check the inputs before comparing them. Two empty matrices agree
  perfectly and prove nothing — the exact shape a parse that silently found
  nothing would take.
*/
const totalTs = ROLES.reduce((n, r) => n + ts[r].length, 0);
const totalDb = ROLES.reduce((n, r) => n + db[r].length, 0);
if (totalTs === 0 || totalDb === 0) {
  console.error(
    `Refusing to compare: TypeScript has ${totalTs} capability assignments and the ` +
      `database has ${totalDb}. One of the two was not read correctly.`,
  );
  process.exit(2);
}

const problems = [];
for (const role of ROLES) {
  for (const capability of ts[role]) {
    if (!db[role].includes(capability)) {
      problems.push(
        `${role}: TypeScript grants \`${capability}\` and the database does not — ` +
          "the UI will offer an action the server refuses",
      );
    }
  }
  for (const capability of db[role]) {
    if (!ts[role].includes(capability)) {
      problems.push(
        `${role}: the database grants \`${capability}\` and TypeScript does not — ` +
          "the office is entitled to something the interface never offers",
      );
    }
  }
}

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

if (problems.length > 0) {
  console.error(`\n${problems.length} disagreement(s):\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  `\nThe two matrices are identical across ${ROLES.length} roles and ` +
    `${totalTs} capability assignments.`,
);
