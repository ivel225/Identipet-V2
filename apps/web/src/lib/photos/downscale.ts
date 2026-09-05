/**
 * Shrinking a photograph in the browser, before it is uploaded.
 *
 * A phone camera produces eight or twelve megapixels. The register needs a
 * picture that identifies an animal — a face, a coat pattern, a torn ear — and
 * that is a few hundred pixels' worth of information. Sending the original
 * meant several megabytes over a barangay's mobile connection for a photograph
 * that is then displayed at a few hundred pixels wide, and it is why the size
 * cap had to be as high as eight megabytes to accept ordinary phone output at
 * all.
 *
 * ## Why in the browser rather than on the server
 *
 * Resizing server-side needs an image codec — `sharp` and its native binaries —
 * which this project deliberately does not carry, and which would be a large
 * dependency for a localhost pilot to acquire for one feature. A canvas is
 * already in every browser this application runs in, and doing it before the
 * upload means the bytes never cross the network at all. That is the half that
 * actually matters on a mobile connection.
 *
 * ## What this is NOT
 *
 * It is not the metadata guard. Re-encoding through a canvas does drop EXIF as
 * a side effect — the canvas holds pixels and nothing else — and that is a
 * welcome bonus, **not** something anything is allowed to rely on. A client can
 * send whatever bytes it likes: `curl` with the original file, an older build,
 * a device where this code failed. `lib/photos/sanitise` still strips metadata
 * on the server and still reports what it removed, and it remains the only
 * thing standing between a household's GPS coordinates and every staff member
 * who can view a photograph. This file is an optimisation. That one is a
 * control.
 *
 * ## It is allowed to fail
 *
 * Every failure path hands back the ORIGINAL file. A browser without
 * `createImageBitmap`, a canvas the platform refuses to read back, an image the
 * decoder does not recognise, a `toBlob` that returns nothing — in each case
 * the upload proceeds with what the person chose. Refusing to upload a
 * photograph because it could not be made smaller would be trading the feature
 * for its optimisation.
 */

/**
 * The longest edge a stored photograph needs.
 *
 * 1600px is generous for identification — it is more than any screen in this
 * application displays — and lands a JPEG at a few hundred kilobytes rather
 * than several megabytes. Larger than the display size on purpose: somebody
 * zooming in on a coat marking is a real thing a clinic does, and a photograph
 * that is exactly display-sized cannot be looked at more closely.
 */
export const MAX_STORED_EDGE = 1600;

/**
 * JPEG quality.
 *
 * 0.82 is the point where the file stops shrinking much and artefacts are still
 * invisible on a photograph of an animal. Anything lower starts smearing exactly
 * the fine detail — whisker patterns, coat speckling — that makes one dog
 * distinguishable from another.
 */
const JPEG_QUALITY = 0.82;

/** Images worth re-encoding. */
const RESIZABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * A smaller version of `file`, or `file` itself.
 *
 * @returns the file to upload, and whether it was re-encoded — the caller says
 *   so on screen, because a photograph that arrives smaller than the one
 *   somebody chose is a thing they should be told about rather than discover.
 */
export async function downscaleForUpload(
  file: File,
): Promise<{ file: File; resized: boolean; from?: number; to?: number }> {
  /*
    Left alone unless it is a raster image this can decode. A file this does not
    recognise is not rejected here — the server decides what a file is from its
    leading bytes and is the only thing entitled to refuse it.
  */
  if (!RESIZABLE.has(file.type)) return { file, resized: false };

  // Feature-detected rather than assumed. `createImageBitmap` is absent from
  // older Safari, and `OffscreenCanvas` from more browsers than that.
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    return { file, resized: false };
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    // Not a decodable image, or a decoder that gave up. The server will say so.
    return { file, resized: false };
  }

  try {
    const longest = Math.max(bitmap.width, bitmap.height);

    /*
      Already small enough. Returned untouched rather than re-encoded, because
      a needless JPEG round trip costs quality for nothing — and would silently
      re-encode a PNG line drawing into a blurrier JPEG.
    */
    if (longest <= MAX_STORED_EDGE) return { file, resized: false };

    const scale = MAX_STORED_EDGE / longest;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;

    const context = canvas.getContext("2d");
    if (!context) return { file, resized: false };

    // Quality hint, not a guarantee — browsers vary, and the alternative is
    // nearest-neighbour aliasing on a photograph.
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY);
    });

    if (!blob) return { file, resized: false };

    /*
      And only if it actually helped.

      A small, heavily-compressed original can come out of a JPEG re-encode
      LARGER than it went in. Uploading the bigger one would make this a
      pessimisation that also threw away the source format.
    */
    if (blob.size >= file.size) return { file, resized: false };

    const renamed = file.name.replace(/\.[^.]+$/, "") || "photo";
    return {
      file: new File([blob], `${renamed}.jpg`, { type: "image/jpeg" }),
      resized: true,
      from: file.size,
      to: blob.size,
    };
  } finally {
    // Bitmaps hold decoded pixels — several megabytes for a phone photograph —
    // and a phone taking a round of pictures will notice if they are not freed.
    bitmap.close();
  }
}
