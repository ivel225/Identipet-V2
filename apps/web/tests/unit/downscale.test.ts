import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { downscaleForUpload, MAX_STORED_EDGE } from "@/lib/photos/downscale";

/**
 * Shrinking a photograph before it is uploaded.
 *
 * What is worth covering here is not the resizing — a browser's canvas does
 * that and testing it would be testing the browser. It is every path where
 * this must hand back the ORIGINAL file, because each of them is a way for an
 * optimisation to become a lost photograph:
 *
 *   * a browser without `createImageBitmap`;
 *   * a file the decoder rejects;
 *   * a canvas the platform will not give a context for;
 *   * a `toBlob` that produces nothing;
 *   * an image already small enough, where a needless JPEG round trip costs
 *     quality for nothing;
 *   * and a re-encode that came out BIGGER, which happens to a small,
 *     heavily-compressed original and would make this a pessimisation that
 *     also threw away the source format.
 *
 * These run in jsdom, which has no image decoder — so the browser side is
 * stubbed. That is the point: the branches being checked are the ones that fire
 * when the browser will not cooperate, and jsdom is a browser that will not
 * cooperate.
 */

const original = new File([new Uint8Array(4096)], "dog.jpg", { type: "image/jpeg" });

/** A stand-in for a decoded image of the given size. */
function bitmap(width: number, height: number) {
  return { width, height, close: vi.fn() } as unknown as ImageBitmap;
}

/**
 * The 2d context calls this makes. jsdom's canvas has none of them.
 *
 * Stubbed rather than shimmed: what is being tested is the branching around
 * the drawing, not the drawing.
 */
function stubContext() {
  return {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    drawImage: vi.fn(),
  };
}

/** A canvas whose `toBlob` yields a blob of the given size, or nothing. */
function stubCanvas(blobSize: number | null, context: object | null = stubContext()) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => context,
    toBlob: (callback: (blob: Blob | null) => void) => {
      callback(blobSize === null ? null : new Blob([new Uint8Array(blobSize)]));
    },
  };
  vi.spyOn(document, "createElement").mockReturnValue(canvas as unknown as HTMLElement);
  return canvas;
}

beforeEach(() => {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => bitmap(4000, 3000)),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a photograph that can be shrunk", () => {
  it("is re-encoded as a smaller JPEG", async () => {
    stubCanvas(1024);

    const result = await downscaleForUpload(original);

    expect(result.resized).toBe(true);
    expect(result.file.type).toBe("image/jpeg");
    expect(result.file.size).toBe(1024);
    expect(result.from).toBe(original.size);
    expect(result.to).toBe(1024);
  });

  it("keeps the chosen name, with a .jpg extension", async () => {
    // The name reaches nothing that matters — the server reads the leading
    // bytes and ignores it — but a downloaded file called `blob` is unhelpful.
    stubCanvas(1024);
    const result = await downscaleForUpload(original);
    expect(result.file.name).toBe("dog.jpg");
  });

  it("scales the longest edge down to the stored limit", async () => {
    const canvas = stubCanvas(1024);
    await downscaleForUpload(original);

    // 4000×3000 → longest edge exactly at the limit, aspect ratio kept.
    expect(canvas.width).toBe(MAX_STORED_EDGE);
    expect(canvas.height).toBe(Math.round((MAX_STORED_EDGE * 3000) / 4000));
  });

  it("frees the decoded bitmap, which holds megabytes", async () => {
    const decoded = bitmap(4000, 3000);
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => decoded),
    );
    stubCanvas(1024);

    await downscaleForUpload(original);
    expect(decoded.close).toHaveBeenCalled();
  });
});

describe("a photograph that is left alone", () => {
  it("is returned untouched when it is already small enough", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => bitmap(800, 600)),
    );
    stubCanvas(1024);

    const result = await downscaleForUpload(original);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(original);
  });

  /**
   * A re-encode that grew is discarded.
   *
   * A small, heavily-compressed original can come out of a JPEG round trip
   * larger than it went in. Uploading that would make this a pessimisation
   * that also threw away the source format.
   */
  it("is returned untouched when the re-encode came out bigger", async () => {
    stubCanvas(original.size + 1);

    const result = await downscaleForUpload(original);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(original);
  });

  it("is returned untouched when the browser cannot decode images", async () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("createImageBitmap", undefined);

    const result = await downscaleForUpload(original);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(original);
  });

  it("is returned untouched when the decoder rejects the file", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new Error("not an image this decoder knows");
      }),
    );

    const result = await downscaleForUpload(original);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(original);
  });

  it("is returned untouched when the canvas gives no context", async () => {
    stubCanvas(1024, null);

    const result = await downscaleForUpload(original);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(original);
  });

  it("is returned untouched when toBlob produces nothing", async () => {
    stubCanvas(null);

    const result = await downscaleForUpload(original);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(original);
  });

  /**
   * Anything that is not a raster image this can decode is not touched — and
   * not refused either. What a file actually is, is the server's decision: it
   * reads the leading bytes and ignores the type the browser guessed.
   */
  it("is returned untouched for a file type it does not re-encode", async () => {
    const pdf = new File([new Uint8Array(16)], "notes.pdf", { type: "application/pdf" });

    const result = await downscaleForUpload(pdf);
    expect(result.resized).toBe(false);
    expect(result.file).toBe(pdf);
  });
});
