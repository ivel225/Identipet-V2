import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { photoFormat, type PhotoBytes, type StoredPhoto } from "./store.types";

/**
 * Private photo storage, in Supabase Storage.
 *
 * The bucket is `public = false` and the application never mints a signed URL.
 * Every read goes through `/api/photos/[id]`, which re-checks the caller and
 * streams the bytes — see migration 009 for why a URL that works for whoever
 * holds it would make that check decorative.
 *
 * Only the server can publish the sanitized bytes. Reads and cleanup still
 * use the request's authenticated client and are subject to RLS.
 */

const BUCKET = "pet-photos";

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
  const id = `${newPhotoId()}.${input.format}`;

  const publisher = createAdminClient();
  const { error } = await publisher.storage.from("pet-photos").upload(id, input.bytes, {
    contentType: input.format === "jpeg" ? "image/jpeg" : "image/png",
    // Storage leaves owner_id null on a server upload. RLS and the link RPC
    // use that fact plus this server-written attribute to identify its uploader.
    metadata: { sanitizedUploader: input.uploadedBy },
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
    The id is matched against the exact shape this application generates,
    before any request is made.

    Not a suffix check. `/api/photos/[id]` takes its id from the URL, and that
    string becomes an object key — so "ends with .png" would admit
    `../../elsewhere.png` and hand a caller-supplied path to storage. The route
    answers 404 for a rejected id and for a genuine miss alike, because
    distinguishable answers let somebody with a list of ids learn which are
    real.
  */
  const format = photoFormat(id);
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
  if (!photoFormat(id)) return;
  const supabase = await createClient();
  await supabase.storage.from(BUCKET).remove([id]);
}
