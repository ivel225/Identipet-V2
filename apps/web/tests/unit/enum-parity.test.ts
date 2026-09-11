import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every SQL enum and its TypeScript union must contain the same values.
 *
 * The two are written in different files, in different languages, months
 * apart, and **nothing executes the SQL** — so a divergence between them is
 * invisible until the migration runs, at which point it is a production
 * incident rather than a type error.
 *
 * This is not hypothetical. `public.sync_entity` declared `location_capture`
 * while `syncEntitySchema` accepted `household_location`. They mean the same
 * thing and were spelled differently, so every offline location the mobile
 * outbox had queued would have been refused by the enum the moment the
 * database was attached — taking the entire offline capture flow with it. The
 * mismatch had been sitting there since the schema was written.
 *
 * The parse is deliberately textual on both sides. TypeScript union members do
 * not exist at runtime, so there is nothing to import; and reading the
 * migration rather than a summary of it is the same discipline the barangay
 * parity test uses.
 */

const ROOT = join(import.meta.dirname, "../../../..");
const MIGRATIONS = join(ROOT, "supabase/migrations");
const DOMAIN = join(ROOT, "packages/domain/src");

/**
 * Every enum as the migrations leave it: each `create type public.x as enum`,
 * plus every later `alter type public.x add value`, applied in migration order.
 *
 * The second half was missing until migration 036 added `unassigned` to
 * `scan_result` that way, and this reported the enum and the union as having
 * drifted when it was the parse that was a migration behind.
 */
function sqlEnums(): Map<string, string[]> {
  const found = new Map<string, string[]>();

  // Sorted: the timestamp prefix is the order PostgreSQL applies them in.
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), "utf8");
    for (const match of sql.matchAll(/create type public\.(\w+) as enum\s*\(([\s\S]*?)\)\s*;/g)) {
      // Strip `-- comments` first: several carry apostrophes and a quoted
      // example or two, which would otherwise be parsed as members.
      const body = match[2].replace(/--[^\n]*/g, "");
      const members = [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
      found.set(match[1]!, members);
    }
    for (const match of sql.matchAll(
      /alter type public\.(\w+)\s+add value\s+(?:if not exists\s+)?'([^']+)'/g,
    )) {
      const members = found.get(match[1]!) ?? [];
      if (!members.includes(match[2]!)) members.push(match[2]!);
      found.set(match[1]!, members);
    }
  }

  return found;
}

/** Union members declared in the domain package, by type name. */
function tsUnions(): Map<string, string[]> {
  const found = new Map<string, string[]>();

  for (const file of readdirSync(DOMAIN).filter((f) => f.endsWith(".ts"))) {
    const source = readFileSync(join(DOMAIN, file), "utf8");

    // `export type X = "a" | "b";`
    for (const match of source.matchAll(/export type (\w+) =\s*([^;]*?);/g)) {
      const members = [...match[2]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
      if (members.length > 0) found.set(match[1]!, members);
    }

    // `export const xSchema = z.enum([...])` — SyncEntity is derived this way.
    for (const match of source.matchAll(/export const (\w+)Schema = z\.enum\(\[([^\]]*)\]\)/g)) {
      const members = [...match[2]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
      const name = match[1]!.charAt(0).toUpperCase() + match[1]!.slice(1);
      if (members.length > 0) found.set(name, members);
    }
  }

  return found;
}

/** snake_case SQL type name to the PascalCase TypeScript one. */
function pascal(sqlName: string): string {
  return sqlName
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/**
 * Values the database knows and the application deliberately does not.
 *
 * Each needs a reason. A SQL enum being a superset is only acceptable when the
 * application has decided not to produce that value yet — never when the two
 * simply drifted.
 */
const SQL_ONLY: Record<string, Record<string, string>> = {
  sync_entity: {
    scan_event:
      "The database can queue an offline scan. The first release's contract deliberately does " +
      "not, per the comment on syncEntitySchema — offline scans are recorded as telemetry on " +
      "reconnect rather than replayed as operations.",
  },
};

/**
 * SQL enums with no TypeScript counterpart at all.
 *
 * Listed explicitly rather than skipped silently, so adding a SQL enum and
 * forgetting its union is a failing test rather than a quiet omission.
 */
const NO_TS_COUNTERPART: Record<string, string> = {
  scan_source:
    'Modelled inline on ScanEvent as `source: "online" | "offline_queued"` rather than as a ' +
    "named export. Checked below against that inline union instead.",
};

describe("the SQL enums and the TypeScript unions agree", () => {
  const sql = sqlEnums();
  const ts = tsUnions();

  it("finds the enums it means to check", () => {
    // If the migration format changes and this parses nothing, every case
    // below would pass vacuously.
    expect(sql.size, "no SQL enums were parsed — the check is not running").toBeGreaterThan(8);
    expect(ts.size, "no TypeScript unions were parsed").toBeGreaterThan(8);
  });

  for (const [sqlName, sqlMembers] of sqlEnums()) {
    if (sqlName in NO_TS_COUNTERPART) continue;

    it(`public.${sqlName} matches ${pascal(sqlName)}`, () => {
      const tsMembers = ts.get(pascal(sqlName));
      expect(
        tsMembers,
        `public.${sqlName} has no TypeScript union named ${pascal(sqlName)}. Add one, or add it ` +
          "to NO_TS_COUNTERPART with a reason.",
      ).toBeDefined();

      const allowed = SQL_ONLY[sqlName] ?? {};
      const expectedInTs = sqlMembers.filter((m) => !(m in allowed));

      // Both directions. A value only in SQL is a row the application cannot
      // represent; a value only in TypeScript is a write the database refuses.
      expect([...tsMembers!].sort(), `${pascal(sqlName)} does not match public.${sqlName}`).toEqual(
        [...expectedInTs].sort(),
      );
    });
  }

  it("scan_source matches the inline union on ScanEvent", () => {
    const types = readFileSync(join(DOMAIN, "types.ts"), "utf8");
    const inline = /source:\s*((?:"[a-z_]+"\s*\|?\s*)+);/.exec(types);
    expect(inline, "the inline source union on ScanEvent moved").not.toBeNull();

    const members = [...inline![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
    expect([...members].sort()).toEqual([...sql.get("scan_source")!].sort());
  });

  it("every SQL-only value has a stated reason", () => {
    /*
      Guards the allowlist itself. Without this, someone resolving a parity
      failure could quietly add the offending value here and the test would go
      green having proved nothing.
    */
    for (const [enumName, values] of Object.entries(SQL_ONLY)) {
      for (const [value, reason] of Object.entries(values)) {
        expect(
          sql.get(enumName),
          `SQL_ONLY names ${enumName}, which no longer exists`,
        ).toBeDefined();
        expect(
          sql.get(enumName),
          `SQL_ONLY allows ${enumName}.${value}, which is not in the enum any more`,
        ).toContain(value);
        expect(reason.length, `${enumName}.${value} needs a real reason`).toBeGreaterThan(40);
      }
    }
  });
});
