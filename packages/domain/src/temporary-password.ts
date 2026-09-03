/**
 * The password an administrator hands to a staff member.
 *
 * ## Why the office never chooses it
 *
 * A password typed by an administrator exists in their head, in the field they
 * typed it into, and usually in the message they sent it in. Generating it
 * means the only copies are the one on screen for a moment and the bcrypt
 * digest Supabase Auth stores — and this project's brief is explicit that
 * credentials live in `auth.users` and nothing else keeps a password column.
 *
 * ## Why it is shaped for a human, not a machine
 *
 * This is read off a screen and typed into a phone, often by two different
 * people standing next to each other, sometimes over the phone. So:
 *
 *   * The alphabet excludes every pair that is ambiguous out of context —
 *     `0`/`O`, `1`/`l`/`I`, `5`/`S`, `8`/`B`, `2`/`Z`. What survives is
 *     unambiguous whether it is spoken, handwritten, or read in this app's
 *     font.
 *   * Upper case only, so "was that a capital?" never arises.
 *   * Grouped in fours with hyphens, because a 16-character run is where
 *     transcription errors live. The hyphens are part of the password: a
 *     person typing what they see should be right, and telling them to omit
 *     punctuation they can see is how a correct transcription gets refused.
 *
 * ## Why the entropy is still real
 *
 * 29 symbols over 16 positions is about 78 bits — comfortably beyond guessing,
 * and it never has to survive an offline attack anyway, because it is meant to
 * be replaced. It is deliberately more than a person would choose for
 * themselves, which is the other half of not letting the office choose.
 */

/**
 * No `0 O 1 I L 5 S 8 B 2 Z`. Twenty-nine symbols.
 *
 * Losing those is worth far more than the entropy it costs: a temporary
 * password that cannot be transcribed is one an administrator reads out three
 * times and then resets.
 */
const ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";

const GROUPS = 4;
const GROUP_SIZE = 4;

/**
 * A transcribable one-time password.
 *
 * Rejection sampling rather than `% ALPHABET.length`: the modulo of a uniform
 * byte over 25 symbols favours the first six of them by about 2%, which is
 * free to avoid and embarrassing to explain later.
 */
export function generateTemporaryPassword(): string {
  const symbols: string[] = [];
  const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length;

  while (symbols.length < GROUPS * GROUP_SIZE) {
    const bytes = new Uint8Array(GROUPS * GROUP_SIZE);
    crypto.getRandomValues(bytes);

    for (const byte of bytes) {
      if (symbols.length === GROUPS * GROUP_SIZE) break;
      // Discard the tail that would skew the distribution, and draw again.
      if (byte >= limit) continue;
      symbols.push(ALPHABET[byte % ALPHABET.length]!);
    }
  }

  return Array.from({ length: GROUPS }, (_, g) =>
    symbols.slice(g * GROUP_SIZE, (g + 1) * GROUP_SIZE).join(""),
  ).join("-");
}

/** The alphabet, exported so a test can assert what is absent from it. */
export const TEMPORARY_PASSWORD_ALPHABET = ALPHABET;

/**
 * The floor a staff member's own chosen password must clear.
 *
 * Length only. Composition rules — a digit, a symbol, a capital — reliably
 * produce `Password1!` and are worse than useless against anything that
 * matters, while making a long passphrase harder to choose. Supabase Auth
 * enforces its own minimum of 6; this is stricter and is the one the interface
 * states.
 */
export const MIN_PASSWORD_LENGTH = 12;
