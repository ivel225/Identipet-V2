/**
 * Reject a browser request that crossed an origin boundary before it reaches a
 * cookie-authenticated mutation.
 *
 * The browser already withholds `SameSite=Lax` cookies from a cross-site POST,
 * and Next Server Actions independently compare Origin and Host. Route
 * Handlers do not receive that framework check, though, and several of ours
 * accept a browser's session cookie. This gives those handlers the same
 * defence without blocking bearer-token clients such as the field app.
 *
 * Non-browser clients normally omit both headers and are allowed through.
 * Browsers send `Sec-Fetch-Site` for fetches and `Origin` for unsafe CORS
 * requests, so a cross-site browser request is refused by either signal.
 */
export function rejectCrossSiteMutation(headers: Headers): Response | null {
  if (headers.get("sec-fetch-site") === "cross-site") {
    return Response.json(
      { error: "forbidden", message: "Cross-site requests are not allowed." },
      { status: 403 },
    );
  }

  const origin = headers.get("origin");
  if (!origin) return null;

  const expectedHost = headers.get("x-forwarded-host") ?? headers.get("host");
  if (!expectedHost) {
    return Response.json(
      { error: "forbidden", message: "Request origin could not be verified." },
      { status: 403 },
    );
  }

  try {
    if (new URL(origin).host !== expectedHost) {
      return Response.json(
        { error: "forbidden", message: "Cross-site requests are not allowed." },
        { status: 403 },
      );
    }
  } catch {
    return Response.json(
      { error: "forbidden", message: "Request origin could not be verified." },
      { status: 403 },
    );
  }

  return null;
}
