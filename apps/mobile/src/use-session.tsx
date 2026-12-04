import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import * as SecureStore from "expo-secure-store";
import { wipeOtherScopesReadCopies, wipeReadCopies } from "./record-cache";
import { forgetStock } from "./stock-cache";
import type { ReactNode } from "react";
import {
  endsTheSession,
  isStale,
  loadSession,
  refresh as refreshSession,
  signIn as signInRequest,
  signOut as clearSession,
  type SignInOutcome,
} from "./auth";
import {
  advanceGeneration,
  currentGeneration,
  isCurrentGeneration,
  normaliseDeployment,
  noteAuthorized,
  scopeFor,
  setActiveScope,
  type StaffScope,
} from "./scope";
import { DEFAULT_API_URL } from "./api";
import type { DeviceSession } from "@identipet/domain";

/**
 * Who is signed in on this device, and to which server.
 *
 * ## Why the token is fetched rather than read
 *
 * `token()` is async and may refresh before answering. Handing callers the raw
 * access token would mean every request site deciding whether it is still
 * live, and getting that wrong at a doorstep looks like the register being
 * down rather than a session having lapsed. One place decides.
 *
 * ## Why refreshes are de-duplicated
 *
 * The scan screen, the outbox and the provisioning screen can all reach for a
 * token in the same tick. Without the in-flight promise below, one lapsed
 * session becomes three simultaneous refresh calls — and because a refresh
 * token is single-use, two of them fail and the third has already replaced the
 * value they were sent with.
 *
 * ## Why every change moves the generation first
 *
 * A refresh that left for one session could land after a sign-out or another
 * person's sign-in and put the old session back — in secure storage, in the UI,
 * or both. Every sign-in, sign-out and session end moves the generation in
 * scope.ts BEFORE touching storage or state, and every asynchronous answer is
 * applied only if the generation it started under is still current. The
 * de-duplicated refresh is keyed by generation too, so a new session never
 * shares an old one's in-flight request.
 *
 * ## Saved copies follow the account
 *
 * Read copies are sealed per account and deployment (vault.ts). A sign-in as
 * somebody else, or against another server, wipes every other scope's read
 * copies; signing out wipes this one's. A restart by the same person keeps
 * them. Unsent captures are never wiped here: they stay sealed for the account
 * that made them and are shown and sent only while that account is signed in.
 */

interface SessionControl {
  session: DeviceSession | null;
  /** The account and deployment every offline store is keyed by. */
  scope: StaffScope | null;
  /** True until the stored session has been read. Avoids flashing sign-in. */
  loading: boolean;
  signIn: (baseUrl: string, email: string, password: string) => Promise<SignInOutcome>;
  signOut: () => Promise<void>;
  /** A live access token, refreshing first if needed. Null when signed out. */
  token: (baseUrl: string) => Promise<string | null>;
}

const SessionContext = createContext<SessionControl | null>(null);

/** Which server the stored session belongs to. Beside it, in secure storage. */
const DEPLOYMENT_KEY = "identipet.session.deployment";

async function loadDeployment(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(DEPLOYMENT_KEY);
  } catch {
    return null;
  }
}

async function saveDeployment(baseUrl: string | null): Promise<void> {
  try {
    if (baseUrl === null) await SecureStore.deleteItemAsync(DEPLOYMENT_KEY);
    else await SecureStore.setItemAsync(DEPLOYMENT_KEY, baseUrl);
  } catch {
    // Held in memory for this run; see auth.ts on keystores that refuse.
  }
}

