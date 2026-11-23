import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import { parseTagPayload } from "@identipet/domain";

/**
 * The fingerprint an offline scan carries, so the server can identify it later.
 *
 * SHA-256 hex of the token — exactly what the register stores in
 * `nfc_tags.token_hash` (`hashTagToken` on the server) — so the server can look
 * the tag up when the log arrives, through its trusted resolver and with the
 * redaction any online scan by this person would get.
 *
 * Only the fingerprint is kept, sealed with the queue; the token itself never
 * is. A fingerprint can be matched against the register but cannot be written
 * back to a chip, so a lost phone does not hand over cloneable collar codes.
 *
 * Null for a payload that is not an IdentiPet tag: there is nothing to identify.
 */
export async function tokenDigest(payload: string): Promise<string | null> {
  const parsed = parseTagPayload(payload);
  if (!parsed.ok) return null;
  const hex = await digestStringAsync(CryptoDigestAlgorithm.SHA256, parsed.token);
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}
