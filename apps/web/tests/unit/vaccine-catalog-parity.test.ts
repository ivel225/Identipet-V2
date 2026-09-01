import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { VACCINE_CATALOG, type Vaccine } from "@identipet/domain";

/**
 * The TypeScript catalog and the SQL seed must agree.
 *
 * `packages/domain/src/vaccines.ts` is what the app reads today, because there
 * is no database. Migration 005 is what it will read once there is one. If
 * they drift, the pilot's vaccination records change meaning on the day the
 * database is attached — silently, and only for vaccines that moved.
 *
 * This test parses the migration rather than trusting a comment to keep them
 * aligned. It is deliberately strict about `code` and `defaultIntervalDays`:
 * a code is a permanent identifier that historical records point at, and an
 * interval that differs between the two produces different booster dates for
 * the same dose depending on which layer computed it.
 */

const MIGRATION = join(
  import.meta.dirname,
  "../../../../supabase/migrations/20260901000005_vaccine_catalog_seed.sql",
);

/** One `('code', 'name', '{species}', interval, active)` tuple from the insert. */
interface SeedRow {
  code: string;
  name: string;
  species: string[];
  defaultIntervalDays: number | null;
  active: boolean;
}

function parseSeed(sql: string): SeedRow[] {
  // Only the VALUES list of the insert, so the trailing `update ... where code
  // not in (...)` guard cannot be mistaken for data.
  const start = sql.indexOf("values");
  const end = sql.indexOf("on conflict");
  expect(start, "the insert's VALUES clause").toBeGreaterThan(-1);
  expect(end, "the ON CONFLICT clause").toBeGreaterThan(start);

  const body = sql.slice(start + "values".length, end);

  const rows: SeedRow[] = [];
  const tuple =
    /\(\s*'([^']+)'\s*,\s*'((?:[^']|'')*)'\s*,\s*'\{([^}]*)\}'\s*,\s*(\d+|null)\s*,\s*(true|false)\s*\)/gi;

  for (const m of body.matchAll(tuple)) {
    rows.push({
      code: m[1]!,
      name: m[2]!.replace(/''/g, "'"),
      species: m[3]!
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean),
      defaultIntervalDays: m[4]!.toLowerCase() === "null" ? null : Number(m[4]),
      active: m[5]!.toLowerCase() === "true",
    });
  }
  return rows;
}

const seeded = parseSeed(readFileSync(MIGRATION, "utf8"));
const byCode = (rows: { code: string }[]) => [...rows].sort((a, b) => a.code.localeCompare(b.code));

describe("the SQL seed parses at all", () => {
  it("finds rows, rather than silently comparing two empty lists", () => {
    // Without this, a regex that stopped matching would make every assertion
    // below pass vacuously.
    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.length).toBe(VACCINE_CATALOG.length);
  });
});

describe("TypeScript and SQL agree", () => {
  it("on which vaccines exist", () => {
    expect(byCode(seeded).map((r) => r.code)).toEqual(
      byCode([...VACCINE_CATALOG]).map((v) => v.code),
    );
  });

  it("on every field of every vaccine", () => {
    const ts = new Map<string, Vaccine>(VACCINE_CATALOG.map((v) => [v.code, v]));

    for (const row of seeded) {
      const vaccine = ts.get(row.code);
      expect(
        vaccine,
        `${row.code} is seeded in SQL but missing from the TypeScript catalog`,
      ).toBeDefined();

      expect(row.name, `${row.code}: name`).toBe(vaccine!.name);
      expect(row.defaultIntervalDays, `${row.code}: interval`).toBe(vaccine!.defaultIntervalDays);
      expect(row.active, `${row.code}: active`).toBe(vaccine!.active);
      expect([...row.species].sort(), `${row.code}: species`).toEqual([...vaccine!.species].sort());
    }
  });
});

describe("the deactivation guard lists exactly the seeded codes", () => {
  it("so a vaccine removed from the insert is deactivated, not left live", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const guard = /where\s+code\s+not\s+in\s*\(([^)]*)\)/i.exec(sql);
    expect(guard, "the `where code not in (...)` guard").not.toBeNull();

    const listed = [...guard![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(listed.sort()).toEqual(seeded.map((r) => r.code).sort());
  });
});
