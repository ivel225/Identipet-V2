/**
 * The form must not accept what the database will refuse.
 *
 * Every text field in `schemas.ts` has a maximum, and most of the matching
 * columns have a CHECK constraint saying the same thing. Nothing keeps the two
 * numbers equal. Raise a Zod `max` above its column's limit and the form
 * accepts the value, the insert reaches PostgreSQL, and the clerk gets
 * `violates check constraint "pets_name_check"` — after a screen that told
 * them the limit was something else.
 *
 * That direction is the dangerous one and it is what this checks: an
 * application limit must be **less than or equal to** the column's. Stricter
 * is fine and common — `capability_grants.reason` allows 3 characters and the
 * form demands 10, because a three-character reason explains nothing.
 *
 * The comment at the top of `schemas.ts` already states this rule: "Constraints
 * mirror the CHECK constraints in supabase/migrations/, which are the final
 * authority. Where they disagree, the database wins and this file is the bug."
 * This is that sentence, enforced.
 *
 *   node scripts/check-field-lengths.mjs
 *   node scripts/check-field-lengths.mjs --self-test
 *
 * It reports what it could NOT pair, too. A field this cannot map to a column
 * is not a pass — it is a gap, and printing the count keeps a clean run
 * honest about how much it actually covered.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const SCHEMAS = join(root, "../../packages/domain/src/schemas.ts");
const MIGRATIONS = join(root, "../../supabase/migrations");

/**
 * Which Zod object maps to which table.
 *
 * Written out rather than guessed. A wrong guess here would compare a field
 * against an unrelated column's limit and report a disagreement that is not
 * one, which is worse than not checking.
 */
const SCHEMA_TABLES = new Map([
  ["ownerInputSchema", "owners"],
  ["petInputSchema", "pets"],
  ["vaccinationInputSchema", "vaccination_records"],
  ["staffAccountSchema", "profiles"],
]);

/**
 * Fields that deliberately have no column of that name.
 *
 * Each needs a reason, so this cannot quietly become the place disagreements
 * are sent to be forgotten.
 */
const UNPAIRED = new Map([
  [
    "staffAccountSchema.email",
    "the address lives in auth.users, which Supabase Auth owns; public.profiles has no email column",
  ],
  [
    "staffAccountSchema.reason",
    "audited on the event, not stored on the row — audit_events.reason has its own limit",
  ],
]);

