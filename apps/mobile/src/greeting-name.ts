import type { UserRole } from "@identipet/domain";

/**
 * The name to greet somebody by: their first name, not their title.
 *
 * A copy of the console's `greetingName` (apps/web/src/lib/session/greeting-name.ts),
 * so "Dr. Lito Santos" is greeted as Lito on both, never "Dr.".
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

/** The console's short role badge, as its account pill shows it on a phone. */
export const ROLE_SHORT: Record<UserRole, string> = {
  administrator: "Admin",
  veterinary_staff: "Staff",
  field_personnel: "Field",
};
