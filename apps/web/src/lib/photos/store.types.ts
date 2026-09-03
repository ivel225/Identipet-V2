/**
 * The photo-storage contract, shared by both backends.
 *
 * `petId` and `uploadedBy` are deliberately absent from what a read returns.
 * The in-memory backend could hold them alongside the bytes; object storage
 * cannot without either custom metadata or a second lookup, and neither is
 * needed — the animal a photograph belongs to is the pet whose `photo_path`
 * names it, which is a question the repository already answers, and who
 * uploaded it is in the audit trail where it belongs.
 */

/** What a successful store hands back. Never the bytes. */
export interface StoredPhoto {
  /**
   * The object id, which includes its extension: `<32 hex chars>.jpeg`.
   *
   * 128 bits of randomness, unrelated to the pet. `/photos/3` invites
   * enumeration of the whole register; this does not, and a leaked id reveals
   * nothing about how many animals exist. The extension rides along so a read
   * can tell a JPEG from a PNG without a lookup — the format is not a secret.
   */
  id: string;
  format: "jpeg" | "png";
  byteLength: number;
  uploadedAt: string;
}

/** What a read hands back. */
export interface PhotoBytes {
  format: "jpeg" | "png";
  bytes: Uint8Array;
  byteLength: number;
}

/**
 * The exact shape this application generates: 32 hex characters, a dot, then
 * `jpeg` or `png`.
 *
 * A WHITELIST, not a suffix check. `/api/photos/[id]` takes its id straight
 * from the URL, and that string is then used as an object key — so "ends with
 * .png" would admit `../../elsewhere.png` and hand a caller-supplied path to
 * storage. Nothing is known to escape a Supabase bucket that way, but the
 * defence should not rest on that: the set of valid ids is tiny and exactly
 * describable, so describing it is cheaper than reasoning about what an object
 * store does with `..`.
 *
 * Anchored at both ends. Without `^` and `$` a regular expression like this
 * matches anywhere in the string and admits the very thing it was written to
 * exclude.
 */
const PHOTO_ID = /^[0-9a-f]{32}\.(jpeg|png)$/;

/** The format an id declares, or null if it is not an id this app made. */
export function photoFormat(id: string): "jpeg" | "png" | null {
  if (!PHOTO_ID.test(id)) return null;
  return id.endsWith(".png") ? "png" : "jpeg";
}
