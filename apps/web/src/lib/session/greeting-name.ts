/**
 * The name to greet somebody by: their first name, not their title.
 *
 * Display names here are what an administrator typed, and a veterinarian's is
 * "Dr. Lito Santos". Taking the first word greeted him "Good day, Dr." — so a
 * leading honorific is stepped over, with or without its full stop.
 */
const HONORIFICS = new Set([
  "dr",
  "dra",
  "atty",
  "engr",
  "hon",
  "prof",
  "mr",
  "mrs",
  "ms",
  "sir",
  "maam",
  "ma'am",
]);

export function greetingName(displayName: string): string {
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  const first = words.find((word) => !HONORIFICS.has(word.replace(/\.$/, "").toLowerCase()));
  return first ?? words[0] ?? displayName;
}
