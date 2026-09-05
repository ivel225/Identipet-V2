/**
 * The order barangays are listed in.
 *
 * Cagayan de Oro has eighty: forty named, and forty numbered "Barangay 1"
 * through "Barangay 40" in the urban core. Sorted as text, the numbered ones
 * come out 1, 10, 11, 12, … 19, 2, 20, 21 — which is how a computer reads them
 * and is not how anybody looks for one. In an eighty-item select element that
 * is the difference between finding your barangay and scrolling twice.
 *
 * ## Why here rather than in SQL
 *
 * PostgREST can order by a column, not by an expression, so a natural sort in
 * the database would need a stored sort key — a schema change to solve a
 * presentation problem. And the list is eighty rows that both backends already
 * read whole, so ordering it in one place costs nothing and cannot drift
 * between them.
 *
 * The alternative was renaming them "Barangay 01", which sorts correctly and is
 * not what anybody in Cagayan de Oro writes. The display name is what a clerk
 * reads; the ordering is this file's problem.
 */

/**
 * Names ending in a number, split into the text before it and the number.
 *
 * Anchored at the end so "Barangay 40" matches and a name that merely contains
 * a digit does not get reordered by it.
 */
const TRAILING_NUMBER = /^(.*?)(\d+)$/;

/**
 * Compare two barangay names the way somebody looking for one would.
 *
 * Named barangays sort alphabetically among themselves. Numbered ones sort
 * numerically among themselves, and after the named ones only if their text
 * prefix sorts later — the comparison is on the prefix first, so "Barangay 2"
 * and "Barangay 10" are ordered by 2 and 10 rather than by "2" and "10", and
 * "Barangay Agusan" against "Barangay 2" falls back to comparing the whole
 * names.
 *
 * `localeCompare` for the text, so accented and hyphenated names — Camaman-an,
 * Pigsag-an — sort where a reader expects rather than by code point.
 */
export function compareBarangayNames(a: string, b: string): number {
  const left = TRAILING_NUMBER.exec(a.trim());
  const right = TRAILING_NUMBER.exec(b.trim());

  // Both end in a number: same prefix means compare the numbers.
  if (left && right && left[1] === right[1]) {
    return Number(left[2]) - Number(right[2]);
  }

  /*
    Otherwise fall back to comparing the names as written. Numbered barangays
    therefore group together — they share the prefix "Barangay " — and sort
    against a named one by the first character that differs, which puts the
    numbers before the letters. That is the order the city's own lists use.
  */
  return a.localeCompare(b, "en");
}

/** The same, for anything carrying a barangay `name`. */
export function sortByBarangayName<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => compareBarangayNames(a.name, b.name));
}
