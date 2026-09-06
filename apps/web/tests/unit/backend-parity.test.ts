import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every function a dispatcher calls must exist in BOTH backends.
 *
 * This project runs on fixtures or on PostgreSQL, chosen by an environment
 * variable, and each seam has two implementations behind one dispatcher. The
 * bulk of the suite — every unit test and all 641 fixtures end-to-end checks —
 * runs against the FIXTURES side, because determinism is what makes those tests
 * mean anything. Sixty more run against a real PostgreSQL, which is what covers
 * the other implementation.
 *
 * That leaves a hole with a specific shape: a dispatcher calling something only
 * the fixture backend implements is invisible until somebody sets
 * `IDENTIPET_DATA_SOURCE=supabase`, at which point it is a `TypeError` on a
 * live request. It is also the single easiest mistake to make here, because
 * adding a read means touching three files and the fixture one is the one you
 * write first.
 *
 * ## The compiler DOES catch it, which this file used to deny
 *
 * This paragraph claimed the opposite: that `backend()` returns a union of two
 * module namespaces, that TypeScript resolves a call on it structurally, and
 * that a member missing from one side "surfaces as `any` rather than as an
 * error". Measured on the TypeScript this repository now builds with, all three
 * shapes are compile errors:
 *
 *   * a member present in ONLY the fixtures backend — TS2339, reported against
 *     `repository.supabase`;
 *   * a misspelled member — TS2551, with a "did you mean" against whichever
 *     side it resolved first;
 *   * the same name with a DIVERGENT signature, the supabase side gaining a
 *     required parameter the dispatcher never passes — TS2554.
 *
 * The third is worth knowing about, because it is the one this file does NOT
 * catch: these assertions compare exported NAMES, so two implementations that
 * agree on every name and disagree on an argument pass here and fail at
 * runtime. The compiler is the stronger check of the two, not the weaker one.
 *
 * ## Why it is kept anyway
 *
 * Cheap, and it fires under the one condition that blinds the compiler: a
 * dispatcher whose `backend()` stops being typed. That is not hypothetical in
 * kind — it is one `as any` away, and the annotation is inferred rather than
 * written, so nothing in review would draw the eye to it. Kept as the second
 * line, with the claim corrected rather than the file deleted; a guard that
 * argues for itself with a reason that is no longer true is how a suite fills
 * up with tests nobody dares remove.
 *
 * Read as source rather than imported, because `.supabase.ts` modules pull in
 * `server-only` and `next/headers`, neither of which loads outside a request.
 */

const LIB = join(import.meta.dirname, "../../src/lib");

function read(path: string): string {
  return readFileSync(join(LIB, path), "utf8");
}

/** Exported function names, ignoring anything inside a comment. */
function exportedFunctions(source: string): Set<string> {
  const code = source
    .split("\n")
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("*") && !t.startsWith("//") && !t.startsWith("/*");
    })
    .join("\n");

  return new Set([...code.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1]));
}

/**
 * The seams dispatched through a `backend()` helper.
 *
 * Each entry is the dispatcher and the two modules it chooses between.
 */
const SEAMS = [
  {
    name: "repository",
    dispatcher: "data/repository.ts",
    fixtures: "data/repository.fixtures.ts",
    supabase: "data/repository.supabase.ts",
  },
  {
    name: "writes",
    dispatcher: "data/writes.ts",
    fixtures: "data/writes.fixtures.ts",
    supabase: "data/writes.supabase.ts",
  },
  {
    name: "sync",
    dispatcher: "sync/apply.ts",
    fixtures: "sync/apply.fixtures.ts",
    supabase: "sync/apply.supabase.ts",
  },
  {
    name: "photos",
    dispatcher: "photos/store.ts",
    fixtures: "photos/store.fixtures.ts",
    supabase: "photos/store.supabase.ts",
  },
] as const;

describe("the seam inventory is real", () => {
  it("finds a dispatcher and two backends for every seam", () => {
    // Without this, a wrong path makes every assertion below vacuous.
    for (const seam of SEAMS) {
      expect(read(seam.dispatcher).length, `${seam.name} dispatcher`).toBeGreaterThan(200);
      expect(exportedFunctions(read(seam.fixtures)).size, `${seam.name} fixtures`).toBeGreaterThan(
        0,
      );
      expect(exportedFunctions(read(seam.supabase)).size, `${seam.name} supabase`).toBeGreaterThan(
        0,
      );
    }
  });

  it("finds dispatched calls to check, rather than passing over none", () => {
    const total = SEAMS.reduce(
      (n, seam) => n + [...read(seam.dispatcher).matchAll(/backend\(\)\.(\w+)/g)].length,
      0,
    );
    expect(total).toBeGreaterThan(30);
  });
});

describe.each(SEAMS)("$name: both backends satisfy the dispatcher", (seam) => {
  const dispatched = [
    ...new Set([...read(seam.dispatcher).matchAll(/backend\(\)\.(\w+)/g)].map((m) => m[1])),
  ];
  const fixtures = exportedFunctions(read(seam.fixtures));
  const supabase = exportedFunctions(read(seam.supabase));

  it.each(dispatched)("%s exists in the fixture backend", (fn) => {
    expect(fixtures.has(fn), `${seam.fixtures} does not export ${fn}`).toBe(true);
  });

  /*
    The half that no other test can reach. Every suite in this repository runs
    on fixtures, so a function missing HERE is a TypeError on the first real
    request and nothing before it.
  */
  it.each(dispatched)("%s exists in the PostgreSQL backend", (fn) => {
    expect(supabase.has(fn), `${seam.supabase} does not export ${fn}`).toBe(true);
  });
});

/**
 * The two seams that dispatch through a named import rather than `backend()`.
 *
 * `location/access.ts` and `audit/record.ts` keep their fixture implementation
 * inline and branch to a `sql`/`supabaseAudit` module, so the pattern above
 * does not see them. Their PostgreSQL side is just as unreachable by the test
 * suite, so it is checked the same way.
 */
describe.each([
  {
    name: "location",
    dispatcher: "location/access.ts",
    target: "location/access.supabase.ts",
    alias: "sql",
  },
  {
    name: "audit",
    dispatcher: "audit/record.ts",
    target: "audit/record.supabase.ts",
    alias: "supabaseAudit",
  },
])("$name: the PostgreSQL module satisfies its dispatcher", ({ dispatcher, target, alias }) => {
  const source = read(dispatcher);
  const called = [
    ...new Set(
      [...source.matchAll(new RegExp(String.raw`\b${alias}\.(\w+)\s*\(`, "g"))].map((m) => m[1]),
    ),
  ];
  const exported = exportedFunctions(read(target));

  it("calls at least one function on it", () => {
    expect(called.length).toBeGreaterThan(0);
  });

  it.each(called)("%s exists", (fn) => {
    expect(exported.has(fn), `${target} does not export ${fn}`).toBe(true);
  });
});
