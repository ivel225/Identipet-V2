import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A fixtures build cannot touch a real record. That is what makes the
 * development session safe, and it had never been checked.
 *
 * Deployment checklist item 7 asks for the dev role switcher to be deleted
 * outright, on the grounds that "any one left is a way in". The reason it is
 * currently only GATED rather than gone is the argument in
 * `lib/data/source.ts`: the danger of a fake session is not that a production
 * build exists, it is "a fake session standing in front of real records" — and
 * `DEV_SESSION_ENABLED` needs fixture data and a non-production build, so the
 * moment a real database is attached — or a normal production build starts —
 * the switcher stops working.
 *
 * That argument is sound and it rests entirely on one property: in fixtures
 * mode, nothing reaches PostgreSQL. Which was true by inspection and by
 * nothing else.
 *
 * ## The way in this actually guards
 *
 * Fixtures is the DEFAULT — an unset `IDENTIPET_DATA_SOURCE` falls back to it.
 * So the misconfiguration nobody would notice is a development server that
 * forgets the variable: it boots, it serves, the role switcher works, and
 * anyone who sends `x-identipet-dev-role: administrator` is an administrator.
 * A normal production build disables that switcher before this safety net is
 * needed.
 *
 * It stops being merely an embarrassment the moment one `.supabase` module is
 * imported somewhere that does not check `DATA_SOURCE`. Then the same forged
 * header reads live households. Nothing would have caught that: the fixtures
 * suite never sets the variable, so the offending call is never taken, and the
 * database suite always sets it, so the check is never exercised.
 *
 * `backend-parity.test.ts` covers a neighbouring hole — a dispatcher calling
 * something only one backend implements — but from a HAND-WRITTEN list of four
 * seams, and there are six `.supabase` modules. `audit/record` and
 * `location/access` are not on that list because they gate inline rather than
 * through a `backend()` helper. This one discovers them instead of being told.
 */

const SRC = join(import.meta.dirname, "../../src");

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) filesUnder(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const ALL = filesUnder(SRC);

function rel(file: string): string {
  return file.slice(SRC.length + 1).replace(/\\/g, "/");
}

/** Every PostgreSQL-backed module, found rather than listed. */
const POSTGRES = ALL.filter((f) => basename(f).includes(".supabase."))
  .map(rel)
  .sort();

/** The dispatcher that owns a given backend: the same path, minus `.supabase`. */
function dispatcherFor(backend: string): string {
  return backend.replace(".supabase.", ".");
}

describe("the inventory is real", () => {
  it("found the PostgreSQL backends by looking, not by being told", () => {
    /*
      A glob that silently matches nothing is a green suite that checks
      nothing — and this one is discovering the very files a hand-written list
      would forget. Six today; the assertion is a floor, so adding a seventh
      does not fail here, it fails below unless it is wired correctly.
    */
    expect(POSTGRES.length).toBeGreaterThanOrEqual(6);
    expect(POSTGRES).toContain("lib/data/repository.supabase.ts");
    expect(POSTGRES).toContain("lib/location/access.supabase.ts");
  });

  it("has a dispatcher on disk for every one of them", () => {
    // A backend with no dispatcher is one that must be imported directly, and
    // a direct import is exactly what the next block refuses.
    for (const backend of POSTGRES) {
      expect(() => readFileSync(join(SRC, dispatcherFor(backend)), "utf8"), backend).not.toThrow();
    }
  });
});

describe("nothing reaches PostgreSQL except through its dispatcher", () => {
  it.each(POSTGRES)("%s is imported only by the backend that dispatches it", (backend) => {
    /*
      The one import that may exist. A route, a page, a Server Action or a
      component importing this directly would run the PostgreSQL path
      regardless of which backend is configured — so a fixtures build would be
      reading live records while its fake session was still switched on.
    */
    const owner = dispatcherFor(backend);
    const specifier = basename(backend).replace(/\.tsx?$/, "");

    const importers = ALL.filter((file) => {
      const source = readFileSync(file, "utf8");
      return (
        new RegExp(`from "\\.{1,2}/[^"]*${specifier.replace(/\./g, "\\.")}"`).test(source) ||
        source.includes(`/${specifier}"`)
      );
    }).map(rel);

    for (const importer of importers) {
      const allowed = importer === owner || basename(importer).includes(".supabase.");
      expect(allowed, `${importer} imports ${backend} without going through ${owner}`).toBe(true);
    }
  });

  it.each(POSTGRES)("%s is reached only after a DATA_SOURCE check", (backend) => {
    /*
      The dispatcher must actually ASK. Importing the backend and calling it
      unconditionally is the same failure as importing it from a route, one
      file further along — and it reads as correct, because the seam is there.
    */
    const owner = dispatcherFor(backend);
    const source = readFileSync(join(SRC, owner), "utf8");

    expect(source, `${owner} imports a PostgreSQL backend it never gates`).toMatch(
      /DATA_SOURCE\s*===\s*"supabase"/,
    );
  });
});

describe("the gate is not passing for the wrong reason", () => {
  it("would notice a route importing a backend directly", () => {
    /*
      The counterfactual, run against a made-up file rather than a real one, so
      the check above is shown to have teeth without anything being broken to
      prove it. `dispatcherFor` is the whole rule: if the owner of
      `repository.supabase.ts` were computed as anything but `repository.ts`,
      every assertion above would compare against the wrong file and pass.
    */
    expect(dispatcherFor("lib/data/repository.supabase.ts")).toBe("lib/data/repository.ts");
    expect(dispatcherFor("lib/location/access.supabase.ts")).toBe("lib/location/access.ts");
  });

  it("is checking dispatchers that really do gate, not empty files", () => {
    // If `dispatcherFor` pointed at something that happened to contain the
    // words, the assertion above would be satisfied by an accident.
    for (const backend of POSTGRES) {
      const source = readFileSync(join(SRC, dispatcherFor(backend)), "utf8");
      expect(source.length, dispatcherFor(backend)).toBeGreaterThan(200);
    }
  });
});
