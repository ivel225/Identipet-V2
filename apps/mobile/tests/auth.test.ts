import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The device's session handling.
 *
 * Storage is mocked because `expo-secure-store` is a native module, but the
 * decisions under test are this app's: what counts as a usable stored session,
 * when a token is too old to send, and whether a capability is offered.
 */

const store = new Map<string, string>();

vi.mock("expo-secure-store", () => ({
  getItemAsync: (k: string) => Promise.resolve(store.get(k) ?? null),
  setItemAsync: (k: string, v: string) => {
    store.set(k, v);
    return Promise.resolve();
  },
  deleteItemAsync: (k: string) => {
    store.delete(k);
    return Promise.resolve();
  },
}));

const { loadSession, isStale, sessionCan, refresh } = await import("../src/auth");

const KEY = "identipet.session";

function session(overrides: Record<string, unknown> = {}) {
  return {
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: Date.now() + 3_600_000,
    profileId: "11111111-1111-4111-8111-111111111111",
    displayName: "Ana Reyes",
    role: "veterinary_staff",
    capabilities: ["manage_tags"],
    ...overrides,
  };
}

beforeEach(() => store.clear());

describe("reading a stored session", () => {
  it("returns a well-formed session", async () => {
    store.set(KEY, JSON.stringify(session()));
    expect((await loadSession())?.displayName).toBe("Ana Reyes");
  });

  it("returns null when nothing is stored", async () => {
    expect(await loadSession()).toBeNull();
  });

  /*
    A half-written session is worse than none: the app would look signed in and
    fail every request, with no way back short of reinstalling. Each field is
    checked, so a value written by an older build is discarded rather than
    trusted.
  */
  it.each([
    "accessToken",
    "refreshToken",
    "expiresAt",
    "profileId",
    "displayName",
    "role",
    "capabilities",
  ])("discards a session missing %s", async (field) => {
    const partial = session();
    delete (partial as Record<string, unknown>)[field];
    store.set(KEY, JSON.stringify(partial));

    expect(await loadSession()).toBeNull();
    // And forgets it, so the next start is not the same failure again.
    expect(store.has(KEY)).toBe(false);
  });

  it("discards unparseable content rather than throwing", async () => {
    store.set(KEY, "{not json");
    expect(await loadSession()).toBeNull();
  });
});

describe("deciding when to refresh", () => {
  const now = 1_700_000_000_000;

  it("treats a token with an hour left as usable", () => {
    expect(isStale(session({ expiresAt: now + 3_600_000 }) as never, now)).toBe(false);
  });

  it("treats an expired token as stale", () => {
    expect(isStale(session({ expiresAt: now - 1 }) as never, now)).toBe(true);
  });

  /*
    The margin is the point. A token valid for another thirty seconds will
    expire mid-request on a slow municipal connection, and the failure lands on
    somebody standing at a doorstep.
  */
  it("treats a token expiring within the margin as stale", () => {
    expect(isStale(session({ expiresAt: now + 30_000 }) as never, now)).toBe(true);
  });
});

describe("what the app offers", () => {
  it("reads capabilities the server sent", () => {
    expect(sessionCan(session() as never, "manage_tags")).toBe(true);
    expect(sessionCan(session() as never, "view_audit_log")).toBe(false);
  });

  /*
    Signed out offers nothing. The endpoints refuse anyway — this stops the app
    showing a control that is about to fail.
  */
  it("offers nothing when signed out", () => {
    expect(sessionCan(null, "manage_tags")).toBe(false);
  });

  /*
    A staff member granted a capability as an exception must see the control.
    Deriving from the role instead would refuse them something the server would
    have allowed, because per-person grants live in the database.
  */
  it("honours a capability the role does not normally carry", () => {
    const granted = session({ role: "field_personnel", capabilities: ["manage_tags"] });
    expect(sessionCan(granted as never, "manage_tags")).toBe(true);
  });
});

/**
 * What a failed refresh does to the stored session.
 *
 * Untested until now, and that is where the defect was: the session was
 * cleared on ANY non-2xx. So a rate limit or a single 500 deleted a field
 * worker's session and their refresh token with it, for a reason that had
 * nothing to do with their credential and would have fixed itself a minute
 * later.
 *
 * A refresh token is not recoverable once discarded, and the way back is a
 * password the person at somebody's gate may not have. Being offline already
 * kept the session, correctly; these are the same argument for the answers a
 * reachable server gives when it is not talking about the token.
 */
describe("a refresh the server refuses", () => {
  function answers(status: number, body: unknown = { message: "no" }) {
    return vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    })) as unknown as typeof fetch;
  }

  beforeEach(() => {
    store.clear();
    store.set(KEY, JSON.stringify(session()));
    vi.restoreAllMocks();
  });

  it.each([401, 403])("clears the session when the credential is rejected (%i)", async (status) => {
    // A refresh token the server will not honour is not going to start
    // working, and leaving it in place means every request fails while the app
    // still claims somebody is signed in.
    vi.stubGlobal("fetch", answers(status));

    const outcome = await refresh("http://localhost:3000", "refresh");

    expect(outcome.kind).toBe("refused");
    expect(store.has(KEY)).toBe(false);
  });

  it.each([429, 500, 502, 503, 501])(
    "keeps the session on %i, which is not about the token",
    async (status) => {
      /*
      429 is the one that matters most. The rate limit exists to slow
      credential guessing, and the limiter goes out of its way not to punish
      correct use — precisely so somebody signing in and out through a shift
      on a shared field phone is not locked out at a doorstep. Treating it as
      a dead token undid that in the worst way: not locked out for a minute,
      signed out for good.
    */
      vi.stubGlobal("fetch", answers(status));

      const outcome = await refresh("http://localhost:3000", "refresh");

      expect(outcome.kind).toBe("refused");
      expect(store.has(KEY)).toBe(true);
    },
  );

  it("keeps the session when the server cannot be reached", async () => {
    // Already true, and pinned: a field worker with no signal must keep
    // whatever they are signed in as.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    );

    const outcome = await refresh("http://localhost:3000", "refresh");

    expect(outcome.kind).toBe("offline");
    expect(store.has(KEY)).toBe(true);
  });

  it("keeps the session when a 200 carries something unreadable", async () => {
    // The server said yes and sent a shape this build cannot use. That is a
    // version problem, not a credential problem.
    vi.stubGlobal("fetch", answers(200, { unexpected: true }));

    const outcome = await refresh("http://localhost:3000", "refresh");

    expect(outcome.kind).toBe("refused");
    expect(store.has(KEY)).toBe(true);
  });

  it("replaces the session when the refresh succeeds", async () => {
    // The other half: a guard that never cleared and never replaced would
    // pass every test above and leave the app on a dead token for ever.
    const fresh = session({ accessToken: "new-access" });
    vi.stubGlobal("fetch", answers(200, fresh));

    const outcome = await refresh("http://localhost:3000", "refresh");

    expect(outcome.kind).toBe("signed_in");
    expect(JSON.parse(store.get(KEY)!).accessToken).toBe("new-access");
  });
});
