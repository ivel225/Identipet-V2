/**
 * Reading a whole result set out of a server that answers a page at a time.
 *
 * PostgREST caps a single response at `max_rows` — 1000, in
 * `supabase/config.toml` — and reports the real total in a `Content-Range`
 * header. Until this existed the register-wide reads simply stopped at the cap:
 * silently at first, then loudly once `completeness.ts` was added. Neither is
 * an answer for a register that is meant to grow, so this walks the result with
 * `range()` until it has what the server counted.
 *
 * ## Why it is a plain module
 *
 * `repository.supabase.ts` is `server-only`, so nothing in it can be reached
 * from a unit test — and the expensive way to test a paging loop is to build a
 * table with several thousand rows in it, which is the kind of test that gets
 * deleted the first time somebody is in a hurry. The loop's failure modes are
 * worth covering cheaply instead: losing rows at a page boundary, returning the
 * same page forever, and running until the request times out.
 */

/** PostgREST's response cap, from `supabase/config.toml`. */
export const MAX_ROWS_PER_RESPONSE = 1000;

/**
 * A guard against paging forever.
 *
 * The loop ends when it has as many rows as the server said there are. If a
 * count were wrong, or rows were arriving faster than it reads them, that is an
 * unbounded loop inside a request. Twenty pages is twenty thousand households —
 * far past anything this pilot will hold, and far short of a server that never
 * answers.
 */
export const MAX_PAGES = 20;

/**
 * More rows match than the paging guard will read. Its own type, so a caller
 * can tell a request that is too wide (answered with "narrow the filters")
 * from a database that failed.
 */
export class TooManyRowsError extends Error {
  readonly limit = MAX_PAGES * MAX_ROWS_PER_RESPONSE;
}

export interface PageResult {
  data: unknown[] | null;
  error: { message: string } | null;
  count: number | null;
}

/**
 * Every row a query matches, fetched a page at a time.
 *
 * @param what the query's name, for the messages.
 * @param build called once per page with the row window to ask for — inclusive
 *   at both ends, as `range()` is — so the caller keeps ownership of its own
 *   filters and ordering.
 * @param requireStableCount refuse an incomplete read when the total is missing,
 *   changes, or does not match the result. Used when a client may remove records
 *   absent from the result.
 * @param maxPages upper bound on the read, including its first page.
 *
 * Ordering matters more than usual here, and it is the CALLER's job. Paging an
 * unordered query can return one row on two pages and another on none, because
 * nothing makes the server's row order stable between requests: a walked result
 * would then quietly both duplicate and lose records. Every caller in
 * `repository.supabase.ts` orders, and orders by something unique last.
 *
 * The count is taken from the FIRST page only. A register that grows mid-walk
 * makes the final page short rather than wrong, and re-reading the count each
 * time would move the loop's finish line while it ran.
 *
 * Rows come back as `unknown[]` and the caller casts. supabase-js infers a row
 * shape by parsing the select string in the type system, and it cannot parse
 * the template-literal column lists this project builds — every read there
 * already ends in an `as unknown as` for that reason, and keeping the cast at
 * the call site puts it beside the column list it belongs to.
 */
export async function fetchEveryPage(
  what: string,
  build: (from: number, to: number) => PromiseLike<PageResult>,
  requireStableCount = false,
  maxPages = MAX_PAGES,
): Promise<unknown[]> {
  const rows: unknown[] = [];
  let total: number | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const from = page * MAX_ROWS_PER_RESPONSE;
    const result = await build(from, from + MAX_ROWS_PER_RESPONSE - 1);

    if (result.error) throw new Error(`${what}: ${result.error.message}`);
    if (result.data === null) throw new Error(`${what}: no data and no error`);

    if (
      requireStableCount &&
      (result.count === null || (total !== null && result.count !== total))
    ) {
      throw new Error(`${what}: row count is missing or changed during pagination`);
    }
    if (total === null) total = result.count;
    rows.push(...result.data);

    if (requireStableCount && total !== null) {
      if (rows.length === total) return rows;
      if (rows.length > total || result.data.length < MAX_ROWS_PER_RESPONSE) {
        throw new Error(`${what}: returned rows do not match the expected total`);
      }
      continue;
    }

    // A short page is the end of the set. Checked before the count, because a
    // server that declines to count still has to be able to finish.
    if (result.data.length < MAX_ROWS_PER_RESPONSE) return rows;
    if (total !== null && rows.length >= total) return rows;
  }

  throw new TooManyRowsError(
    `${what}: still not finished after ${maxPages} pages of ${MAX_ROWS_PER_RESPONSE}. ` +
      "Either the register is far larger than this pilot expects or the paging is looping; " +
      "either way, refusing rather than reading forever.",
  );
}
