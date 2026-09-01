import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BARANGAYS } from "@/lib/data/fixtures";

/**
 * The pilot-area barangays must be the same in SQL and in the fixtures.
 *
 * The pilot is CAGAYAN DE ORO CITY. `apps/web/src/lib/data/fixtures.ts` is what
 * the app reads today; migration 006 is what it reads once the database exists.
 * Owner records reference a barangay by id, so a mismatch is not cosmetic —
 * a household registered against a barangay id the database has never heard of
 * fails its foreign key at the worst possible moment, during the migration.
 *
 * This parses the migration rather than trusting a comment to keep them aligned.
 */

const MIGRATION = join(
  import.meta.dirname,
  "../../../../supabase/migrations/20260902000006_cdo_barangay_seed.sql",
);

const sql = readFileSync(MIGRATION, "utf8");

interface SeedRow {
  id: string;
  code: string;
  name: string;
  active: boolean;
}

function parseSeed(): SeedRow[] {
  const start = sql.indexOf("values");
  const end = sql.indexOf("on conflict");
  expect(start, "the insert's VALUES clause").toBeGreaterThan(-1);
  expect(end, "the ON CONFLICT clause").toBeGreaterThan(start);

  const rows: SeedRow[] = [];
  const tuple =
    /\(\s*'([0-9a-f-]{36})'\s*,\s*'([^']+)'\s*,\s*'((?:[^']|'')*)'\s*,\s*(true|false)\s*\)/gi;

  for (const m of sql.slice(start, end).matchAll(tuple)) {
    rows.push({
      id: m[1]!,
      code: m[2]!,
      name: m[3]!.replace(/''/g, "'"),
      active: m[4]!.toLowerCase() === "true",
    });
  }
  return rows;
}

const seeded = parseSeed();

describe("the SQL seed parses at all", () => {
  it("finds rows, rather than silently comparing two empty lists", () => {
    // Without this, a regex that stopped matching would make every assertion
    // below pass vacuously.
    expect(seeded.length).toBeGreaterThan(0);
    expect(seeded.length).toBe(BARANGAYS.length);
  });
});

describe("SQL and fixtures agree", () => {
  const byId = <T extends { id: string }>(rows: readonly T[]) =>
    [...rows].sort((a, b) => a.id.localeCompare(b.id));

  it("on which barangays exist, by id", () => {
    // The id is the part owner records point at. A drifted NAME is untidy; a
    // drifted ID breaks the foreign key.
    expect(byId(seeded).map((r) => r.id)).toEqual(byId(BARANGAYS).map((b) => b.id));
  });

  it("on code and name for each", () => {
    const fixtures = new Map(BARANGAYS.map((b) => [b.id, b]));

    for (const row of seeded) {
      const fixture = fixtures.get(row.id);
      expect(fixture, `${row.code} is seeded in SQL but missing from the fixtures`).toBeDefined();
      expect(row.code, `${row.id}: code`).toBe(fixture!.code);
      expect(row.name, `${row.id}: name`).toBe(fixture!.name);
      expect(row.active, `${row.id}: active`).toBe(true);
    }
  });
});

describe("the deactivation guard lists exactly the seeded codes", () => {
  it("so a barangay dropped from the insert is deactivated, not left live", () => {
    const guard = /where\s+code\s+not\s+in\s*\(([^)]*)\)/i.exec(sql);
    expect(guard, "the `where code not in (...)` guard").not.toBeNull();

    const listed = [...guard![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(listed.sort()).toEqual(seeded.map((r) => r.code).sort());
  });
});

describe("the pilot area is Cagayan de Oro", () => {
  it("names the city, so nobody has to infer it from coordinates", () => {
    expect(sql).toContain("Cagayan de Oro");
  });

  it("leaves boundary geometry unloaded, and says so", () => {
    // is_within_pilot_area() returns FALSE when no active barangay has a
    // boundary, rather than accepting every point. That is the safe default,
    // but it means pilot-area validation is NOT running — which has to be
    // stated where someone looking for it will find it.
    expect(sql).not.toMatch(/insert[\s\S]*boundary\s*\)/i);
    expect(sql.toLowerCase()).toContain("boundary` is deliberately left null".toLowerCase());
  });
});
