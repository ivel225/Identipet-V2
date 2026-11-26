import * as SecureStore from "expo-secure-store";
import {
  AUTH_TOKEN_PATH,
  can,
  type Capability,
  type DeviceSession,
  type UserRole,
} from "@identipet/domain";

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
  /**
   * The server answered and refused. The message is safe to show.
   *
   * `status` is carried because not every refusal means the same thing to the
   * stored session. A rejected credential is permanent; a rate limit or a
   * server fault is a bad moment. See `credentialWasRejected`.
   */
  | { kind: "refused"; message: string; status: number }
  /** The server could not be reached at all — distinct from a refusal. */
  | { kind: "offline"; message: string }
  /**
   * Who is signed in changed while this request was out. Its answer was
   * dropped unread: nothing was written, and the newer session stands.
   */
  | { kind: "superseded" };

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

/**
 * Whether the request's answer may still be applied.
 *
 * A sign-in or refresh can take seconds; in that time the person may sign out
 * or somebody else may sign in. The caller passes a check bound to the session
 * generation it started under, and nothing is written to secure storage once
 * that check says no. The check runs immediately before each write, with no
 * await between them, so a change cannot slip in between.
 */
export type StillCurrent = () => boolean;

const always: StillCurrent = () => true;

async function post(
  baseUrl: string,
  body: unknown,
  stillCurrent: StillCurrent = always,
  timeoutMs = 12_000,
): Promise<SignInOutcome> {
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
      return { kind: "refused", message, status: response.status };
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
        /*
          The server said 200 and sent something this build cannot use, so this
          is not the credential's fault and must not discard it. Reported as
          the status that actually arrived rather than as 401, so the one thing
          `credentialWasRejected` is asked never has to guess.
        */
        status: response.status,
      };
    }

    if (!stillCurrent()) return { kind: "superseded" };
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
  stillCurrent: StillCurrent = always,
): Promise<SignInOutcome> {
  return post(baseUrl, { grant: "password", email, password }, stillCurrent);
}

/**
 * Whether a refusal means the CREDENTIAL is dead, as opposed to a bad moment.
 *
 * Only 401 and 403 say anything about the token. Everything else the token
 * endpoint can answer with is about the server or the traffic:
 *
 *   * 429 — the rate limit. It exists to slow credential guessing, and
 *     `SlidingWindowRateLimiter` goes out of its way not to punish correct
 *     use, precisely so that "somebody signing in and out through a shift on a
 *     shared field phone" is not locked out at a doorstep. Treating it as a
 *     dead token undoes that in the worst way: not locked out for a minute,
 *     signed out for good.
 *   * 501 — this build has no accounts configured. A deployment problem.
 *   * 5xx — the server had a bad moment.
 *
 * A refresh token is not recoverable once discarded. The person is at
 * somebody's gate with a queue of captures, and the way back is a password
 * they may not have.
 */
function credentialWasRejected(status: number): boolean {
  return status === 401 || status === 403;
}

/**
 * Whether an outcome ENDS the session — for everyone who has to decide that.
 *
 * Exported because there are two places that act on it and they must not each
 * carry their own copy of the rule. The store clears the refresh token here;
 * `SessionProvider` clears the in-memory session and sends the person to the
 * sign-in screen. Those are the same decision.
 *
 * They drifted, and the drift was invisible: `refresh` was fixed to clear
 * storage only for a rejected credential, tests were written for it, and the
 * provider went on discarding the session on ANY refusal. So a 429 or a single
 * 500 left the refresh token safely on disk and signed the person out of the
 * app regardless — the stored session only comes back on a restart, and what
 * they see in the meantime is a password prompt at somebody's gate. The tests
 * passed throughout, because they asked the layer that was right.
 *
 * A `refused` carrying a 200 is possible and is deliberately NOT the end of a
 * session: that is the server answering with something this build cannot read,
 * which says nothing about the credential.
 */
export function endsTheSession(outcome: SignInOutcome): boolean {
  return outcome.kind === "refused" && credentialWasRejected(outcome.status);
}

/**
 * Trade a refresh token for a live one.
 *
 * A REJECTED credential clears the stored session, because a refresh token the
 * server will not honour is not going to start working and leaving it in place
 * means every request fails while the app still claims somebody is signed in.
 *
 * Anything else keeps it. This used to clear on any non-2xx, which meant a
 * rate limit or a single 500 deleted a field worker's session and their
 * refresh token with it — for a reason that had nothing to do with their
 * credential and would have fixed itself. Being offline already kept the
 * session, correctly; this is the same argument for the answers a reachable
 * server gives when it is not talking about the token.
 */
export async function refresh(
  baseUrl: string,
  refreshToken: string,
  stillCurrent: StillCurrent = always,
): Promise<SignInOutcome> {
  const outcome = await post(baseUrl, { grant: "refresh", refreshToken }, stillCurrent);
  if (endsTheSession(outcome)) {
    // A refusal for an earlier session says nothing about the current one.
    if (!stillCurrent()) return { kind: "superseded" };
    await write(null);
  }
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

/**
 * UI capability check for the active viewer.
 *
 * Uses the server-supplied `session.capabilities` when signed in so per-person
 * overrides are respected, and falls back to domain role defaults when no
 * session object is loaded (such as development role switching).
 */
export function viewerCan(
  session: DeviceSession | null,
  role: UserRole,
  capability: Capability,
): boolean {
  if (session) return sessionCan(session, capability);
  return can({ role, active: true }, capability);
}
