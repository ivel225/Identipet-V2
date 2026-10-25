import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { forgetAllRecords } from "./record-cache";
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
import type { DeviceSession } from "@identipet/domain";

/**
 * Who is signed in on this device.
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
 * value they were sent with. The result is a device that signs itself out
 * whenever two screens are busy at once.
 */

interface SessionControl {
  session: DeviceSession | null;
  /** True until the stored session has been read. Avoids flashing sign-in. */
  loading: boolean;
  signIn: (baseUrl: string, email: string, password: string) => Promise<SignInOutcome>;
  signOut: () => Promise<void>;
  /** A live access token, refreshing first if needed. Null when signed out. */
  token: (baseUrl: string) => Promise<string | null>;
}

const SessionContext = createContext<SessionControl | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<DeviceSession | null>(null);
  const [loading, setLoading] = useState(true);

  // Mirrors `session` for the async paths below, which must not close over a
  // stale render's value.
  const current = useRef<DeviceSession | null>(null);
  const inFlight = useRef<Promise<string | null> | null>(null);

  useEffect(() => {
    let live = true;
    void loadSession().then(async (stored) => {
      // Nobody is signed in, so nobody's Tag storage or saved households
      // should be on the phone.
      if (!stored) {
        await forgetAllRecords();
        await forgetStock();
      }
      if (!live) return;
      current.current = stored;
      setSession(stored);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, []);

  const apply = useCallback((next: DeviceSession | null) => {
    current.current = next;
    setSession(next);
  }, []);

  const signIn = useCallback(
    async (baseUrl: string, email: string, password: string) => {
      const outcome = await signInRequest(baseUrl, email, password);
      if (outcome.kind === "signed_in") {
        // Whoever signed in last may not be who is signing in now. Their saved
        // records go, before this person can open anything.
        await forgetAllRecords();
        await forgetStock();
        apply(outcome.session);
      }
      return outcome;
    },
    [apply],
  );

  const signOut = useCallback(async () => {
    await clearSession();
    await forgetAllRecords();
    await forgetStock();
    apply(null);
  }, [apply]);

  const token = useCallback(
    async (baseUrl: string): Promise<string | null> => {
      const held = current.current;
      if (!held) return null;
      if (!isStale(held)) return held.accessToken;

      // One refresh, however many callers ask at once. See the note above.
      inFlight.current ??= (async () => {
        try {
          const outcome = await refreshSession(baseUrl, held.refreshToken);

          if (outcome.kind === "signed_in") {
            apply(outcome.session);
            return outcome.session.accessToken;
          }

          /*
            A REJECTED CREDENTIAL signs the device out. Nothing else does.

            `endsTheSession` is asked rather than re-decided here, because this
            used to sign out on ANY refusal while `auth.ts` had already been
            corrected to clear storage only for a 401 or 403. The result was
            the worst of both: the refresh token stayed safely on disk and the
            person was sent to the sign-in screen anyway, by a rate limit or a
            single 500 that would have cleared itself a minute later.

            Being offline already kept the session, correctly. This is the same
            argument for the answers a reachable server gives when it is not
            talking about the token — and for the 200 that carries a body this
            build cannot read, which is not the credential's fault either.
          */
          if (endsTheSession(outcome)) {
            // Ended by the server (revoked, expired): the same wipe as signing
            // out, saved households included — a deactivated officer's phone
            // must not keep showing them offline to whoever holds it next.
            await forgetAllRecords();
            await forgetStock();
            apply(null);
          }
          return null;
        } finally {
          inFlight.current = null;
        }
      })();

      return inFlight.current;
    },
    [apply],
  );

  return (
    <SessionContext.Provider value={{ session, loading, signIn, signOut, token }}>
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