export function SessionProvider({ children, baseUrl }: { children: ReactNode; baseUrl?: string }) {
  const [session, setSession] = useState<DeviceSession | null>(null);
  const [scope, setScope] = useState<StaffScope | null>(null);
  const [loading, setLoading] = useState(true);

  // Mirrors for the async paths below, which must not close over a stale render.
  const current = useRef<DeviceSession | null>(null);
  const currentScope = useRef<StaffScope | null>(null);
  const inFlight = useRef<{ generation: number; promise: Promise<string | null> } | null>(null);

  const apply = useCallback((next: DeviceSession | null, deployment: string | null) => {
    const nextScope = next && deployment ? scopeFor(next.profileId, deployment) : null;
    current.current = next;
    currentScope.current = nextScope;
    setActiveScope(nextScope);
    setSession(next);
    setScope(nextScope);
  }, []);

  useEffect(() => {
    let live = true;
    const generation = currentGeneration();
    void (async () => {
      const stored = await loadSession();
      // A session stored before deployments were recorded belongs to the built-in server.
      const deployment = stored ? ((await loadDeployment()) ?? DEFAULT_API_URL) : null;
      if (!live || !isCurrentGeneration(generation)) return;
      const storedScope = stored && deployment ? scopeFor(stored.profileId, deployment) : null;
      // Nobody signed in: nobody's saved copies or Tag storage stay on the phone.
      // Somebody signed in: only theirs do.
      await wipeOtherScopesReadCopies(storedScope);
      if (!stored) await forgetStock();
      if (!live || !isCurrentGeneration(generation)) return;
      apply(stored, deployment);
      setLoading(false);
    })();
    return () => {
      live = false;
    };
  }, [apply]);

  const signIn = useCallback(
    async (baseUrl: string, email: string, password: string) => {
      const generation = advanceGeneration();
      const stillCurrent = () => isCurrentGeneration(generation);
      const outcome = await signInRequest(baseUrl, email, password, stillCurrent);
      if (outcome.kind !== "signed_in") return outcome;
      if (!stillCurrent()) return { kind: "superseded" } as const;

      const previous = currentScope.current;
      const nextScope = scopeFor(outcome.session.profileId, baseUrl);
      await saveDeployment(nextScope.deployment);
      if (!stillCurrent()) return { kind: "superseded" } as const;
      /*
        A different person or server: every other scope's read copies, and a
        different person's Tag storage, go BEFORE the new session is published,
        so nothing of the last person's is on the phone when this one can look.
      */
      await wipeOtherScopesReadCopies(nextScope);
      if (
        !previous ||
        previous.profileId !== nextScope.profileId ||
        previous.deployment !== nextScope.deployment
      ) {
        await forgetStock();
      }
      if (!stillCurrent()) return { kind: "superseded" } as const;
      apply(outcome.session, nextScope.deployment);
      void noteAuthorized(nextScope);
      return outcome;
    },
    [apply],
  );

  const signOut = useCallback(async () => {
    const leaving = currentScope.current;
    inFlight.current = null;
    // advanceGeneration() synchronously BEFORE apply(): apply calls setActiveScope(null),
    // which would also advance generation if active was non-null, leaving generation after
    // apply() one higher than a pre-apply advanceGeneration(). Capture after apply(null, null).
    apply(null, null);
    const generation = advanceGeneration();
    // The leaving account's read copies go whatever happens next.
    if (leaving) await wipeReadCopies(leaving);
    /*
      Somebody may sign in while this is still clearing up. Their session,
      their saved copies and their Tag storage are not this sign-out's to
      remove, so the rest stops as soon as the generation has moved on.
    */
    if (!isCurrentGeneration(generation)) return;
    await clearSession();
    if (!isCurrentGeneration(generation)) return;
    await saveDeployment(null);
    if (!isCurrentGeneration(generation)) return;
    await wipeOtherScopesReadCopies(null);
    if (!isCurrentGeneration(generation)) return;
    await forgetStock();
  }, [apply]);

  useEffect(() => {
    if (baseUrl === undefined || !scope) return;
    if (normaliseDeployment(baseUrl) !== scope.deployment) {
      void signOut();
    }
  }, [baseUrl, scope, signOut]);

  const token = useCallback(
    async (targetBaseUrl: string): Promise<string | null> => {
      const held = current.current;
      const heldScope = currentScope.current;
      if (!held) return null;
      if (!heldScope || normaliseDeployment(targetBaseUrl) !== heldScope.deployment) {
        await signOut();
        return null;
      }
      if (!isStale(held)) return held.accessToken;

      const generation = currentGeneration();
      if (inFlight.current?.generation === generation) return inFlight.current.promise;

      const stillCurrent = () => isCurrentGeneration(generation) && current.current === held;
      const promise = (async () => {
        try {
          const outcome = await refreshSession(
            heldScope.deployment,
            held.refreshToken,
            stillCurrent,
          );

          if (outcome.kind === "signed_in") {
            if (!stillCurrent()) return null;
            apply(outcome.session, heldScope.deployment);
            if (heldScope) void noteAuthorized(heldScope);
            return outcome.session.accessToken;
          }

          /*
            A REJECTED CREDENTIAL signs the device out. Nothing else does.

            `endsTheSession` is asked rather than re-decided here, so this and
            auth.ts cannot drift: a rate limit, a 500 or a 200 this build cannot
            read keep the session. Offline keeps it too — and inside the offline
            window (scope.ts) saved copies stay readable while uploads wait for
            a valid credential.
          */
          if (endsTheSession(outcome) && stillCurrent()) {
            advanceGeneration();
            apply(null, null);
            await saveDeployment(null);
            if (heldScope) await wipeReadCopies(heldScope);
            await forgetStock();
          }
          return null;
        } finally {
          if (inFlight.current?.generation === generation) inFlight.current = null;
        }
      })();
      inFlight.current = { generation, promise };
      return promise;
    },
    [apply, signOut],
  );

  return (
    <SessionContext.Provider value={{ session, scope, loading, signIn, signOut, token }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionControl {
  const control = useContext(SessionContext);
  if (!control) {
    throw new Error("useSession must be used inside <SessionProvider>.");
  }
  return control;
}
