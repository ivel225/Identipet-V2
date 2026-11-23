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

  const canReplace = can(viewer, "edit_verified_records");
  if (pet.photoPath && !canReplace) {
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

  // Upload the sanitized bytes, then have the link write decide under lock
  // whether this is a first photo or a replacement.
  const stored = await putPhoto({
    petId,
    format: result.format,
    bytes: result.bytes,
    uploadedBy: viewer.profile.id,
  }).catch(() => null);
  if (!stored) return photoLinkFailure("unconfirmed");

  const linked = await setPetPhotoPath(petId, stored.id, actorFrom(viewer), canReplace);
  if (linked.status !== "linked") {
    // A missing acknowledgement may still have committed. Delete only after
    // a definitive refusal. Storage also refuses to delete linked objects.
    if (linked.status !== "unconfirmed") await deletePhoto(stored.id);
    return photoLinkFailure(linked.status);
  }

  if (linked.previousPhotoPath) await deletePhoto(linked.previousPhotoPath);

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

  const cleared = await setPetPhotoPath(petId, null, actorFrom(viewer), true);
  if (cleared.status !== "linked") return photoLinkFailure(cleared.status);
  if (cleared.previousPhotoPath) await deletePhoto(cleared.previousPhotoPath);

  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

function photoLinkFailure(reason: "not_found" | "forbidden" | "conflict" | "unconfirmed") {
  const status = {
    not_found: 404,
    forbidden: 403,
    conflict: 409,
    unconfirmed: 503,
  }[reason];
  const message = {
    not_found: "That animal or photograph was not found.",
    forbidden: "Replacing a photograph needs permission to amend records.",
    conflict: "The photograph is already linked.",
    unconfirmed: "The photograph change could not be confirmed.",
  }[reason];
  return Response.json(
    { error: reason, message },
    { status, headers: { "cache-control": "no-store" } },
  );
}
