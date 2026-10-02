import { getPet } from "@/lib/data/repository";
import { setPetPhotoPath } from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { deletePhoto, putPhoto } from "@/lib/photos/store";
import { getApiViewer } from "@/lib/session/viewer";
import { readBounded } from "@/lib/http/bounded-body";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { can, MAX_IMAGE_BYTES, sanitiseImage } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/pets/[id]/photo — attach an identification photograph.
 *
 * Four things happen here in a deliberate order.
 *
 * 1. **Authenticate explicitly.** `getExplicitViewer`, never `getViewer` —
 *    the latter falls back to administrator when no cookie is present, which
 *    on an API route serves an anonymous caller as an admin. That is not
 *    hypothetical; it shipped once on the scan endpoint.
 *
 * 2. **Require `edit_verified_records` to REPLACE.** A photograph is how an
 *    animal is identified when its collar is gone, so replacing one is as
 *    consequential as amending any other verified field. Adding the first
 *    photograph to an animal that has none is open to any active staff member
 *    — that is how Field Personnel's queued captures reach the record.
 *
 * 3. **Read the bytes, then decide what they are from the bytes.** Neither the
 *    filename nor the Content-Type is trusted: both come from the caller.
 *
 * 4. **Strip metadata before storing.** A photo taken at the household carries
 *    the household's GPS in its EXIF. This project revokes exact location at
 *    the column level and gates it behind a capability or an earned scan;
 *    storing the coordinates inside a picture anyone may view would route
 *    round all of that at once. Stripping on the way IN rather than on the way
 *    out matters — bytes on disk that still contain the coordinates are one
 *    misconfigured route away from being served.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const { id: petId } = await context.params;
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const pet = await getPet(petId);
  if (!pet || pet.archivedAt) {
    return Response.json(
      { error: "not_found", message: "That animal was not found." },
      { status: 404 },
    );
  }

  /*
    The FIRST photograph is anybody's to add; replacing one needs
    `edit_verified_records`.

    This used to require the capability for any upload — while the field app
    queued Field Personnel's photographs to this same route, so every one of
    them was refused, and the comment above promised field captures got their
    photos. The consequential act is REPLACING the picture an animal is
    identified by; adding the first one to an animal that has none takes
    nothing away. (Two first photographs racing each other can still leave the
    later one in place — the write has no compare-and-set — which costs one
    picture, not the record.)
  */
  if (pet.photoPath && !can(viewer, "edit_verified_records")) {
    return Response.json(
      {
        error: "forbidden",
        message: "Replacing a photograph needs permission to amend records.",
      },
      { status: 403 },
    );
  }

  // Refuse an oversized body before reading it into memory. Content-Length is
  // caller-supplied so this is a cheap early exit, not the real limit — the
  // real one is enforced against the bytes actually read.
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_IMAGE_BYTES * 2) {
    return Response.json(
      { error: "too_large", message: "That file is too large." },
      { status: 413 },
    );
  }

  let bytes: Uint8Array | null;
  try {
    bytes = await readBounded(request.body, MAX_IMAGE_BYTES * 2);
  } catch {
    return Response.json(
      { error: "unreadable", message: "The upload could not be read." },
      { status: 400 },
    );
  }

  if (bytes === null) {
    return Response.json(
      { error: "too_large", message: "That file is too large." },
      { status: 413 },
    );
  }

  const result = sanitiseImage(bytes);
  if (!result.ok) {
    return Response.json({ error: "rejected", message: result.reason }, { status: 400 });
  }

  // Replacing a photo forgets the old bytes. This is the only hard delete in
  // the project: everything else is soft-archived because the audit trail
  // references it, but keeping a superseded photograph of someone's animal is
  // the worse outcome. The audit entry recording the change survives.
  const previous = pet.photoPath;

  /*
    Store the new bytes BEFORE forgetting the old ones, and point the row at
    them before deleting anything.

    Deleting first would mean a failed upload leaves the animal with no
    photograph at all, having destroyed the one it had. This order can leave an
    orphaned object if the row update fails, which is a wasted few hundred
    kilobytes rather than a lost identification photograph.
  */
  const stored = await putPhoto({
    petId,
    format: result.format,
    bytes: result.bytes,
    uploadedBy: viewer.profile.id,
  });

  const linked = await setPetPhotoPath(petId, stored.id, {
    actor: actorFrom(viewer),
    action: "pet.updated",
    reason: previous ? "Identification photograph replaced." : "Identification photograph added.",
    changes: [{ field: "photoPath", before: previous, after: stored.id }],
  });
  if (!linked.ok) {
    // The row did not take the new path, so nothing points at these bytes.
    // Remove them rather than leaving an unreferenced photograph behind.
    await deletePhoto(stored.id);
    return Response.json(
      { error: "not_found", message: "That animal was not found." },
      { status: 404 },
    );
  }

  // Only now is the old photograph unreachable, and only now is it forgotten.
  if (previous) await deletePhoto(previous);

  return Response.json(
    {
      photoId: stored.id,
      format: stored.format,
      byteLength: stored.byteLength,
      // Useful confirmation for the person uploading: it says the metadata was
      // there and is now gone, rather than leaving them to trust that it was.
      metadataSegmentsRemoved: result.strippedSegments,
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}

/**
 * DELETE /api/pets/[id]/photo — remove the photograph.
 *
 * Same capability as replacing one. The record of the removal stays in the
 * audit trail; the bytes do not.
 */
export async function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const { id: petId } = await context.params;
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "edit_verified_records")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to change pet photographs." },
      { status: 403 },
    );
  }

  const pet = await getPet(petId);
  if (!pet || pet.archivedAt) {
    return Response.json(
      { error: "not_found", message: "That animal was not found." },
      { status: 404 },
    );
  }
  if (!pet.photoPath) {
    return Response.json(
      { error: "no_photo", message: "That animal has no photograph." },
      { status: 404 },
    );
  }

  const previous = pet.photoPath;

  // The row first, then the bytes. If the delete fails after the row is
  // cleared the photograph is already unreachable, which is the outcome that
  // was asked for; the reverse order could serve bytes the record says are gone.
  const cleared = await setPetPhotoPath(petId, null, {
    actor: actorFrom(viewer),
    action: "pet.updated",
    reason: "Identification photograph removed.",
    changes: [{ field: "photoPath", before: previous, after: null }],
  });
  if (!cleared.ok) {
    return Response.json(
      { error: "not_found", message: "That animal was not found." },
      { status: 404 },
    );
  }
  await deletePhoto(previous);

  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
