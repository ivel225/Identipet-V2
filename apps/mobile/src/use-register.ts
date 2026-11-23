import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { UserRole } from "@identipet/domain";
import { useSession } from "./use-session";
import type { BrowseResult, RequestIdentity } from "./api";
import { currentGeneration, isCurrentGeneration, noteAuthorized } from "./scope";

/**
 * How a screen identifies itself to the server.
 *
 * Three screens now read the register, and each one needs the same three
 * things assembled in the same order: the base URL the user set, the real
 * token if there is a session, and the development role if there is not. That
 * was written out by hand in `tag-assign` and was about to be written out
 * three more times.
 *
 * It is a function rather than a value because `token()` refreshes — asking
 * for it once at render time hands a screen a credential that may have expired
 * by the time somebody pulls to refresh.
 */
export function useIdentity(baseUrl: string, role: UserRole): () => Promise<RequestIdentity> {
  const { token } = useSession();

  return useCallback(
    async () => ({ baseUrl, role, accessToken: await token(baseUrl) }),
    [baseUrl, role, token],
  );
}

/**
 * A number that changes whenever what the server holds may have changed.
 *
 * It moves for two reasons: somebody pulled down to refresh, or the outbox
 * just landed records on the server. Every read below depends on it, so a
 * household captured offline appears in the Owners list the moment its sync
 * goes through — rather than only after the list happens to be reopened, which
 * made a successful save look like a failed one.
 *
 * One number in context rather than a prop threaded into every screen: a new
 * screen that reads the register gets both behaviours by calling `useBrowse`,
 * and cannot forget to.
 */
const RevisionContext = createContext(0);
export const RevisionProvider = RevisionContext.Provider;

export interface BrowseState<T> {
  data: T | null;
  /** The first load only. A refresh keeps the previous data on screen. */
  loading: boolean;
  refreshing: boolean;
  /** Set when the last attempt did not succeed. Cleared by one that does. */
  problem: { kind: "refused" | "offline"; message: string } | null;
  reload: () => void;
}

/**
 * A read of the register, with the three states a field app actually has.
 *
 * The distinction that matters here is between the FIRST load and a refresh.
 * Replacing a list with a spinner because somebody pulled down destroys the
 * thing they were looking at, and on a slow connection it destroys it for
 * several seconds. So `loading` is true only when there is nothing to show,
 * and a refresh leaves the stale rows in place with `refreshing` set — which
 * is also what makes the app usable at the end of a dead-spot street, where
 * the stale list is the only copy of the register on the device.
 */
/**
 * How often an open list re-reads the register while it stays on screen.
 *
 * Thirty seconds when the last read worked, so a household another officer
 * added appears without anybody pulling to refresh; doubling up to five minutes
 * while reads fail, so a dead spot does not spend the battery asking. Pull to
 * refresh and the Search button stay as the explicit, immediate refresh.
 */
export const LIST_REFRESH_MS = 30_000;
export const LIST_REFRESH_MAX_MS = 5 * 60_000;

export function nextPollDelay(failures: number): number {
  return Math.min(LIST_REFRESH_MS * 2 ** Math.max(0, failures), LIST_REFRESH_MAX_MS);
}

export function useBrowse<T>(
  load: () => Promise<BrowseResult<T>>,
  deps: unknown[],
  options: {
    /** Re-read on a timer while mounted. The Owners and Pets lists turn this on. */
    poll?: boolean;
    /** Called with each successful read, under the generation it was made in. */
    onLoaded?: (data: T, generation: number) => void;
  } = {},
): BrowseState<T> {
  const revision = useContext(RevisionContext);
  const { scope } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [problem, setProblem] = useState<BrowseState<T>["problem"]>(null);
  const [nonce, setNonce] = useState(0);
  const failures = useRef(0);
  const onLoaded = useRef(options.onLoaded);
  useEffect(() => {
    onLoaded.current = options.onLoaded;
  }, [options.onLoaded]);

  useEffect(() => {
    let live = true;
    const generation = currentGeneration();

    /*
      `data === null` decides which spinner, and it is read through the setter
      rather than captured, because this effect re-runs on every filter change
      and a captured value would say "first load" forever.
    */
    setData((current) => {
      if (current === null) setLoading(true);
      else setRefreshing(true);
      return current;
    });

    let timer: ReturnType<typeof setTimeout> | null = null;
    void load().then((result) => {
      // A read made for an earlier session is not shown to this one.
      if (!live || !isCurrentGeneration(generation)) return;

      if (result.kind === "ok") {
        failures.current = 0;
        setData(result.data);
        setProblem(null);
        // The server accepted this credential just now: an online authorization check.
        if (scope) void noteAuthorized(scope);
        onLoaded.current?.(result.data, generation);
      } else {
        failures.current += 1;
        setProblem({ kind: result.kind, message: result.message });
      }

      setLoading(false);
      setRefreshing(false);
      if (options.poll) {
        timer = setTimeout(() => setNonce((n) => n + 1), nextPollDelay(failures.current - 1));
      }
    });

    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce, revision, scope]);

  return { data, loading, refreshing, problem, reload: () => setNonce((n) => n + 1) };
}

/**
 * Wait for typing to stop before asking the server.
 *
 * A request per keystroke is wasteful on a desk and genuinely costly on a
 * field connection, where it also means the answer to "Ban" can arrive after
 * the answer to "Bantay" and overwrite it.
 */
export function useDebounced<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);

  return settled;
}
