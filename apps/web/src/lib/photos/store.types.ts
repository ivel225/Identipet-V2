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
