import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledBarangayRows, compareBarangayNames } from "@identipet/domain";
import { BARANGAYS } from "@/lib/data/fixtures";

/**
 * The pilot-area barangays must be the same in SQL and in the fixtures.
 *
 * The pilot is CAGAYAN DE ORO CITY. `apps/web/src/lib/data/fixtures.ts` is what
 * the fixtures build reads; migrations 006 and 020 are what the database holds.
 * BOTH are parsed: 006 seeded the four pilot barangays and 020 added the other
 * seventy-six, and a test that read only the first would have reported four
 * against eighty and been "fixed" by trimming the fixture list.
 * Owner records reference a barangay by id, so a mismatch is not cosmetic —
 * a household registered against a barangay id the database has never heard of
 * fails its foreign key at the worst possible moment, during the migration.
 *
 * This parses the migration rather than trusting a comment to keep them aligned.
 */

const MIGRATIONS = [
  "20260902000006_cdo_barangay_seed.sql",
  "20260906000020_cdo_all_barangays.sql",
].map((file) => join(import.meta.dirname, "../../../../supabase/migrations", file));

/*
  Concatenated, so the parser below sees every insert. Each file has its own
  `values … on conflict` pair, so they are parsed separately rather than as one
  run of text — see `parseSeed`.
*/
const sources = MIGRATIONS.map((path) => readFileSync(path, "utf8"));

/**
 * Both files as one string, for the assertions that ask whether SOMETHING is
 * said anywhere — that the pilot city is named, that no insert writes a
 * boundary. The row parsing below deliberately does not use this: each file
 * has its own `values … on conflict` pair, and slicing across the join would
 * stop at the first of them.
 */
const sql = sources.join("\n");

interface SeedRow {
  id: string;
  code: string;
  name: string;
  active: boolean;
}

function parseSeed(): SeedRow[] {
  const rows: SeedRow[] = [];
  const tuple =
    /\(\s*'([0-9a-f-]{36})'\s*,\s*'([^']+)'\s*,\s*'((?:[^']|'')*)'\s*,\s*(true|false)\s*\)/gi;

  /*
    Per FILE, not over the concatenation. Each migration has its own
    `values … on conflict` pair, and slicing across both would either stop at
    the first `on conflict` — reading only migration 006 — or, if the bounds
    were taken from the joined text, sweep up whatever sat between them.
  */
  for (const source of sources) {
    const start = source.indexOf("values");
    const end = source.indexOf("on conflict");
    expect(start, "the insert's VALUES clause").toBeGreaterThan(-1);
    expect(end, "the ON CONFLICT clause").toBeGreaterThan(start);

    for (const m of source.slice(start, end).matchAll(tuple)) {
      rows.push({
        id: m[1]!,
        code: m[2]!,
        name: m[3]!.replace(/''/g, "'"),
        active: m[4]!.toLowerCase() === "true",
      });
    }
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

  it("ships the same 80 seeded IDs and names in the mobile picker", () => {
    const mobile = bundledBarangayRows();
    expect(mobile).toHaveLength(80);
    expect(mobile).toEqual(
      byId(seeded)
        .map(({ id, name }) => ({ id, name }))
        .sort((a, b) => compareBarangayNames(a.name, b.name)),
    );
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
  /**
   * Read from the LATEST migration that carries one, not from the joined text.
   *
   * Every barangay migration ends with "anything not in this list is
   * deactivated", so the one that runs last is the authoritative list. Taking
   * the FIRST match found the four pilot codes from migration 006 and compared
   * them against all eighty seeded rows — a failure that reads as a broken
   * seed when what is broken is the search.
   */
  it("so a barangay dropped from the insert is deactivated, not left live", () => {
    const pattern = /where\s+code\s+not\s+in\s*\(([^)]*)\)/i;
    const withGuard = sources.filter((source) => pattern.test(source));
    expect(withGuard.length, "at least one migration carries the guard").toBeGreaterThan(0);

    const guard = pattern.exec(withGuard[withGuard.length - 1]!);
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
