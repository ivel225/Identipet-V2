import { describe, expect, it } from "vitest";
import { assertComplete } from "@/lib/data/completeness";

/**
 * A truncated register must never be rendered as the register.
 *
 * PostgREST caps a response at `max_rows` — 1000 in `supabase/config.toml` —
 * and says so only in a `Content-Range` header. Nothing read it, so the
 * register-wide lists came back with the first thousand rows and looked exactly
 * like complete ones. It was reproduced by adding a thousand rows to the seeded
 * database: `GET /owners` answered `0-999/1059` and the application would have
 * shown that as the whole register, alphabetically missing the tail.
 *
 * These are unit tests and not database ones on purpose. The rule is three
 * lines and the expensive part of proving it is a table with a thousand rows in
 * it, which is exactly the kind of test that gets deleted the first time it is
 * slow.
 */

describe("a list that must be complete", () => {
  it("accepts a list that holds everything the server counted", () => {
    expect(() => assertComplete("listOwners", [1, 2, 3], 3)).not.toThrow();
  });

  it("accepts an empty list when there is genuinely nothing", () => {
    // Not the same as a refusal or a broken query, both of which raise before
    // this is reached. An empty register is a legitimate answer on day one.
    expect(() => assertComplete("listOwners", [], 0)).not.toThrow();
  });

  it("refuses a list shorter than the count, and says by how much", () => {
    expect(() => assertComplete("listOwners", new Array(1000).fill(0), 1059)).toThrow(
      /returned 1000 of 1059/,
    );
  });

  it("names the query, so the message says which list was short", () => {
    expect(() => assertComplete("listActiveTags", [1], 5)).toThrow(/^listActiveTags:/);
  });

  it("points at the cause rather than only the symptom", () => {
    // A message saying only "incomplete" sends the next person looking at the
    // policy layer. max_rows is where the answer is.
    expect(() => assertComplete("listPets", [1], 2)).toThrow(/max_rows/);
  });

  /**
   * The guard must not be disableable by forgetting an argument.
   *
   * `count` is null when the query did not ask for one. Treating that as
   * complete would mean a caller who omits `{ count: "exact" }` silently opts
   * out of the check — which is the same shape as the defect this exists to
   * catch, and would be invisible.
   */
  it("refuses a list whose completeness was never established", () => {
    expect(() => assertComplete("listOwners", [1, 2, 3], null)).toThrow(/without asking how big/);
  });

  /**
   * More rows than the count is not a truncation.
   *
   * PostgREST's exact count is taken in the same statement, but a caller could
   * conceivably pass a stale or planned count. Erring here would turn a
   * complete list into an error, and refusing to show a register you do have is
   * worse than the thing being guarded against.
   */
  it("accepts a list longer than the count rather than inventing a problem", () => {
    expect(() => assertComplete("listOwners", [1, 2, 3], 2)).not.toThrow();
  });
});
