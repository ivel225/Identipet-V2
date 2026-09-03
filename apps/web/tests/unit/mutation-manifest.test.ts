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

    const spec = readFileSync(join(WEB, mutant.spec), "utf8");
    expect(spec, `${mutant.id}: no test in ${mutant.spec} matches "${mutant.grep}"`).toContain(
      mutant.grep,
    );
  });
});
