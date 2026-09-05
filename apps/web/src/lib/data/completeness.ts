/**
 * Whether a list the caller asked for is the whole list.
 *
 * PostgREST caps every response at `max_rows`, which `supabase/config.toml`
 * sets to 1000. Past that it returns 200 with the first thousand rows and a
 * `Content-Range` header nobody was reading, so a register-wide query came back
 * truncated and looked exactly like a complete one.
 *
 * Reproduced rather than inferred: a thousand rows added to the seeded database
 * made `GET /owners` answer `Content-Range: 0-999/1059` — a thousand of one
 * thousand and fifty-nine — with nothing in the payload to say so. The
 * application would have rendered that as the register.
 *
 * Three things make it worse than a short page:
 *
 *   * the CSV exports are built from these lists, so a report the office acts
 *     on would quietly omit records;
 *   * `findPossibleDuplicateOwners` ranks the whole list in TypeScript, so past
 *     the cap the duplicate warning stops seeing most of the register and stops
 *     warning — the exact failure it exists to prevent;
 *   * the truncation follows the sort, so it is not a random sample. It is
 *     always the same end of the register that vanishes.
 *
 * ## Why this refuses rather than returning what it got
 *
 * The same reasoning as `orThrow` in `repository.supabase.ts`: an error a
 * person can act on beats a page that looks right and is not. A partial
 * register rendered as the register is the most misleading outcome available,
 * and it is silent — nobody files a bug about the households they cannot see.
 *
 * The cap is deliberately NOT raised to make this go away. Raising it moves the
 * cliff and gives up the protection against an unbounded query, and the honest
 * answer to "is this the whole register?" is not a bigger guess. Real
 * pagination is the fix; it is a feature, and it is in the handoff's list.
 *
 * ## Why it lives here rather than beside the query
 *
 * `repository.supabase.ts` is `server-only`, so nothing in it can be reached
 * from a unit test. This is a plain module for that reason: the rule is small,
 * it is the kind that is easy to write backwards, and it should be covered by
 * something faster than a database with a thousand rows in it.
 */

/**
 * @param what the query's name, for the message.
 * @param rows what came back.
 * @param count how many the server said there are, or null if it was not asked.
 * @throws if the list is short, or if completeness cannot be established.
 */
export function assertComplete(what: string, rows: readonly unknown[], count: number | null): void {
  /*
    A null count means the server was never asked how many there are, which is
    a mistake in the CALLER rather than evidence of a complete list. Refused
    for that reason: treating it as complete would let this guard be disabled
    by forgetting one argument, silently, which is the shape of the defect it
    exists to catch.
  */
  if (count === null) {
    throw new Error(`${what}: asked for the whole set without asking how big it is`);
  }

  if (rows.length < count) {
    throw new Error(
      `${what}: the database returned ${rows.length} of ${count} records. PostgREST caps a ` +
        "response at max_rows (see supabase/config.toml), so this list is incomplete and must " +
        "not be shown or exported as if it were the whole register. This needs pagination.",
    );
  }
}
