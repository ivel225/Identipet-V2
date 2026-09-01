/**
 * Image validation and metadata stripping.
 *
 * A pet photo taken at the household carries the household's GPS coordinates
 * in its EXIF, written there by the phone without anyone choosing to. This
 * project treats exact location as its most sensitive field — revoked at the
 * column level, gated behind a capability or an earned scan, kept out of the
 * audit trail. Storing a photo with its EXIF intact hands the same coordinates
 * to anyone allowed to see the picture, which is a much weaker bar. It would
 * route round every one of those controls at once.
 *
 * So metadata is stripped before the bytes are stored, not on the way out. A
 * file on disk that still contains the coordinates is one misconfigured route
 * away from being served.
 *
 * The type is decided by the file's own leading bytes, never by the
 * Content-Type header or the filename — both are supplied by the caller and
 * neither survives contact with someone uploading a renamed file.
 *
 * This is deliberately not a general image library. It understands exactly two
 * formats and rejects everything else, because a format it cannot parse is a
 * format whose metadata it cannot promise to have removed.
 */

export type ImageFormat = "jpeg" | "png";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export type SanitiseResult =
  | { ok: true; format: ImageFormat; bytes: Uint8Array; strippedSegments: number }
  | { ok: false; reason: string };

/** Identify by leading bytes. Filenames and Content-Type are caller-supplied. */
export function detectFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && PNG.every((b, i) => bytes[i] === b)) return "png";
  return null;
}

/**
 * JPEG: drop every APP segment and every comment.
 *
 * EXIF lives in APP1, but GPS also turns up in APP0 (JFIF extensions), APP13
 * (Photoshop IRB), and XMP — which is itself APP1 under a different namespace.
 * Rather than enumerate the ones known to carry coordinates today, drop all of
 * APP0–APP15 and COM. None of them is needed to display the image, and an
 * allowlist would silently start leaking the first time a phone vendor put
 * location somewhere new.
 *
 * Everything from the start-of-scan marker onwards is entropy-coded image data
 * with no segment structure, so it is copied verbatim.
 */
function stripJpeg(bytes: Uint8Array): SanitiseResult {
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  let stripped = 0;

  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return { ok: false, reason: "Malformed JPEG: expected a marker." };

    // Fill bytes: a marker may be padded with any number of 0xFF.
    let j = i;
    while (j < bytes.length && bytes[j] === 0xff) j += 1;
    if (j >= bytes.length) return { ok: false, reason: "Malformed JPEG: truncated marker." };

    const marker = bytes[j]!;
    const segmentStart = j + 1;

    // Start of scan: the rest is compressed image data, copied as-is.
    if (marker === 0xda) {
      out.push(0xff, marker);
      for (let k = segmentStart; k < bytes.length; k += 1) out.push(bytes[k]!);
      return { ok: true, format: "jpeg", bytes: Uint8Array.from(out), strippedSegments: stripped };
    }

    // Standalone markers carry no length.
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      out.push(0xff, marker);
      i = segmentStart;
      continue;
    }

    if (segmentStart + 1 >= bytes.length) {
      return { ok: false, reason: "Malformed JPEG: truncated segment length." };
    }

    const length = (bytes[segmentStart]! << 8) | bytes[segmentStart + 1]!;
    if (length < 2 || segmentStart + length > bytes.length) {
      return { ok: false, reason: "Malformed JPEG: segment runs past the end of the file." };
    }

    const isApp = marker >= 0xe0 && marker <= 0xef;
    const isComment = marker === 0xfe;

    if (isApp || isComment) {
      stripped += 1;
    } else {
      out.push(0xff, marker);
      for (let k = segmentStart; k < segmentStart + length; k += 1) out.push(bytes[k]!);
    }

    i = segmentStart + length;
  }

  // No start-of-scan reached. Rather than store something we did not fully
  // understand, refuse it.
  return { ok: false, reason: "Malformed JPEG: no image data found." };
}

/** The PNG chunks that are required to render. Everything else is dropped. */
const PNG_KEEP = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "gAMA",
  "cHRM",
  "sRGB",
  "acTL",
  "fcTL",
  "fdAT",
]);

/**
 * PNG: keep only the chunks needed to render.
 *
 * An allowlist is safe here in a way it is not for JPEG, because PNG chunk
 * names are self-describing and anything unrecognised is by definition not
 * needed to draw the image. eXIf, tEXt, iTXt and zTXt all carry metadata and
 * all go.
 */
function stripPng(bytes: Uint8Array): SanitiseResult {
  const out: number[] = [];
  for (let i = 0; i < 8; i += 1) out.push(bytes[i]!);

  let i = 8;
  let stripped = 0;
  let sawEnd = false;

  while (i + 8 <= bytes.length) {
    const length = (bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (length < 0) return { ok: false, reason: "Malformed PNG: negative chunk length." };

    const type = String.fromCharCode(bytes[i + 4]!, bytes[i + 5]!, bytes[i + 6]!, bytes[i + 7]!);
    const total = 12 + length; // length + type + data + crc
    if (i + total > bytes.length) {
      return { ok: false, reason: "Malformed PNG: chunk runs past the end of the file." };
    }

    if (PNG_KEEP.has(type)) {
      for (let k = i; k < i + total; k += 1) out.push(bytes[k]!);
    } else {
      stripped += 1;
    }

    if (type === "IEND") {
      sawEnd = true;
      i += total;
      break;
    }
    i += total;
  }

  if (!sawEnd) return { ok: false, reason: "Malformed PNG: no end-of-image chunk." };
  return { ok: true, format: "png", bytes: Uint8Array.from(out), strippedSegments: stripped };
}

/**
 * Validate and strip, or refuse with a reason.
 *
 * Refusal is the default for anything not understood. A format this cannot
 * parse is a format whose metadata it cannot promise to have removed, and
 * storing it anyway would make the guarantee a lie for exactly the files most
 * likely to be unusual.
 */
export function sanitiseImage(bytes: Uint8Array): SanitiseResult {
  if (bytes.length === 0) return { ok: false, reason: "That file is empty." };

  if (bytes.length > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      reason: `Images must be ${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))} MB or smaller.`,
    };
  }

  const format = detectFormat(bytes);
  if (!format) {
    return {
      ok: false,
      reason: "Only JPEG and PNG photographs are accepted. Check the file is a photo.",
    };
  }

  return format === "jpeg" ? stripJpeg(bytes) : stripPng(bytes);
}
