import { DATA_SOURCE } from "@/lib/data/source";
import * as fixtures from "./store.fixtures";
import * as supabase from "./store.supabase";
import type { PhotoBytes, StoredPhoto } from "./store.types";

/**
 * Private photo storage. The seam between the routes and where bytes live.
 *
 * Two properties this exists to hold, and both are true of either backend:
 *
 *   1. **There is no public URL.** A photo is fetched through a route that
 *      re-checks the caller on every request. A signed or guessable URL that
 *      works for anyone holding it would make the check decorative — and the
 *      link would keep working long after the person was deactivated. The
 *      Supabase bucket is `public = false` and the application never mints a
 *      signed URL, so there is no second path to the bytes.
 *
 *   2. **Ids are unguessable and unrelated to the pet.** `/photos/3` invites
 *      enumeration of the whole register; a random 128-bit id does not, and it
 *      means a leaked id reveals nothing about how many animals exist.
 *
 * A replacement always gets a NEW id rather than overwriting the old path, in
 * both backends, so an id somebody noted down stops resolving the moment the
 * photograph is replaced instead of quietly returning a different animal.
 */

export type { PhotoBytes, StoredPhoto };

function backend() {
  return DATA_SOURCE === "supabase" ? supabase : fixtures;
}

export async function putPhoto(input: {
  petId: string;
  format: "jpeg" | "png";
  bytes: Uint8Array;
  uploadedBy: string;
}): Promise<StoredPhoto> {
  return backend().putPhoto(input);
}

export async function getPhoto(id: string): Promise<PhotoBytes | null> {
  return backend().getPhoto(id);
}

/** Forget a photo. The only hard delete in the project. */
export async function deletePhoto(id: string): Promise<void> {
  return backend().deletePhoto(id);
}
