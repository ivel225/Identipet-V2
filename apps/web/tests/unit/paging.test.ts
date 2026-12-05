import { describe, expect, it } from "vitest";
import {
  fetchEveryPage,
  MAX_PAGES,
  MAX_ROWS_PER_RESPONSE,
  TooManyRowsError,
} from "@/lib/data/paging";

/**
 * The loop that reads a register bigger than one response.
 *
 * PostgREST caps a response at a thousand rows. Walking the result is what
 * stops the register-wide reads ending at the cap — and a paging loop has
 * failure modes worth covering that "it worked against the seeded database"
 * does not touch: losing a row at a page boundary, asking for the same page
 * forever, or running until the request times out.
 *
 * Testing it against a real database would mean building a table with several
 * thousand rows on every run, which is the kind of test that gets deleted the
 * first time somebody is in a hurry. So the server is a function here, and it
 * is asked the awkward questions.
 */

/** A fake server holding `total` rows and honouring the requested window. */
function server(total: number, count: number | null = total) {
  const windows: [number, number][] = [];
  const all = Array.from({ length: total }, (_, i) => ({ id: i }));

  return {
    windows,
    build(from: number, to: number) {
      windows.push([from, to]);
      return Promise.resolve({ data: all.slice(from, to + 1), error: null, count });
    },
  };
}

describe("reading every page", () => {
  it("requires every counted row before marking an offline read complete", async () => {
    const full = server(MAX_ROWS_PER_RESPONSE + 5);
    await expect(fetchEveryPage("offline owners", full.build, true)).resolves.toHaveLength(
      MAX_ROWS_PER_RESPONSE + 5,
    );
    const short = server(3, 4);
    await expect(fetchEveryPage("offline owners", short.build, true)).rejects.toThrow(
      /do not match/,
    );
  });

  it("refuses an offline read when a later page reports a different count", async () => {
    const full = server(MAX_ROWS_PER_RESPONSE + 1);
    await expect(
      fetchEveryPage(
        "offline owners",
        async (from, to) => {
          const result = await full.build(from, to);
          return { ...result, count: result.count! + (from === 0 ? 0 : 1) };
        },
        true,
      ),
    ).rejects.toThrow(/changed during pagination/);
  });

  it("returns a single short page without asking for a second", async () => {
    const s = server(3);
    const rows = await fetchEveryPage("owners", s.build);

    expect(rows).toHaveLength(3);
    expect(s.windows).toHaveLength(1);
    expect(s.windows[0]).toEqual([0, MAX_ROWS_PER_RESPONSE - 1]);
  });

  it("returns nothing, once, for an empty register", async () => {
    const s = server(0);
    await expect(fetchEveryPage("owners", s.build)).resolves.toEqual([]);
    expect(s.windows).toHaveLength(1);
  });

  /**
   * The boundary that loses rows if the window arithmetic is wrong.
   *
   * `range()` is inclusive at both ends, so page two starts at 1000 and not at
   * 1001. An off-by-one here drops one household per page or repeats one, and
   * against a seeded database of sixty it would never show.
   */
  it("asks for adjacent windows and keeps every row, in order", async () => {
    const s = server(MAX_ROWS_PER_RESPONSE + 5);
    const rows = (await fetchEveryPage("owners", s.build)) as { id: number }[];

    expect(rows).toHaveLength(MAX_ROWS_PER_RESPONSE + 5);
    expect(rows.map((r) => r.id)).toEqual(rows.map((_, i) => i));
    expect(s.windows).toEqual([
      [0, MAX_ROWS_PER_RESPONSE - 1],
      [MAX_ROWS_PER_RESPONSE, MAX_ROWS_PER_RESPONSE * 2 - 1],
    ]);
  });

  it("stops on an exact multiple rather than asking for an empty page", async () => {
    // Two full pages and nothing after them. The count is what ends this —
    // there is no short page to notice.
    const s = server(MAX_ROWS_PER_RESPONSE * 2);
    const rows = await fetchEveryPage("owners", s.build);

    expect(rows).toHaveLength(MAX_ROWS_PER_RESPONSE * 2);
    expect(s.windows).toHaveLength(2);
  });

  /**
   * A server that declines to count still has to be able to finish.
   *
   * The short page is checked before the count for this reason. If the count
   * were the only way out, a null one would page until the ceiling and then
   * throw on a result that was complete after the first request.
   */
  it("finishes without a count, on the short page", async () => {
    const s = server(MAX_ROWS_PER_RESPONSE + 2, null);
    const rows = await fetchEveryPage("owners", s.build);

    expect(rows).toHaveLength(MAX_ROWS_PER_RESPONSE + 2);
    expect(s.windows).toHaveLength(2);
  });

  /**
   * The unbounded-loop guard.
   *
   * A server that keeps answering with a full page — a wrong count, or rows
   * arriving faster than the loop reads them — would otherwise run until the
   * request timed out. It refuses instead, and says which of the two it might
   * be, because "the register is enormous" and "the paging is broken" want
   * different responses from whoever reads it.
   */
  it("refuses rather than paging forever", async () => {
    let asked = 0;
    const alwaysFull = () => {
      asked += 1;
      return Promise.resolve({
        data: Array.from({ length: MAX_ROWS_PER_RESPONSE }, (_, i) => ({ i })),
        error: null,
        count: Number.MAX_SAFE_INTEGER,
      });
    };

    await expect(fetchEveryPage("owners", alwaysFull)).rejects.toThrow(
      new RegExp(`after ${MAX_PAGES} pages`),
    );
    expect(asked).toBe(MAX_PAGES);
    // Its own type, so an export can answer "narrow the filters" rather than fail.
    await expect(fetchEveryPage("owners", alwaysFull)).rejects.toBeInstanceOf(TooManyRowsError);
  });

  it("names the query in every message it raises", async () => {
    const failing = () =>
      Promise.resolve({ data: null, error: { message: "permission denied" }, count: null });

    await expect(fetchEveryPage("listOwners", failing)).rejects.toThrow(
      /^listOwners: permission denied/,
    );
  });

  /**
   * A refusal must not be read as an empty register.
   *
   * `orThrow` exists in the repository for this reason and the loop repeats it:
   * a policy refusal and a broken query both produce no rows, and returning []
   * would render "No households registered yet" over a full database.
   */
  it("raises on an error instead of returning what it had", async () => {
    let call = 0;
    const failsOnSecondPage = (from: number, to: number) => {
      call += 1;
      if (call === 1) {
        return Promise.resolve({
          data: Array.from({ length: MAX_ROWS_PER_RESPONSE }, (_, i) => ({ i })),
          error: null,
          count: MAX_ROWS_PER_RESPONSE * 2,
        });
      }
      return Promise.resolve({
        data: null,
        error: { message: `gone at ${from}-${to}` },
        count: null,
      });
    };

    await expect(fetchEveryPage("listPets", failsOnSecondPage)).rejects.toThrow(
      /gone at 1000-1999/,
    );
  });
});
