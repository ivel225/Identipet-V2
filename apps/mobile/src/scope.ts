import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Whose data this is, and against which server.
 *
 * Everything the phone keeps for offline work — saved register copies, unsent
 * captures, scan logs, sync timings — belongs to ONE staff account on ONE
 * deployment. A shared field phone moves between officers, and a phone pointed
 * at a test server one day and the pilot server the next must not mix them.
 * Every store below is keyed by `scopeId`, so a second person signing in reads
 * a different (and, for them, empty) set of keys under a different encryption
 * key.
 *
 * ## The session generation
 *
 * Every change of who is signed in, or where, moves `generation` BEFORE any
 * storage or UI state is touched. Anything asynchronous that was started under
 * an earlier generation — a token refresh, a list read, a drain — checks
 * `isCurrentGeneration` before it writes, and drops its result if the answer is
 * no. That is what stops a refresh that left for officer A from landing after
 * officer B signed in and putting A back.
 *
 * ## The offline authorization window
 *
 * Offline, the phone cannot ask whether this person is still allowed in. It
 * trusts its last answer for at most seven days (`OFFLINE_ACCESS_MS`) from the
 * last successful ONLINE authorization check — a sign-in, a token refresh, or a
 * request the server accepted with this person's credential. Inside that window
 * saved copies stay readable even after the access token has expired; uploads
 * still need a valid credential. After it, saved copies are withheld until the
 * phone reaches the server again.
 */

export interface StaffScope {
  profileId: string;
  /** The server's origin, normalised. */
  deployment: string;
}

/** Seven days, the same as the saved-copy expiry it sits beside. */
export const OFFLINE_ACCESS_MS = 7 * 24 * 60 * 60 * 1000;

/** `https://Example.org:443/` and `https://example.org` are one deployment. */
export function normaliseDeployment(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  try {
    const url = new URL(trimmed);
    const port =
      (url.protocol === "https:" && url.port === "443") ||
      (url.protocol === "http:" && url.port === "80")
        ? ""
        : url.port;
    const path = url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.hostname.toLowerCase()}${port ? `:${port}` : ""}${path}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

export function scopeFor(profileId: string, baseUrl: string): StaffScope {
  return { profileId, deployment: normaliseDeployment(baseUrl) };
}

export function sameScope(a: StaffScope | null | undefined, b: StaffScope | null | undefined) {
  return Boolean(a && b && a.profileId === b.profileId && a.deployment === b.deployment);
}

/**
 * A stable storage name for a scope. Two FNV-1a passes, 64 bits of hex.
 *
 * Not a secret and not a security boundary — the encryption key per scope is —
 * just a key name that does not spell out an account id in app storage.
 */
export function scopeId(scope: StaffScope): string {
  const text = `${scope.deployment}\n${scope.profileId}`;
  const pass = (seed: number) => {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  };
  return `${pass(0x811c9dc5)}${pass(0x050c5d1f)}`;
}

// ---------------------------------------------------------------------------
// Active scope and generation
// ---------------------------------------------------------------------------

let active: StaffScope | null = null;
let generation = 0;

/** The current generation. Capture it before async work; compare after. */
export function currentGeneration(): number {
  return generation;
}

export function isCurrentGeneration(captured: number): boolean {
  return captured === generation;
}

/**
 * Moves the generation. Called first on sign-in, sign-out, a refresh that
 * ended the session, and a change of server — before anything else.
 */
export function advanceGeneration(): number {
  generation += 1;
  return generation;
}

export function setActiveScope(scope: StaffScope | null): void {
  if (!sameScope(active, scope)) advanceGeneration();
  active = scope;
}

export function activeScope(): StaffScope | null {
  return active;
}

// ---------------------------------------------------------------------------
// Offline authorization window
// ---------------------------------------------------------------------------

const AUTHORIZED_KEY = "identipet.scope.authorized.v1";

/** Persisted as `{ [scopeId]: epochMs }`. Timestamps only, no identities. */
async function readAuthorized(): Promise<Record<string, number>> {
  try {
    const raw = await AsyncStorage.getItem(AUTHORIZED_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** A successful online authorization check for this scope, at `at`. */
export async function noteAuthorized(scope: StaffScope, at = Date.now()): Promise<void> {
  try {
    const all = await readAuthorized();
    const id = scopeId(scope);
    if ((all[id] ?? 0) >= at) return;
    all[id] = at;
    await AsyncStorage.setItem(AUTHORIZED_KEY, JSON.stringify(all));
  } catch {
    // A missed note shortens the window; it never lengthens it.
  }
}

export async function forgetAuthorized(scope: StaffScope): Promise<void> {
  try {
    const all = await readAuthorized();
    delete all[scopeId(scope)];
    await AsyncStorage.setItem(AUTHORIZED_KEY, JSON.stringify(all));
  } catch {
    // Nothing to do.
  }
}

export type OfflineAccess =
  | { allowed: true; authorizedAt: number; deadline: number }
  | { allowed: false; reason: "never_authorized" | "window_expired"; deadline: number | null };

/** Whether saved copies may be shown for this scope right now. */
export async function offlineAccess(scope: StaffScope, now = Date.now()): Promise<OfflineAccess> {
  const at = (await readAuthorized())[scopeId(scope)];
  return offlineAccessFrom(at, now);
}

export function offlineAccessFrom(authorizedAt: number | undefined, now: number): OfflineAccess {
  if (typeof authorizedAt !== "number" || !Number.isFinite(authorizedAt)) {
    return { allowed: false, reason: "never_authorized", deadline: null };
  }
  const deadline = authorizedAt + OFFLINE_ACCESS_MS;
  // A clock set back before the check is treated as no evidence, not as fresh.
  if (now < authorizedAt - 5 * 60_000) {
    return { allowed: false, reason: "window_expired", deadline };
  }
  return now < deadline
    ? { allowed: true, authorizedAt, deadline }
    : { allowed: false, reason: "window_expired", deadline };
}
