import { store } from "@/lib/data/store";
import { getPhoto } from "@/lib/photos/store";
import { getApiViewer } from "@/lib/session/viewer";
import type { NextRequest } from "next/server";

/**
 * GET /api/photos/[id] — serve a pet photograph.
 *
 * The check runs on EVERY request. There is no signed URL and no public path,
 * because a link that works for whoever holds it makes the check decorative and
 * keeps working long after the person was deactivated.
 *
 * Who may see one: any active staff member. A photograph is how an animal is
 * identified when its collar is gone, which is precisely the situation Field
 * Personnel are in. It is a weaker bar than exact location on purpose — and it
 * is safe to be weaker only because the coordinates were stripped out of the
 * bytes before they were stored. If that stripping ever regressed, this route
 * would quietly become an exact-location leak, which is why it is unit-tested
 * and mutation-checked rather than trusted.
 *
 * Cache headers say private, no-store. A photograph of someone's animal must
 * not sit in a shared cache, and the service worker refuses `/api/*` anyway —
 * two independent reasons, because either alone can be changed by accident.
 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const photo = getPhoto(id);

  /*
    One answer for "no such photo" and for "that animal is archived".

    Distinguishable answers let someone with a list of ids learn which of them
    are real, which is the enumeration this route's unguessable ids exist to
    prevent.
  */
  const pet = photo ? store().pets.find((p) => p.id === photo.petId && !p.archivedAt) : null;

  if (!photo || !pet) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  return new Response(new Uint8Array(photo.bytes), {
    status: 200,
    headers: {
      "content-type": photo.format === "jpeg" ? "image/jpeg" : "image/png",
      "content-length": String(photo.byteLength),
      "cache-control": "private, no-store",
      // The bytes are served as an image and never as a document, so a file
      // that slipped past validation cannot execute in the app's origin.
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
    },
  });
}
