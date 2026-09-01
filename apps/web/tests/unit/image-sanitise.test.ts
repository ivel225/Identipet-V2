import { describe, expect, it } from "vitest";
import {
  detectFormat,
  MAX_IMAGE_BYTES,
  sanitiseImage,
  type SanitiseResult,
} from "@identipet/domain";

/**
 * The property these tests exist for: a stored photo must not carry the
 * household's coordinates.
 *
 * A phone writes GPS into EXIF without anyone choosing to. This project revokes
 * exact location at the column level, gates it behind a capability or an earned
 * scan, and keeps it out of the audit trail — and all of that is undone if the
 * pet photo taken at the door still has the coordinates inside it.
 *
 * So the assertions below are mostly about ABSENCE in the output bytes, which
 * is the only form of the guarantee that means anything.
 */

// ---------------------------------------------------------------------------
// Builders. Real files, assembled byte by byte, so the parser is exercised
// rather than a convenient fake.
// ---------------------------------------------------------------------------

function seg(marker: number, body: number[]): number[] {
  const length = body.length + 2;
  return [0xff, marker, (length >> 8) & 0xff, length & 0xff, ...body];
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

/** A JPEG with an EXIF APP1 segment containing a recognisable GPS marker. */
function jpegWithExif(secret = "GPS-14.5995-120.9842"): Uint8Array {
  return Uint8Array.from([
    0xff,
    0xd8, // SOI
    ...seg(0xe0, ascii("JFIF\0")), // APP0
    ...seg(0xe1, [...ascii("Exif\0\0"), ...ascii(secret)]), // APP1 / EXIF
    ...seg(0xfe, ascii("a comment")), // COM
    ...seg(0xdb, [0x00, 0x01, 0x02]), // DQT — must survive
    ...seg(0xc0, [0x08, 0x00, 0x10, 0x00, 0x10, 0x01]), // SOF0 — must survive
    0xff,
    0xda,
    0x00,
    0x08,
    0x01,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00, // SOS
    0xaa,
    0xbb,
    0xcc, // entropy-coded data
    0xff,
    0xd9, // EOI
  ]);
}

function pngChunk(type: string, data: number[]): number[] {
  const len = data.length;
  return [
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
    ...ascii(type),
    ...data,
    0,
    0,
    0,
    0, // CRC placeholder; not verified by the stripper
  ];
}

function pngWithMetadata(secret = "GPS-14.5995-120.9842"): Uint8Array {
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...pngChunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
    ...pngChunk("eXIf", ascii(secret)),
    ...pngChunk("tEXt", ascii(`Comment\0${secret}`)),
    ...pngChunk("IDAT", [0x78, 0x9c, 0x62, 0x00]),
    ...pngChunk("IEND", []),
  ]);
}

const bytesOf = (r: SanitiseResult) => (r.ok ? r.bytes : new Uint8Array());
const asText = (b: Uint8Array) => String.fromCharCode(...b);

// ---------------------------------------------------------------------------

describe("format is decided by the file, not by what the caller claims", () => {
  it("recognises JPEG and PNG by their leading bytes", () => {
    expect(detectFormat(jpegWithExif())).toBe("jpeg");
    expect(detectFormat(pngWithMetadata())).toBe("png");
  });

  it("refuses anything else, whatever it is named", () => {
    // A renamed script, a PDF, a GIF. The Content-Type header and the filename
    // are both supplied by whoever is uploading.
    for (const content of ["<?php system($_GET[0]); ?>", "%PDF-1.7", "GIF89a", "\0\0\0\0"]) {
      const result = sanitiseImage(Uint8Array.from(ascii(content)));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain("JPEG and PNG");
    }
  });

  it("refuses an empty file", () => {
    const result = sanitiseImage(new Uint8Array());
    expect(result.ok).toBe(false);
  });

  it("refuses a file over the size limit before parsing it", () => {
    const huge = new Uint8Array(MAX_IMAGE_BYTES + 1);
    huge[0] = 0xff;
    huge[1] = 0xd8;
    huge[2] = 0xff;

    const result = sanitiseImage(huge);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("MB or smaller");
  });
});

