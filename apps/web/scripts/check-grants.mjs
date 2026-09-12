#!/usr/bin/env node
/**
 * What `authenticated` may do at all, held against what its policies allow.
 *
 * Row Level Security decides which ROWS a signed-in account may touch. Table
 * privileges decide which COMMANDS it may issue in the first place, and the
 * two are separate locks. Supabase opens the second one for you: a new table
 * arrives with SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and
 * TRIGGER granted to `authenticated`, and migration 032 only stopped that for
 * tables created afterwards.
 *
 * Migration 043 narrowed the ones that already existed. This keeps them
 * narrow, because the failure mode is not a mistake — it is somebody adding a
 * table next year, copying the grant line above it, and nobody noticing that
 * the copy re-opened a door.
 *
 * ## The rule it enforces
 *
 *   1. No table grants TRUNCATE, REFERENCES or TRIGGER to `authenticated`.
 *      TRUNCATE is the one that matters: **RLS does not apply to it.** Every
 *      policy in this schema governs SELECT, INSERT, UPDATE and DELETE; a
 *      truncate empties the table regardless. No policy can close that, so
 *      the privilege is the only lock there is.
 *
 *   2. No table grants a WRITE command that no policy permits. A grant with no
 *      matching policy cannot be used — the policy refuses it — so it is dead
 *      weight that describes an intention nobody has. Worse, it is the thing
 *      that decides how far a future policy mistake reaches.
 *
 * Reads are deliberately not checked the same way: `owners` has a SELECT
 * policy and no SELECT grant, on purpose, because household coordinates are
 * read through entitlement-checked functions rather than by selecting the
 * table. A rule demanding they match would fail on the one table most
 * carefully locked down.
 *
 * Needs Docker and the local stack, like `check:db`. It reads the catalogue
 * rather than parsing SQL, so it describes the database that exists.
 */

import { execFileSync } from "node:child_process";

const CONTAINER = process.env.IDENTIPET_DB_CONTAINER ?? "supabase_db_IdentiPet";
const FORBIDDEN = ["TRUNCATE", "REFERENCES", "TRIGGER"];
const WRITES = ["INSERT", "UPDATE", "DELETE"];

function query(sql) {
  const out = execFileSync(
    "docker",
    [
      "exec",
      CONTAINER,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-t",
      "-A",
      "-F",
      "|",
      "-c",
      sql,
    ],
    { encoding: "utf8" },
  );
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split("|"));
}

function selfTest() {
  /*
    The check has to be able to fail. A grant nobody has is asserted absent,
    then one that every table has is asserted present — if either is wrong the
    reader below is broken and every verdict it gives is worthless.
  */
  const grants = query(`
    select table_name, privilege_type from information_schema.role_table_grants
    where grantee = 'authenticated' and table_schema = 'public'`);

  if (grants.length === 0) {
    console.error("self-test: no grants read at all — is the stack up?");
    process.exit(1);
  }
  if (grants.some(([, privilege]) => privilege === "TRUNCATE")) {
    console.error("self-test: TRUNCATE is still granted, so the rule below is not being applied");
    process.exit(1);
  }
  console.log("Self-test passed: the catalogue is readable and reports privileges.\n");
}

if (process.argv.includes("--self-test")) selfTest();

const grants = query(`
  select table_name, privilege_type from information_schema.role_table_grants
  where grantee = 'authenticated' and table_schema = 'public'`);

const policies = query(`
  select tablename, cmd from pg_policies where schemaname = 'public'`);

const granted = new Map();
for (const [table, privilege] of grants) {
  if (!granted.has(table)) granted.set(table, new Set());
  granted.get(table).add(privilege);
}

const permitted = new Map();
for (const [table, cmd] of policies) {
  if (!permitted.has(table)) permitted.set(table, new Set());
  // An ALL policy permits every command, which is how the manage-capability
  // tables are written.
  if (cmd === "ALL") for (const write of WRITES) permitted.get(table).add(write);
  else permitted.get(table).add(cmd);
}

const failures = [];

for (const [table, privileges] of granted) {
  for (const privilege of FORBIDDEN) {
    if (privileges.has(privilege)) {
      failures.push(
        `${table}: ${privilege} is granted to authenticated. ` +
          (privilege === "TRUNCATE"
            ? "RLS does not apply to TRUNCATE — no policy can stop it emptying this table."
            : "No application role has a use for this."),
      );
    }
  }

  for (const write of WRITES) {
    if (privileges.has(write) && !(permitted.get(table)?.has(write) ?? false)) {
      failures.push(
        `${table}: ${write} is granted to authenticated with no policy permitting it. ` +
          "Either the grant is dead weight, or a policy is missing and this is wider than intended.",
      );
    }
  }
}

console.log(`Checked ${granted.size} table(s) against ${permitted.size} table(s) with policies.\n`);

if (failures.length > 0) {
  console.error("Privileges wider than the policies behind them:\n");
  for (const failure of failures) console.error(`  ✖ ${failure}`);
  console.error(
    "\nSee migration 043. A table added since then has probably inherited Supabase's\n" +
      "default grant; narrow it in the migration that creates it.",
  );
  process.exit(1);
}

console.log("Every write privilege has a policy behind it, and no table can be truncated.");
console.log(
  "\nThis says nothing about whether the POLICIES are right — `pnpm check:db` does that.",
);
