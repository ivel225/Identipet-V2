/** Keep untrusted JSON bounded even when Content-Length is missing. */
export async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<{ kind: "ok"; data: unknown } | { kind: "too_large" | "invalid" }> {
  if (Number(request.headers.get("content-length")) > maxBytes) return { kind: "too_large" };
  const reader = request.body?.getReader();
  if (!reader) return { kind: "invalid" };

  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > maxBytes) {
        void reader.cancel().catch(() => undefined);
        return { kind: "too_large" };
      }
      text += decoder.decode(next.value, { stream: true });
    }
    return { kind: "ok", data: JSON.parse(text + decoder.decode()) as unknown };
  } catch {
    return { kind: "invalid" };
  } finally {
    reader.releaseLock();
  }
}
