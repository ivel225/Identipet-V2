import "server-only";

/**
 * Read a request body, stopping the moment it passes `limit`.
 *
 * `request.arrayBuffer()` buffers whatever arrives before anything can measure
 * it, so the only thing standing in front of it on the photo endpoint was a
 * `Content-Length` check — and that header is supplied by the caller. A chunked
 * upload carries no `Content-Length` at all, so the declared size was 0, the
 * early exit passed, and the whole body went into memory before `sanitiseImage`
 * got as far as saying it was too big. The real limit was therefore enforced
 * only against callers who announced their size honestly.
 *
 * The photo endpoint is what made that worth fixing rather than noting: it
 * takes the largest bodies in the system, it holds them entirely in memory, and
 * it is the only staff-facing write with no rate limit in front of it. The
 * threat model is the one the limiters were written for — a lost or compromised
 * phone carrying a valid session, not an anonymous stranger, since an
 * unauthenticated caller is refused long before this runs.
 *
 * Returns null when the body exceeds the limit, so the caller can answer 413
 * with the same sentence the header check gives. Reading stops there; the
 * remaining bytes are never accumulated.
 *
 * A null body is an empty one rather than an error. A POST with no body at all
 * is a malformed upload, and the caller's own validation says so far more
 * usefully than a read failure would.
 */
export async function readBounded(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > limit) {
        /*
          Cancelled rather than drained. Reading the rest to be polite is
          exactly the work being refused, and it is the caller who chose to
          send it.
        */
        await reader.cancel();
        return null;
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}
