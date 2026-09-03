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

export type ScanRequestOutcome =
  | { kind: "resolved"; resolution: ScanResolution }
  /** The device could not reach the server at all — distinct from "unknown tag". */
  | { kind: "offline"; message: string }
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
  try {
    const body = (await response.json()) as { message?: string };
    return body?.message ?? fallback;
  } catch {
    return fallback;
  }
}
