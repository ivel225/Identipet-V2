import {
  DEV_ROLE_HEADER,
  PETS_SEARCH_PATH,
  SCAN_RESOLVE_PATH,
  TAGS_ISSUE_PATH,
  parseTagPayload,
  toTagPayload,
  type DeviceTagIssued,
  type DeviceTaggablePet,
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

/**
 * What a 401 says to the person holding the phone.
 *
 * One sentence, shared by every endpoint here, because a lapsed session is the
 * same event whichever screen noticed it and the remedy is the same too. The
 * server's own phrase for it is "No session." — correct for a log, useless at
 * a doorstep, and actively misleading when a screen puts it under a heading
 * about the server being broken.
 */
const SIGNED_OUT = "This phone is no longer signed in. Sign in again on the Settings tab.";

export type ScanRequestOutcome =
  | { kind: "resolved"; resolution: ScanResolution }
  /** The device could not reach the server at all — distinct from "unknown tag". */
  | { kind: "offline"; message: string }
  /**
   * The session is gone: revoked, expired beyond refreshing, or the account
   * deactivated mid-shift. Separate from `server_error` because it is neither
   * the server's fault nor a fault at all — it is an ordinary state with an
   * obvious remedy, and it was found reporting itself as "Server error: No
   * session." to somebody standing at a doorstep. That sentence sends a field
   * officer looking for an outage instead of to the Settings tab.
   */
  | { kind: "signed_out"; message: string }
  /** The server answered, but not with a resolution. */
  | { kind: "server_error"; status: number; message: string };

/**
 * How a request identifies itself.
 *
 * `accessToken` is the real credential and takes precedence. `role` is the
 * development stand-in, which the server accepts ONLY while it runs on fixture
 * data — `viewerFromDevHeader` is gated on the same flag that turns the fake
 * session off. So a build pointed at a real database and not signed in is
 * simply nobody, which is the correct answer rather than a silent downgrade.
 */
export interface RequestIdentity {
  baseUrl: string;
  accessToken?: string | null;
  role: UserRole;
  timeoutMs?: number;
}

/** Authorization when there is a token, the dev role header otherwise. */
export function identityHeaders(identity: RequestIdentity): Record<string, string> {
  return identity.accessToken
    ? { Authorization: `Bearer ${identity.accessToken}` }
    : { [DEV_ROLE_HEADER]: identity.role };
}

export async function resolveTag(
  input: string,
  options: RequestIdentity,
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
        ...identityHeaders(options),
      },
      body: JSON.stringify({ payload }),
      signal: controller.signal,
    });

    /*
      401 means this device is no longer signed in — the session was revoked,
      the refresh was refused, or the account was deactivated during the shift.
      Reported as its own outcome rather than as a server error, because the
      server's own words for it ("No session.") reached the scan screen under a
      "Server error" heading, which tells somebody at a doorstep that the
      register is down when in fact they simply need to sign in again.
    */
    if (response.status === 401) {
      return { kind: "signed_out", message: SIGNED_OUT };
    }

    /*
      Two non-2xx statuses carry a real resolution body and must be parsed
      rather than treated as a transport failure.

        * 403 — `{ result: "unauthorized" }`.
        * 429 — `{ result: "rate_limited", retryAfterSeconds }`.

      The 429 case was reaching the scan screen as "Server error — The server
      responded with 429." while `ScanScreen` carried a purpose-built
      `case "rate_limited"` rendering "Wait N seconds and try again" that
      nothing could ever reach. So the one outcome the sliding-window limiter
      was added to make producible was, on this device, unreachable — and it
      told somebody at a doorstep the register was down, for a self-inflicted
      condition that resolves itself and arrives with a `Retry-After` saying
      exactly when.

      HANDOFF records `rate_limited` having been "modelled in five places and
      producible by nothing". This was the mirror image: produced by the
      server and unreachable in the client.
    */
    if (!response.ok && response.status !== 403 && response.status !== 429) {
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

/**
 * Find a pet to assign a blank tag to.
 *
 * Requires `manage_tags`, checked by the server. This returns owner names, so
 * it is the register's front door rather than an innocuous lookup — field
 * personnel have a different one, which is scanning a collar and getting a
 * single animal with no contact details.
 */
export async function searchPets(
  query: string,
  options: RequestIdentity,
): Promise<
  | { kind: "results"; pets: DeviceTaggablePet[] }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    const url = `${options.baseUrl.replace(/\/$/, "")}${PETS_SEARCH_PATH}?q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      headers: identityHeaders(options),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        kind: "refused",
        message: await problemMessage(response, "That search was refused."),
      };
    }

    const body = (await response.json()) as { results: DeviceTaggablePet[] };
    return { kind: "results", pets: body.results ?? [] };
  } catch {
    return { kind: "offline", message: "Could not reach the server." };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Issue a tag for a pet.
 *
 * The response carries the ONLY copy of the plaintext payload. It is not
 * stored anywhere on the device and cannot be fetched again — if it is lost
 * between here and the tag, the tag must be deactivated and another issued.
 */
export async function issueTagForPet(
  petId: string,
  options: RequestIdentity,
): Promise<
  | { kind: "issued"; issued: DeviceTagIssued }
  | { kind: "refused"; message: string }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);

  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${TAGS_ISSUE_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify({ petId }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        kind: "refused",
        message: await problemMessage(response, "That tag could not be issued."),
      };
    }

    return { kind: "issued", issued: (await response.json()) as DeviceTagIssued };
  } catch {
    return { kind: "offline", message: "Could not reach the server." };
  } finally {
    clearTimeout(timeout);
  }
}

/** The server's own message when it sent one, else a caller-supplied fallback. */
async function problemMessage(response: Response, fallback: string): Promise<string> {
  /*
    A lapsed session gets the shared sentence rather than the server's.

    `searchPets` and `issueTagForPet` both surface whatever the server said, so
    without this a revoked session reads as "That search was refused: No
    session." — which describes neither what happened nor what to do about it.
    Checked before the body is read, because the status is the reliable part:
    every 401 from these endpoints means the same thing regardless of wording.
  */
  if (response.status === 401) return SIGNED_OUT;

  try {
    const body = (await response.json()) as { message?: string };
    return body?.message ?? fallback;
  } catch {
    return fallback;
  }
}