describe("JPEG: the coordinates do not survive", () => {
  it("removes EXIF entirely", () => {
    const result = sanitiseImage(jpegWithExif());
    expect(result.ok).toBe(true);

    const text = asText(bytesOf(result));
    // The whole point. If this ever fails, stored photos are leaking exact
    // household locations to anyone permitted to view a picture.
    expect(text).not.toContain("GPS-14.5995-120.9842");
    expect(text).not.toContain("Exif");
  });

  it("removes JFIF and comments too", () => {
    const text = asText(bytesOf(sanitiseImage(jpegWithExif())));
    // Not an EXIF-only allowlist: GPS has turned up in APP0, APP13 and XMP as
    // well, and enumerating today's offenders leaks on the next phone model.
    expect(text).not.toContain("JFIF");
    expect(text).not.toContain("a comment");
  });

  it("reports how many segments it removed", () => {
    const result = sanitiseImage(jpegWithExif());
    expect(result.ok && result.strippedSegments).toBe(3); // APP0, APP1, COM
  });

  it("keeps the segments needed to decode the image", () => {
    const result = sanitiseImage(jpegWithExif());
    expect(result.ok).toBe(true);

    const out = bytesOf(result);
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    // Quantisation table and frame header survive, or the file will not render.
    expect(hasMarker(out, 0xdb)).toBe(true);
    expect(hasMarker(out, 0xc0)).toBe(true);
    // Entropy-coded data is copied verbatim from SOS onward.
    expect([...out].slice(-5)).toEqual([0xaa, 0xbb, 0xcc, 0xff, 0xd9]);
  });

  it("is idempotent — a second pass finds nothing left to strip", () => {
    const once = sanitiseImage(jpegWithExif());
    expect(once.ok).toBe(true);
    const twice = sanitiseImage(bytesOf(once));
    expect(twice.ok && twice.strippedSegments).toBe(0);
  });

  it("refuses a truncated file rather than storing what it half-understood", () => {
    const full = jpegWithExif();
    for (const cut of [4, 10, 20]) {
      const result = sanitiseImage(full.slice(0, cut));
      expect(result.ok, `truncated at ${cut}`).toBe(false);
    }
  });

  it("refuses a segment whose declared length runs past the end", () => {
    const bad = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xf0, 0x00]);
    const result = sanitiseImage(bad);
    expect(result.ok).toBe(false);
  });
});

describe("PNG: the coordinates do not survive", () => {
  it("removes eXIf and text chunks", () => {
    const result = sanitiseImage(pngWithMetadata());
    expect(result.ok).toBe(true);

    const text = asText(bytesOf(result));
    expect(text).not.toContain("GPS-14.5995-120.9842");
    expect(text).not.toContain("eXIf");
    expect(text).not.toContain("tEXt");
  });

  it("keeps the chunks needed to render", () => {
    const text = asText(bytesOf(sanitiseImage(pngWithMetadata())));
    expect(text).toContain("IHDR");
    expect(text).toContain("IDAT");
    expect(text).toContain("IEND");
  });

  it("is idempotent", () => {
    const once = sanitiseImage(pngWithMetadata());
    const twice = sanitiseImage(bytesOf(once));
    expect(twice.ok && twice.strippedSegments).toBe(0);
  });

  it("refuses a file with no end-of-image chunk", () => {
    const truncated = pngWithMetadata();
    const result = sanitiseImage(truncated.slice(0, truncated.length - 12));
    expect(result.ok).toBe(false);
  });
});

function hasMarker(bytes: Uint8Array, marker: number): boolean {
  for (let i = 0; i + 1 < bytes.length; i += 1) {
    if (bytes[i] === 0xff && bytes[i + 1] === marker) return true;
  }
  return false;
}
