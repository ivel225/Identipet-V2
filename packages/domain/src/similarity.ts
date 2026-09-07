/**
 * Trigram similarity, matching PostgreSQL's `pg_trgm`.
 *
 * Migration 002 creates a `pg_trgm` GIN index on the owner's canonical name so
 * the duplicate warning can be a `similarity()` query once the database is
 * running. Until then the warning is computed here — so this deliberately
 * reproduces `pg_trgm`'s algorithm rather than inventing a comparable one. A
 * mirror that is merely "directionally similar" would change which households
 * get flagged on the day the query moves into SQL, which is the worst possible
 * moment for a duplicate check to start behaving differently.
 *
 * The algorithm, per pg_trgm:
 *
 *   1. Lowercase.
 *   2. Split into words on anything that is not alphanumeric — alphanumeric as
 *      the DATABASE's locale defines it, not as ASCII does. See `trigrams`.
 *   3. Pad each word with two leading spaces and one trailing space.
 *   4. Take every three-character window.
 *   5. similarity(a, b) = |A ∩ B| / |A ∪ B| over the trigram SETS.
 *
 * So `show_trgm('cat')` is `{"  c", " ca", "cat", "at "}`, and
 * `similarity('reyes', 'reyez')` is 4/8 = 0.5. Both are asserted in the tests.
 *
 * **The claim above is now checked rather than asserted.** It went unchecked
 * for most of this project's life and was false: `pnpm check:trigram-parity`
 * scores hundreds of realistic name pairs in both implementations and compares
 * them, and running it for the first time found step 2 disagreeing on every
 * name containing `ñ`. It runs inside `check:db`, because it needs the
 * database it is a mirror of.
 */

/**
 * Why duplicates matter here specifically.
 *
 * Two records for one household mean two rabies histories for the same
 * animals, and a coverage count that overstates the pilot. Merging them later
 * means deciding which vaccination record is real. Catching it at the point of
 * registration costs one glance.
 */

/**
 * The trigram set for a string, as `pg_trgm.show_trgm` would produce it.
 *
 * ## Why the word split is Unicode-aware, and why it was not
 *
 * It split on `/[^a-z0-9]+/i` for most of this project's life, which treats
 * every letter outside ASCII as a word BOUNDARY. pg_trgm does not: it asks the
 * database's locale (`en_US.UTF-8` here) whether a character is alphanumeric,
 * so `ñ` is a letter and `peña` is one word.
 *
 * That is not a hypothetical difference in Cagayan de Oro. Peña, Muñoz, Nuñez,
 * Ibañez and Niño are ordinary surnames, and under the old split `peña` became
 * the two words `pe` and `a` — so its trigram set contained `"pe "`, `"  a"`
 * and `" a "`, none of which pg_trgm produces. Comparing the mirror against the
 * running database over 2,485 pairs of realistic names found 97 disagreements.
 * The starkest: `similarity('Peña Blanca', 'Pe a Blanca')` was 1.0 here and 0.6
 * in PostgreSQL, and `'Nuñez'` against `'Nu ez'` was 1.0 here and 0.333 there —
 * on opposite sides of DUPLICATE_NAME_THRESHOLD, so one flags a duplicate the
 * other does not.
 *
 * pg_trgm stores a hash rather than the characters for any trigram containing a
 * multibyte character, which is why `show_trgm('Peña')` prints `0x853e48` where
 * this returns `"peñ"`. That difference does not matter and is deliberately not
 * reproduced: nothing ever compares a set from here against a set from
 * PostgreSQL, only set-to-set within one implementation, and the hash is
 * injective enough that the two produce the same EQUALITY relation — which is
 * all similarity depends on. `check:trigram-parity` compares the scores, which
 * is the thing that has to agree.
 *
 * The correctness of this therefore depends on the database's locale. A cluster
 * initialised with `C` would make pg_trgm ASCII-only and this mirror would be
 * wrong in the other direction; the parity gate is what would say so.
 */
