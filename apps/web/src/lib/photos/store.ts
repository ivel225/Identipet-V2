import "server-only";

/**
 * Private photo storage.
 *
 * Two properties this exists to hold, both of which outlive the current
 * in-memory implementation:
 *
 *   1. **There is no public URL.** A photo is fetched through a route that
 *      re-checks the caller on every request. A signed or guessable URL that
 *      works for anyone holding it would make the check decorative — and the
 *      link would keep working long after the person was deactivated.
 *
 *   2. **Ids are unguessable and unrelated to the pet.** `/photos/3` invites
 *      enumeration of the whole register; a random 128-bit id does not, and it
 *      means a leaked id reveals nothing about how many animals exist.
 *
 * The bytes live on `globalThis` for the same reason the rest of the data does:
 * there is no database yet. Migration to Supabase Storage replaces this file
 * and nothing else, provided callers keep going through `putPhoto`/`getPhoto`
 * rather than reaching for the map. That is why the map is not exported.
 *
 * Deliberately NOT the filesystem. Writing uploads to disk during local
 * development leaves real photographs of real households sitting in a working
 * copy, where they outlive the session, get picked up by a backup, and are one
 * `git add -A` away from a commit.
 */

export interface StoredPhoto {
  id: string;
  petId: string;
  format: "jpeg" | "png";
  bytes: Uint8Array;
  byteLength: number;
  uploadedAt: string;
  uploadedBy: string;
}

const PHOTO_KEY = Symbol.for("identipet.photos");

type GlobalWithPhotos = typeof globalThis & { [PHOTO_KEY]?: Map<string, StoredPhoto> };

function photos(): Map<string, StoredPhoto> {
  const g = globalThis as GlobalWithPhotos;
  g[PHOTO_KEY] ??= new Map<string, StoredPhoto>();
  return g[PHOTO_KEY];
}

/** 128 bits of randomness, hex-encoded. Not derived from the pet in any way. */
function newPhotoId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function putPhoto(input: {
  petId: string;
  format: "jpeg" | "png";
  bytes: Uint8Array;
  uploadedBy: string;
}): StoredPhoto {
  const stored: StoredPhoto = {
    id: newPhotoId(),
    petId: input.petId,
    format: input.format,
    bytes: input.bytes,
    byteLength: input.bytes.byteLength,
    uploadedAt: new Date().toISOString(),
    uploadedBy: input.uploadedBy,
  };

  photos().set(stored.id, stored);
  return stored;
}

export function getPhoto(id: string): StoredPhoto | null {
  return photos().get(id) ?? null;
}

/**
 * Forget a photo.
 *
 * The only hard delete in the project, and deliberately so. Everything else is
 * soft-archived because an audit trail references it; a photograph of someone's
 * animal is the one thing where keeping a copy after it has been replaced is
 * the worse outcome. The audit entry recording that it changed survives.
 */
export function deletePhoto(id: string): void {
  photos().delete(id);
}
