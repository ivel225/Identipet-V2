import * as SecureStore from "expo-secure-store";
import { AUTH_TOKEN_PATH, type Capability, type DeviceSession } from "@identipet/domain";

/**
 * The signed-in staff member, on the device.
 *
 * ## Why the token is not in AsyncStorage
 *
 * `expo-secure-store` puts it in the iOS Keychain and the Android Keystore,
 * where the operating system protects it. AsyncStorage is an unencrypted file
 * in the app's sandbox — fine for a colour-scheme preference, wrong for a
 * credential that opens the household register. A field phone is shared,
 * carried, and occasionally lost, which is the whole reason this distinction
 * matters here more than it would in an office.
 *
 * ## Why the device holds a token rather than a password
 *
 * A password would have to be re-sent on every request or kept somewhere in
 * order not to be. The token is short-lived, refreshable, and revocable by
 * deactivating the account — which takes effect on the next request, because
 * the server re-reads the profile every time rather than trusting the JWT.
 */

const ACCESS_KEY = "identipet.session";

/**
 * Refresh this long before expiry.
 *
 * A token that expires mid-request fails a scan somebody is performing at a
 * doorstep. Sixty seconds is enough slack for a slow municipal connection and
 * short enough that the session is not effectively extended.
 */
const REFRESH_MARGIN_MS = 60_000;

export type SignInOutcome =
  | { kind: "signed_in"; session: DeviceSession }
  /** The server answered and refused. The message is safe to show. */
  | { kind: "refused"; message: string }
  /** The server could not be reached at all — distinct from a refusal. */
  | { kind: "offline"; message: string };

/**
 * Whether a value is a session this app can actually use.
 *
 * Applied to what the SERVER sends as well as to what the store returns. The
 * server is trusted, but "trusted" is not "guaranteed to be the version this
 * build expects" — a phone in the field can be a release behind the server it
 * talks to, and a response missing a field this build requires would be stored
 * and then fail every request, looking exactly like the register being down.
 *
 * Checking on the way IN means that failure surfaces at sign-in, where there
 * is somebody watching and a message to show them.
 */
export function isUsableSession(value: unknown): value is DeviceSession {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Partial<DeviceSession>;

  return (
    typeof s.accessToken === "string" &&
    s.accessToken.length > 0 &&
    typeof s.refreshToken === "string" &&
    s.refreshToken.length > 0 &&
    typeof s.expiresAt === "number" &&
    Number.isFinite(s.expiresAt) &&
    typeof s.profileId === "string" &&
    typeof s.displayName === "string" &&
    typeof s.role === "string" &&
    Array.isArray(s.capabilities) &&
    s.capabilities.every((c) => typeof c === "string")
  );
}

async function write(session: DeviceSession | null): Promise<void> {
  try {
    if (session === null) await SecureStore.deleteItemAsync(ACCESS_KEY);
    else await SecureStore.setItemAsync(ACCESS_KEY, JSON.stringify(session));
  } catch {
    /*
      A device with no secure hardware, or a keystore that refuses.

      The session still works for this run — it is held in memory by the
      provider above — it simply will not survive a restart. Refusing to sign
      somebody in because their phone cannot remember them would be the worse
      outcome at a doorstep.
    */
  }
}

export async function loadSession(): Promise<DeviceSession | null> {
  try {
    const raw = await SecureStore.getItemAsync(ACCESS_KEY);
    if (!raw) return null;

    const parsed: unknown = JSON.parse(raw);

    /*
      A half-session is worse than none: it would look signed in and fail every
      request, with no way back short of reinstalling. Discarded rather than
      repaired, because there is nothing here to repair it from.
    */
    if (!isUsableSession(parsed)) {
      await write(null);
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, "")}${AUTH_TOKEN_PATH}`;
}

async function post(baseUrl: string, body: unknown, timeoutMs = 12_000): Promise<SignInOutcome> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint(baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      let message = "Sign-in failed. Try again.";
      try {
        const problem = (await response.json()) as { message?: string };
        if (problem?.message) message = problem.message;
      } catch {
        // Non-JSON error body; the generic message stands.
      }
      return { kind: "refused", message };
    }

    const session: unknown = await response.json();

    /*
      Checked before it is stored, not only when it is read back.

      Storing whatever a 200 carried would mean a response from a server this
      build does not understand becomes a session that fails every subsequent
      request — and the person sees it at a doorstep rather than here, where
      they are already looking at a sign-in form.
    */
    if (!isUsableSession(session)) {
      return {
        kind: "refused",
        message: "The server sent a session this app could not read. It may need updating.",
      };
    }

    await write(session);
    return { kind: "signed_in", session };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      kind: "offline",
      message: aborted
        ? "The server did not answer in time. Check the address and the network."
        : "Could not reach the server. Check the address and the network.",
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function signIn(
  baseUrl: string,
  email: string,
  password: string,
): Promise<SignInOutcome> {
  return post(baseUrl, { grant: "password", email, password });
}

/**
 * Trade a refresh token for a live one.
 *
 * A failure here CLEARS the stored session rather than keeping it. A refresh
 * token the server will not honour is not going to start working, and leaving
 * it in place means every subsequent request fails while the app still claims
 * somebody is signed in.
 */
export async function refresh(baseUrl: string, refreshToken: string): Promise<SignInOutcome> {
  const outcome = await post(baseUrl, { grant: "refresh", refreshToken });
  if (outcome.kind === "refused") await write(null);
  return outcome;
}

export async function signOut(): Promise<void> {
  await write(null);
}

/** Whether a session needs refreshing before it is used for a request. */
export function isStale(session: DeviceSession, now = Date.now()): boolean {
  return session.expiresAt - REFRESH_MARGIN_MS <= now;
}

/**
 * Whether this session may do something.
 *
 * Reads the capabilities the SERVER computed and sent, rather than deriving
 * them from the role here. Deriving would put a second copy of the permission
 * matrix in this app — the thing `@identipet/domain` exists to prevent — and
 * would still be wrong, because per-person exceptions live in the database
 * where a device cannot see them.
 *
 * It decides what to OFFER, never what is allowed. Every endpoint resolves the
 * caller from the token and checks again, because a device can put whatever it
 * likes in its own storage.
 */
export function sessionCan(session: DeviceSession | null, capability: Capability): boolean {
  return session?.capabilities.includes(capability) ?? false;
}
