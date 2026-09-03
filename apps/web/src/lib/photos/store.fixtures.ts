import "server-only";

/**
 * Private photo storage, in memory.
 *
 * The bytes live on `globalThis` for the same reason the rest of the fixture
 * data does. The properties this has to hold are documented on the dispatcher
 * in `store.ts`; what is specific here is where the bytes are NOT.
 *
 * Deliberately not the filesystem. Writing uploads to disk during local
 * development leaves real photographs of real households sitting in a working
 * copy, where they outlive the session, get picked up by a backup, and are one
 * `git add -A` away from a commit.
 *
 * The map is not exported, so a caller cannot reach past `putPhoto`/`getPhoto`
 * and take a dependency this file's replacement could not satisfy.
 */

import { photoFormat, type PhotoBytes, type StoredPhoto } from "./store.types";

const PHOTO_KEY = Symbol.for("identipet.photos");

interface Held extends StoredPhoto {
  bytes: Uint8Array;
}

type GlobalWithPhotos = typeof globalThis & { [PHOTO_KEY]?: Map<string, Held> };

function photos(): Map<string, Held> {
  const g = globalThis as GlobalWithPhotos;
  g[PHOTO_KEY] ??= new Map<string, Held>();
  return g[PHOTO_KEY];
}

/** 128 bits of randomness, hex-encoded. Not derived from the pet in any way. */
function newPhotoId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function putPhoto(input: {
  petId: string;
  format: "jpeg" | "png";
  bytes: Uint8Array;
  uploadedBy: string;
}): Promise<StoredPhoto> {
  const stored: Held = {
    id: `${newPhotoId()}.${input.format}`,
    format: input.format,
    bytes: input.bytes,
    byteLength: input.bytes.byteLength,
    uploadedAt: new Date().toISOString(),
  };

  photos().set(stored.id, stored);
  return stored;
}

export async function getPhoto(id: string): Promise<PhotoBytes | null> {
  /*
    The same whitelist the PostgreSQL backend applies, and not because a Map
    lookup needs one — a malformed key simply misses here.

    It is here so the behaviour is TESTABLE. Every suite in this repository
    runs on fixtures, so a guard living only in the object-storage backend is a
    guard no test can reach, and this one exists to keep a caller-supplied
    string out of a storage path.
  */
  if (!photoFormat(id)) return null;

  const held = photos().get(id);
  if (!held) return null;
  return { format: held.format, bytes: held.bytes, byteLength: held.byteLength };
}

/**
 * Forget a photo.
 *
 * The only hard delete in the project, and deliberately so. Everything else is
 * soft-archived because an audit trail references it; a photograph of someone's
 * animal is the one thing where keeping a copy after it has been replaced is
 * the worse outcome. The audit entry recording that it changed survives.
 */
export async function deletePhoto(id: string): Promise<void> {
  if (!photoFormat(id)) return;
  photos().delete(id);
}
