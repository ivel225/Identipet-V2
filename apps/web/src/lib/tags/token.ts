import "server-only";
import { createHash } from "node:crypto";

/**
 * Tag token hashing. SERVER ONLY.
 *
 * The `server-only` import is load-bearing: it makes the build fail loudly if
 * this module is ever pulled into a client bundle. Token handling belongs
 * nowhere near the browser, and a silent bundling mistake is exactly the kind
 * of thing that ships unnoticed.
 *
 * Design note on why this is a plain SHA-256 and not a password hash:
 * the token is 128 bits from a CSPRNG, not a human-chosen secret. There is no
 * dictionary to attack and no meaningful search space to grind, so the slow
 * KDFs that protect passwords buy nothing here and would add latency to every
 * scan. What matters is that the plaintext is never stored, which it is not.
 */

export function hashTagToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Constant-time comparison of two hex digests.
 *
 * Both values are already public-ish (a hash, not a secret), so this is
 * defence in depth rather than a strict requirement — but lookups by hash
 * happen on every scan, and a timing-sensitive compare is free to avoid.
 */
export function digestsMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