export function trigrams(value: string): Set<string> {
  const result = new Set<string>();

  for (const word of value.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!word) continue;
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i += 1) {
      result.add(padded.slice(i, i + 3));
    }
  }

  return result;
}

/**
 * Jaccard similarity over trigram sets, in [0, 1].
 *
 * Two strings with no alphanumeric content score 0 rather than 1. Treating
 * "" and "???" as identical would make every blank name a duplicate of every
 * other blank name.
 */
export function trigramSimilarity(a: string, b: string): number {
  const left = trigrams(a);
  const right = trigrams(b);

  if (left.size === 0 || right.size === 0) return 0;

  let shared = 0;
  for (const gram of left) {
    if (right.has(gram)) shared += 1;
  }

  return shared / (left.size + right.size - shared);
}

/**
 * The name the comparison runs against.
 *
 * The middle name is excluded on purpose. It is recorded inconsistently — full,
 * initial, or omitted — so including it makes "Maria C. Santos" and
 * "Maria Santos" look less alike than they are, which is the wrong direction
 * for a duplicate check.
 */
export function canonicalName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim().replace(/\s+/g, " ");
}

/**
 * The score at or above which two households are worth a second look.
 *
 * pg_trgm's own default is 0.3, which is too loose for short names: it flags
 * unrelated surnames that happen to share a couple of trigrams. 0.45 catches
 * the cases that actually occur in the field — a typo, a transposed pair, a
 * dropped or added letter, a hyphenated surname — without burying real
 * registrations under noise.
 *
 * This is a WARNING threshold. Nothing is refused on the strength of it: staff
 * are told what looks similar and decide. A duplicate check that blocks
 * registration teaches people to work around it.
 */
export const DUPLICATE_NAME_THRESHOLD = 0.45;

export interface SimilarityMatch<T> {
  item: T;
  score: number;
  /** True for a case- and spacing-insensitive exact match on the canonical name. */
  exact: boolean;
}

/**
 * Candidates ranked most-similar first, with exact matches ahead of the rest.
 *
 * An exact match scores 1 independently of the trigram score, because two
 * records with byte-identical names are the strongest possible signal and no
 * threshold should be able to hide one.
 *
 * Sorting on the score alone did not deliver that, and the comment here used to
 * claim it did. Jaccard reaches 1 whenever two DIFFERENT strings have the same
 * trigram set, which repetition makes easy — and the example is not contrived:
 * `similarity("dela cruz", "dela cruz cruz")` is exactly 1, and dela Cruz is
 * one of the commonest surnames in the country. So a merely-similar household
 * could tie with the identically-named one and, being earlier in the input,
 * sort above it.
 *
 * That matters because this list is what staff are shown, most-similar first,
 * to decide whether they are about to register a household twice. Putting the
 * near-miss above the true match buries the one row that answers the question.
 *
 * `exact` therefore leads the comparator, and the score only breaks ties within
 * each group. `similar_owners` orders the same way; `check:duplicate-parity`
 * compares the ORDER as well as the scores, so the two cannot drift.
 */
export function rankByNameSimilarity<T>(
  candidateName: string,
  items: readonly T[],
  nameOf: (item: T) => string,
  threshold: number = DUPLICATE_NAME_THRESHOLD,
): SimilarityMatch<T>[] {
  const needle = candidateName.trim().replace(/\s+/g, " ").toLowerCase();
  if (needle.length < 3) return [];

  const matches: SimilarityMatch<T>[] = [];

  for (const item of items) {
    const other = nameOf(item).trim().replace(/\s+/g, " ").toLowerCase();
    if (!other) continue;

    const exact = other === needle;
    const score = exact ? 1 : trigramSimilarity(needle, other);

    if (exact || score >= threshold) matches.push({ item, score, exact });
  }

  return matches.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
}
