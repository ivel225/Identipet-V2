/**
 * "3 households match “Aquino”." / "No households match “Aquino”."
 *
 * Apart from the announcer because the pages that call it are server
 * components, and a function exported from a "use client" module reaches them
 * as a client reference rather than as something they can call.
 */
export function matchSentence(count: number, singular: string, plural: string, query: string) {
  if (count === 0) return `No ${plural} match “${query}”.`;
  return count === 1 ? `1 ${singular} matches “${query}”.` : `${count} ${plural} match “${query}”.`;
}