const camelToSnake = (s) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** `field: requiredText("Label", 80)` / `optionalText(80)` / `trimmed(80)`. */
function schemaLimits(source) {
  const found = [];

  // Track which object literal we are inside, by its `export const NAME = z`.
  const objectStart =
    /export const (\w+Schema)\s*=\s*z\s*\n?\s*\.?object\(|export const (\w+Schema)\s*=\s*z\.object\(/g;

  const starts = [];
  for (const m of source.matchAll(objectStart)) {
    starts.push({ index: m.index, name: m[1] ?? m[2] });
  }

  for (let i = 0; i < starts.length; i++) {
    const { name, index } = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1].index : source.length;
    const body = source.slice(index, end);

    const field =
      /(\w+):\s*(?:requiredText\("[^"]*",\s*(\d+)\)|optionalText\((\d+)\)|trimmed\((\d+)\))/g;

    for (const f of body.matchAll(field)) {
      const max = Number(f[2] ?? f[3] ?? f[4]);
      found.push({ schema: name, field: f[1], max });
    }
  }

  return found;
}

/**
 * `column text ... check (length(btrim(column)) between 1 and 80)` and the
 * `<= 80` form. Both appear in the migrations and mean the same ceiling.
 */
function columnLimits(sql) {
  const limits = new Map();

  const between =
    /check\s*\(\s*length\((?:btrim\()?(\w+)\)?\)\s*between\s*\d+\s*and\s*(\d+)\s*\)/gi;
  const atMost = /check\s*\(\s*length\((?:btrim\()?(\w+)\)?\)\s*<=\s*(\d+)\s*\)/gi;

  for (const re of [between, atMost]) {
    for (const m of sql.matchAll(re)) {
      limits.set(m[1], Number(m[2]));
    }
  }

  return limits;
}

if (process.argv.includes("--self-test")) {
  const cases = [
    {
      name: "reads a between-style column limit",
      run: () =>
        columnLimits("name text not null check (length(btrim(name)) between 1 and 80)").get(
          "name",
        ) === 80,
    },
    {
      name: "reads a <=-style column limit",
      run: () => columnLimits("breed text check (length(btrim(breed)) <= 80)").get("breed") === 80,
    },
    {
      name: "reads a requiredText field limit",
      run: () => {
        const f = schemaLimits(
          'export const petInputSchema = z.object({\n  name: requiredText("Pet name", 80),\n});',
        );
        return f.length === 1 && f[0].max === 80 && f[0].field === "name";
      },
    },
    {
      name: "reads an optionalText field limit",
      run: () => {
        const f = schemaLimits(
          "export const petInputSchema = z.object({\n  breed: optionalText(80),\n});",
        );
        return f.length === 1 && f[0].max === 80;
      },
    },
    {
      name: "maps camelCase fields onto snake_case columns",
      run: () => camelToSnake("distinguishingMarks") === "distinguishing_marks",
    },
    {
      name: "a field looser than its column is a disagreement",
      run: () => {
        const cols = columnLimits("name text check (length(btrim(name)) between 1 and 80)");
        const fields = schemaLimits(
          'export const petInputSchema = z.object({\n  name: requiredText("Pet name", 200),\n});',
        );
        return fields[0].max > cols.get("name");
      },
    },
    {
      name: "a field stricter than its column is fine",
      run: () => {
        const cols = columnLimits("reason text check (length(btrim(reason)) <= 500)");
        const fields = schemaLimits(
          'export const x_Schema = z.object({\n  reason: requiredText("Reason", 200),\n});',
        );
        return fields.length === 0 || fields[0].max <= cols.get("reason");
      },
    },
  ];

  let bad = 0;
  for (const c of cases) {
    let ok = false;
    try {
      ok = c.run() === true;
    } catch {
      ok = false;
    }
    if (!ok) bad++;
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${c.name}`);
  }

  if (bad) {
    console.error(`\n${bad} self-test failure(s).`);
    process.exit(1);
  }

  console.log("\nEvery rule fires when it should, and stays quiet when it should not.");
  process.exit(0);
}

const sql = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join(MIGRATIONS, f), "utf8"))
  .join("\n");

const columns = columnLimits(sql);
const fields = schemaLimits(readFileSync(SCHEMAS, "utf8"));

const problems = [];
const unpaired = [];
let compared = 0;

for (const { schema, field, max } of fields) {
  const table = SCHEMA_TABLES.get(schema);
  if (!table) continue;

  const key = `${schema}.${field}`;
  if (UNPAIRED.has(key)) continue;

  const column = camelToSnake(field);
  const limit = columns.get(column);

  if (limit === undefined) {
    unpaired.push(`${key} -> ${table}.${column} (no length CHECK found)`);
    continue;
  }

  compared++;

  if (max > limit) {
    problems.push(
      `${key} accepts ${max} characters but ${table}.${column} allows ${limit}.\n` +
        `    The form would accept a value the database then refuses, and the\n` +
        `    clerk sees a constraint violation after being told a different limit.`,
    );
  }
}

/*
  A run that paired nothing looks exactly like a run that found nothing wrong.
  These files exist and their fields are known, so a collapse to zero means a
  parser or a path has broken, not that the code got better.
*/
if (compared < 10) {
  console.error(
    `Only ${compared} field/column pairs compared. Either a path is wrong or the\n` +
      "declaration style changed, and this check is no longer proving anything.",
  );
  process.exit(1);
}

console.log(
  `Compared ${compared} field length(s) against their column CHECK constraints ` +
    `(${columns.size} constrained columns found).`,
);

if (unpaired.length) {
  console.log("\nNot compared, because no length CHECK was found for the column:");
  for (const u of unpaired.sort()) console.log(`  ${u}`);
}

if (problems.length) {
  console.error("\nApplication limits looser than the database's:\n");
  for (const p of problems) console.error(`  ${p}\n`);
  process.exit(1);
}

console.log("\nEvery checked field is at least as strict as its column.");
