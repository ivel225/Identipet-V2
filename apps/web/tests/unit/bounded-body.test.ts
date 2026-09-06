import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { readBounded } = await import("@/lib/http/bounded-body");

/**
 * Reading a body without trusting the caller's word for how big it is.
 *
 * The photo endpoint refused an oversized upload by checking `Content-Length`
 * and then called `request.arrayBuffer()`. That header is supplied by the
 * caller, and a chunked upload carries none at all — so the declared size was
 * 0, the check passed, and the entire body was buffered into memory before
 * `sanitiseImage` got as far as saying it was too big. The limit was enforced
 * only against callers who announced their size honestly.
 *
 * It is the largest body in the system, held whole in memory, on the only
 * staff-facing write with no rate limit in front of it.
 */

/** A body delivered in pieces, as a chunked upload arrives. */
function streamOf(...chunks: number[]): ReadableStream<Uint8Array> {
  const parts = chunks.map((n) => new Uint8Array(n).fill(7));
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < parts.length) controller.enqueue(parts[i++]!);
      else controller.close();
    },
  });
}

describe("reading a bounded body", () => {
  it("returns the bytes when it fits", async () => {
    const read = await readBounded(streamOf(10, 10, 10), 100);

    expect(read).not.toBe(null);
    expect(read!.byteLength).toBe(30);
  });

  it("joins the chunks in order rather than keeping the first", async () => {
    // A reader that returned only the first chunk would satisfy a size
    // assertion and corrupt every multi-chunk upload.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
        controller.close();
      },
    });

    expect([...(await readBounded(stream, 100))!]).toEqual([1, 2, 3, 4]);
  });

  it("refuses a body that passes the limit, however it was announced", async () => {
    /*
      The defect. No Content-Length is involved here at all: the size is
      discovered from the bytes as they arrive, which is the only number a
      caller cannot choose.
    */
    expect(await readBounded(streamOf(60, 60), 100)).toBe(null);
  });

  it("stops reading rather than draining the rest", async () => {
    /*
      Reading on to be polite is exactly the work being refused. This counts
      pulls: a reader that consumed the whole stream before answering would
      hand an attacker the memory the limit exists to protect.
    */
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        /*
          A long stream, not an endless one. An endless one is the truer
          picture of the attack, and it makes a BROKEN guard hang instead of
          fail — a test that times out tells whoever is reading CI far less
          than one that says which assertion went wrong, and it does it
          slowly.
        */
        if (pulls > 50) controller.close();
        else controller.enqueue(new Uint8Array(200));
      },
    });

    expect(await readBounded(stream, 100)).toBe(null);
    expect(pulls, "the whole stream was consumed before refusing it").toBeLessThanOrEqual(2);
  });

  it("allows a body exactly on the limit", async () => {
    // Off by one here refuses a legitimate photograph at precisely the
    // documented maximum, which reads to staff as the register being broken.
    expect((await readBounded(streamOf(100), 100))!.byteLength).toBe(100);
  });

  it("treats an absent body as empty, not as a failure", async () => {
    // A POST with no body is a malformed upload, and the caller's own
    // validation says so far more usefully than a read error would.
    expect((await readBounded(null, 100))!.byteLength).toBe(0);
  });
});
