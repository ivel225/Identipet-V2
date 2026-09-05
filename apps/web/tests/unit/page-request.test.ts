import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  pageParam,
  pageSizeParam,
  resolvePage,
} from "@/lib/data/page-request";

/**
 * The paging arithmetic, on its own.
 *
 * `page-request.ts` says of itself that "every part of it has a wrong version
 * that looks right", and that it is a plain module rather than `server-only`
 * precisely so the arithmetic can be tested without a database. Nothing had
 * taken it up on that: it was the only logic module in the project that no
 * test mentioned, and the mutation harness then showed two of its three rules
 * were not covered by the end-to-end suite either.
 *
 * Both gaps were of the same kind — reachable only through inputs the
 * pagination spec has no way to produce against a fixed fixture register:
 *
 *   * An empty result set. Removing the `Math.max(1, …)` floor left the
 *     register reporting zero pages, and with it the page number clamping to
 *     zero and the row offset going negative. Every E2E paging test ran
 *     against a register with rows in it.
 *   * The page-size cap. A URL asking for a hundred thousand rows returns the
 *     same 54 fixture owners whether the cap holds or not, so no assertion on
 *     a rendered page can tell the two apart. Here the resolved number is
 *     visible directly.
 */

describe("resolvePage", () => {
  it("defaults to the first page at the default size", () => {
    const resolved = resolvePage(undefined, 500);

    expect(resolved.page).toBe(1);
    expect(resolved.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(resolved.from).toBe(0);
    expect(resolved.to).toBe(DEFAULT_PAGE_SIZE - 1);
  });

  it("turns a 1-based page into a 0-based offset", () => {
    // The mistake this guards: using the page number as the offset, which
    // skips the first page entirely and is invisible unless somebody counts.
    const resolved = resolvePage({ page: 3, pageSize: 20 }, 500);

    expect(resolved.from).toBe(40);
    expect(resolved.to).toBe(59);
  });

  describe("an empty result set", () => {
    it("is page 1 of 1", () => {
      /*
        Not cosmetic. Without the floor, `pageCount` is 0, the page number
        clamps into [1, 0] and comes out 0, and the offset goes negative — so
        an ordinary search that matched nothing produces a request no backend
        should be asked to answer, and a control with no valid page to point
        at.
      */
      const resolved = resolvePage({ page: 1 }, 0);

      expect(resolved.pageCount).toBe(1);
      expect(resolved.page).toBe(1);
      expect(resolved.from).toBe(0);
      expect(resolved.from).toBeGreaterThanOrEqual(0);
    });

    it("is page 1 of 1 even when the URL asks for page nine", () => {
      const resolved = resolvePage({ page: 9 }, 0);

      expect(resolved.page).toBe(1);
      expect(resolved.pageCount).toBe(1);
      expect(resolved.from).toBe(0);
    });
  });

  describe("the page size a URL may ask for", () => {
    it("is capped, so a bookmark cannot request the whole register", () => {
      /*
        The cap is the only thing between `?pageSize=100000` and one response
        carrying every household in the register. That is the row cap this
        project has already had to fix once, and on data holding household PII
        it is a far larger disclosure in a single place than any screen
        intends.
      */
      expect(resolvePage({ pageSize: 100_000 }, 10_000).pageSize).toBe(MAX_PAGE_SIZE);
      expect(resolvePage({ pageSize: MAX_PAGE_SIZE + 1 }, 10_000).pageSize).toBe(MAX_PAGE_SIZE);
    });

    it("is at least one, so a page can never be empty by request", () => {
      expect(resolvePage({ pageSize: 0 }, 100).pageSize).toBe(1);
      expect(resolvePage({ pageSize: -10 }, 100).pageSize).toBe(1);
    });

    it("is a whole number", () => {
      expect(resolvePage({ pageSize: 20.9 }, 100).pageSize).toBe(20);
    });
  });

  describe("a page number past the end", () => {
    it("lands on the last page rather than an empty screen", () => {
      // A bookmark pointing at page nine of a register that now has three
      // should show the last page. An out-of-range offset returns nothing,
      // which reads as "the records are gone".
      const resolved = resolvePage({ page: 9, pageSize: 50 }, 120);

      expect(resolved.pageCount).toBe(3);
      expect(resolved.page).toBe(3);
      expect(resolved.from).toBe(100);
    });
  });

  it("survives a page number that is not a number at all", () => {
    // `bounded` takes the fallback for anything non-finite. Reached through
    // the repository rather than through pageParam, which filters first.
    for (const page of [NaN, Infinity, -Infinity] as number[]) {
      expect(resolvePage({ page }, 500).page).toBe(1);
    }
  });
});

describe("reading the query string", () => {
  it("accepts a positive whole number", () => {
    expect(pageParam("4")).toBe(4);
    expect(pageSizeParam("25")).toBe(25);
  });

  it("treats anything else as absent rather than an error", () => {
    /*
      A mangled query string must not put an error page in front of the
      register. `undefined` here means "use the default", and resolvePage then
      supplies it.
    */
    for (const junk of ["", " ", "0", "-1", "1.5", "abc", "1e400", "Infinity", "NaN", null, 7]) {
      expect(pageParam(junk)).toBeUndefined();
      expect(pageSizeParam(junk)).toBeUndefined();
    }
  });

  it("does not let the query string route around the size cap", () => {
    // pageSizeParam deliberately does NOT clamp — resolvePage does, so the cap
    // lives in one place. Asserted so nobody "fixes" it by clamping here and
    // leaves the repository path uncapped.
    expect(pageSizeParam("100000")).toBe(100_000);
    expect(resolvePage({ pageSize: pageSizeParam("100000") }, 10_000).pageSize).toBe(MAX_PAGE_SIZE);
  });
});
