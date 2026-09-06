import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every mutant must still apply to the code it claims to break.
 *
 * `mutation-check.mjs` is the strongest guard in this project — it breaks each
 * security and correctness rule in turn and fails if the tests still pass. It
 * is deliberately NOT part of `pnpm verify`, because it writes broken code to
 * disk and nothing else may touch the tree while it runs.
 *
 * That exclusion is the problem this file exists for. A manifest nobody runs
 * on every change rots: an edit to the guarded code leaves the `find` string
 * matching nothing, and the mutant becomes a no-op that reports whatever the
 * unmutated suite reports. The checker's own comments record this happening
 * once already, with `proxy-excludes-api` naming a test that had been renamed
 * out of existence.
 *
 * Five entries were stale when this was written — every one of them because
 * the guarded code had legitimately moved: the sync fixture split into its own
 * module, the photo route started reading through the repository, a telemetry
 * write became awaited, and the owners page gained a status filter.
 *
 * This applies nothing and runs in milliseconds. It only asserts the manifest
 * still describes the code, which is the half that rots.
 */

const WEB = join(import.meta.dirname, "../..");

/**
 * Where an entry's SPEC lives.
 *
 * Mirrors `specRoot` in `scripts/mutation-check.mjs`. An entry carrying
 * `"package": "mobile"` names a spec inside `apps/mobile`; everything else is
 * relative to this package, as it always was.
 */
function specRoot(mutant: MutationEntry): string {
  return mutant.package === "mobile" ? join(WEB, "..", "mobile") : WEB;
}

const manifest = JSON.parse(
  readFileSync(join(WEB, "scripts/mutations.json"), "utf8"),
) as MutationEntry[];

interface MutationEntry {
  id: string;
  guard: string;
  why: string;
  file: string;
  spec: string;
  grep?: string;
  /** Which workspace package `spec` is relative to. Absent means this one. */
  package?: string;
  /** `"db"` runs the spec against PostgreSQL instead of the fixtures build. */
  suite?: string;
  edits: { find: string; replace: string; occurrences?: number }[];
}

describe("the manifest is real", () => {
  it("has the mutants it means to have", () => {
    // Without this a truncated file would make every assertion below vacuous.
    expect(manifest.length).toBeGreaterThan(25);
  });

  it("gives every mutant a stated guard and reason", () => {
    for (const mutant of manifest) {
      expect(mutant.guard.length, `${mutant.id} needs a guard`).toBeGreaterThan(20);
      expect(mutant.why.length, `${mutant.id} needs a reason`).toBeGreaterThan(60);
    }
  });
});

describe.each(manifest.map((m) => [m.id, m] as const))("%s still applies", (_id, mutant) => {
  const source = (() => {
    try {
      // Normalised, because these files do not agree on line endings and a
      // multi-line `find` would never match a CRLF file.
      return readFileSync(join(WEB, mutant.file), "utf8").replace(/\r\n/g, "\n");
    } catch {
      return null;
    }
  })();

  it("names a file that exists", () => {
    expect(source, `${mutant.file} is gone`).not.toBeNull();
  });

  it.each(mutant.edits.map((e, i) => [i, e] as const))(
    "edit %i matches exactly once",
    (_i, edit) => {
      if (source === null) return;

      const found = source.split(edit.find).length - 1;
      const expected = edit.occurrences ?? 1;

      expect(
        found,
        `${mutant.id}: the code it breaks has moved or changed, so the mutant is a no-op and the guard "${mutant.guard}" is uncovered.`,
      ).toBe(expected);
    },
  );

  /*
    The other way a mutant goes quiet: it names a test that no longer exists,
    so Playwright selects nothing and the run is vacuous rather than green.
    Checked as a substring of the spec file, which is what `--grep` matches.
  */
  it("names a test that still exists", () => {
    if (!mutant.grep) return;

    /*
      Resolved against the entry's own package, not always this one.

      `spec` used to be assumed relative to `apps/web`, which is the same
      assumption that made `apps/mobile` structurally uncoverable by the
      harness — and this gate inherited it. So the first six mobile entries
      ever written all failed here for pointing at files that do exist, in the
      package they belong to.
    */
    const spec = readFileSync(join(specRoot(mutant), mutant.spec), "utf8");
    expect(spec, `${mutant.id}: no test in ${mutant.spec} matches "${mutant.grep}"`).toContain(
      mutant.grep,
    );
  });
});
