/**
 * Matching what somebody typed against the labels in a long dropdown.
 *
 * ## Why a browser's own type-ahead is not enough here
 *
 * A `<select>` already jumps to an option as you type — but it matches from the
 * START of the label and resets after a pause. Every barangay in this register
 * is named "Barangay Carmen", "Barangay Camaman-an", "Barangay Lapasan", so all
 * eighty share the first nine characters. Typing "carmen" matches nothing at
 * all; you have to type "Barangay Carm" before the list moves, by which point
 * scrolling was faster. The feature exists and is defeated by the data.
 *
 * The owner list has the opposite problem and the same answer: it is as long as
 * the register, sorted by full name, and somebody looking for "Reyes" should
 * not have to know it is filed under "Ana".
 *
 * So: match anywhere in the label, not just at the front.
 *
 * ## Diacritics are folded, deliberately
 *
 * Peña, Muñoz, Nuñez, Ibañez and Niño are ordinary surnames in Cagayan de Oro,
 * and a clerk at a counter is typing on whatever keyboard the office has. If
 * "pena" does not find "Peña" then the search works for every household except
 * the ones whose names carry the tilde, which is the sort of quiet exclusion
 * nobody reports as a bug — they just conclude the search is unreliable.
 *
 * This project has been caught by exactly that character before: the TypeScript
 * mirror of the trigram index split words on `[^a-z0-9]` and disagreed with
 * PostgreSQL on 97 of 2,485 name pairs, every one of them an ñ.
 *
 * ## Punctuation and spacing are folded too
 *
 * "Camaman-an" and "F. S. Catanico" are how the national register spells them;
 * "camamanan" and "fs catanico" are how somebody types them in a hurry. Folding
 * both sides means the hyphen a clerk did not know about cannot hide a
 * barangay. It also makes the match span word boundaries, so "anareyes" finds
 * "Ana Reyes" — which is a convenience rather than a hazard, because this only
 * ever narrows a list somebody is looking at.
 *
 * ## What this is NOT
 *
 * Not the duplicate-detection rule. That one is trigram similarity with a
 * threshold, mirrored in SQL and held to it by a parity gate, and it answers
 * "are these two households the same people". This answers "does this row
 * contain what I typed" for a dropdown, and nothing depends on it but the
 * dropdown.
 */

/**
 * The comparable form of a label or a query.
 *
 * Exported because a test that cannot see this is reduced to asserting on the
 * matcher's yes/no answers, which makes a folding change look like a matching
 * change.
 */
export function searchKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Whether an option label should stay visible for what has been typed.
 *
 * An empty or punctuation-only query matches everything, so clearing the box
 * restores the full list rather than emptying it.
 */
export function optionMatches(label: string, query: string): boolean {
  const needle = searchKey(query);
  if (needle === "") return true;
  return searchKey(label).includes(needle);
}
