import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { PhotoBytes, StoredPhoto } from "./store.types";

/**
 * Private photo storage, in Supabase Storage.
 *
 * The bucket is `public = false` and the application never mints a signed URL.
 * Every read goes through `/api/photos/[id]`, which re-checks the caller and
 * streams the bytes — see migration 009 for why a URL that works for whoever
 * holds it would make that check decorative.
 *
 * The request's authenticated client is used, not the service role, so the
 * `pet_photos_*` policies decide: any active staff member may read, and only
 * somebody holding `edit_verified_records` may write or delete. A service-role
 * client here would work exactly as well and would be a hole straight through
 * those policies.
 */

const BUCKET = "pet-photos";

/** 128 bits of randomness, hex-encoded. Not derived from the pet in any way. */
function newPhotoId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function formatFor(id: string): "jpeg" | "png" | null {
  if (id.endsWith(".jpeg")) return "jpeg";
  if (id.endsWith(".png")) return "png";
  return null;
}

export async function putPhoto(input: {
  petId: string;
  format: "jpeg" | "png";
  bytes: Uint8Array;
  uploadedBy: string;
}): Promise<StoredPhoto> {
  const supabase = await createClient();
  const id = `${newPhotoId()}.${input.format}`;

  const { error } = await supabase.storage.from(BUCKET).upload(id, input.bytes, {
    contentType: input.format === "jpeg" ? "image/jpeg" : "image/png",
    /*
      No upsert, deliberately. Every id is fresh, so an upsert could only ever
      mean a collision — and silently overwriting somebody else's photograph on
      a 1-in-2^128 collision is a worse outcome than the error.
    */
    upsert: false,
  });

  if (error) throw new Error(`putPhoto: ${error.message}`);

  return {
    id,
    format: input.format,
    byteLength: input.bytes.byteLength,
    // Storage does not return the object row on upload, and a second read just
    // to learn its timestamp is not worth a round trip: the caller uses this
    // to stamp `pets.updated_at`, where "when the request was handled" is the
    // honest value anyway.
    uploadedAt: new Date().toISOString(),
  };
}

export async function getPhoto(id: string): Promise<PhotoBytes | null> {
  /*
    The format comes from the id, before any request is made.

    An id that is not a photo id cannot name an object in this bucket, so
    rejecting it here saves a round trip — and, more to the point, keeps a
    caller-supplied string out of a storage path. The route answers 404 for
    both this and a genuine miss, because distinguishable answers let somebody
    with a list of ids learn which are real.
  */
  const format = formatFor(id);
  if (!format) return null;

  const supabase = await createClient();
  const { data, error } = await supabase.storage.from(BUCKET).download(id);

  // Not found and refused by policy are the same answer, as everywhere else.
  if (error || !data) return null;

  const bytes = new Uint8Array(await data.arrayBuffer());
  return { format, bytes, byteLength: bytes.byteLength };
}

/**
 * Forget a photo.
 *
 * The only hard delete in the project. Everything else is soft-archived
 * because the audit trail references it; a superseded photograph of someone's
 * animal is the one case where keeping the copy is the worse outcome. The audit
 * entry recording that it changed survives.
 */
export async function deletePhoto(id: string): Promise<void> {
  if (!formatFor(id)) return;
  const supabase = await createClient();
  await supabase.storage.from(BUCKET).remove([id]);
}
