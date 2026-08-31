import {
  DEV_ROLE_HEADER,
  SCAN_RESOLVE_PATH,
  parseTagPayload,
  toTagPayload,
  type ScanResolution,
  type UserRole,
} from "@identipet/domain";

/**
 * Client for the web app's HTTP API.
 *
 * The base URL is configurable at runtime rather than baked in, because a
 * physical phone cannot reach the laptop on `localhost` — it needs the
 * machine's LAN address, which changes between networks. Hard-coding it is the
 * single most common reason "it works in the simulator but not on my phone".
 */

export const DEFAULT_API_URL = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";

export type ScanRequestOutcome =
  | { kind: "resolved"; resolution: ScanResolution }
  /** The device could not reach the server at all — distinct from "unknown tag". */
  | { kind: "offline"; message: string }
  /** The server answered, but not with a resolution. */
  | { kind: "server_error"; status: number; message: string };

export async function resolveTag(
  input: string,
  options: { baseUrl: string; role: UserRole; timeoutMs?: number },
): Promise<ScanRequestOutcome> {
  const payload = toTagPayload(input);

  // Reject locally-invalid payloads before spending a round trip. The server
  // re-validates regardless — this is a courtesy, not a control, and it means
  // a malformed tag still reports instantly with no signal.
  const parsed = parseTagPayload(payload);
  if (!parsed.ok) {
    return { kind: "resolved", resolution: { result: "malformed", detail: parsed.detail } };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${SCAN_RESOLVE_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Development stand-in for a session. Removed when real auth lands.
        [DEV_ROLE_HEADER]: options.role,
      },
      body: JSON.stringify({ payload }),
      signal: controller.signal,
    });

    // 403 carries a real resolution body ("unauthorized"), so it is parsed
    // rather than treated as a transport failure.
    if (!response.ok && response.status !== 403) {
      let message = `The server responded with ${response.status}.`;
      try {
        const body = (await response.json()) as { message?: string };
        if (body?.message) message = body.message;
      } catch {
        // Non-JSON error body; keep the generic message.
      }
      return { kind: "server_error", status: response.status, message };
    }

    const resolution = (await response.json()) as ScanResolution;
    return { kind: "resolved", resolution };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      kind: "offline",
      message: aborted
        ? "The server did not respond in time. Check you are on the same network."
        : "Could not reach the server. Check the address and that you are on the same Wi-Fi.",
    };
  } finally {
    clearTimeout(timeout);
  }
}
