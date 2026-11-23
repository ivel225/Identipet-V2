import { readFileSync } from "node:fs";
import { join } from "node:path";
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

const { loadSession, isStale, sessionCan, refresh, endsTheSession } = await import("../src/auth");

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

// ---------------------------------------------------------------------------
// The rule both layers act on
// ---------------------------------------------------------------------------

/**
 * What ends a session, decided in one place.
 *
 * The tests above prove the STORE keeps the refresh token through a 429 or a
 * 500. They were passing while the app signed the person out anyway:
 * `SessionProvider` carried its own copy of this rule — `if (outcome.kind ===
 * "refused")`, with no status check — so a rate limit cleared the in-memory
 * session and put the sign-in screen in front of somebody standing at a gate.
 * The stored session only returns on an app restart.
 *
 * That is the shape worth remembering. The guard was fixed at one layer, tested
 * at that layer, and the second layer's copy went on being wrong — and a suite
 * that asks the layer which is right reports green either way.
 */
describe("what ends a session", () => {
  function refused(status: number) {
    return { kind: "refused" as const, message: "no", status };
  }

  it.each([401, 403])("a rejected credential does (%i)", (status) => {
    // These are the only two answers that say anything about the token itself.
    expect(endsTheSession(refused(status))).toBe(true);
  });

  it.each([408, 429, 500, 501, 502, 503])("a bad moment does not (%i)", (status) => {
    /*
      429 matters most. The limiter goes out of its way not to punish correct
      use, precisely so somebody signing in and out through a shift on a shared
      field phone is not locked out at a doorstep. Treating it as a dead
      session undoes that in the worst way: not delayed a minute, signed out.
    */
    expect(endsTheSession(refused(status))).toBe(false);
  });

  it("a 200 the app could not read does not", () => {
    // The server answered successfully with a body this build does not
    // understand. That is a version problem, not the credential's fault, and
    // discarding a working session over it strands the device.
    expect(endsTheSession(refused(200))).toBe(false);
  });

  it("being offline does not", () => {
    // Already true before this existed, and the reason the rest follows: a
    // request that never reached the server says nothing about the session.
    expect(endsTheSession({ kind: "offline", message: "no network" })).toBe(false);
  });

  it("neither does signing in successfully", () => {
    // A rule that ended the session on every outcome would satisfy nothing
    // above except by accident; this pins the other end.
    const session = {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: Date.now() + 60_000,
      profileId: "p",
      displayName: "Ana",
      role: "administrator" as const,
      capabilities: [],
    };
    expect(endsTheSession({ kind: "signed_in", session })).toBe(false);
  });
});

describe("both layers ask the one rule", () => {
  /**
   * Read as source, because the failure is a layer DECIDING FOR ITSELF.
   *
   * A behavioural test of the provider would need a React renderer this project
   * does not carry, and would in any case only cover the statuses somebody
   * thought to try. What must not come back is a second copy of the rule — so
   * that is what is checked.
   */
  const provider = readFileSync(join(__dirname, "../src/use-session.tsx"), "utf8");

  it("the session provider does not re-decide it", () => {
    expect(provider).toContain("endsTheSession(outcome)");
    expect(
      provider.includes('outcome.kind === "refused"') && !provider.includes("endsTheSession"),
      "the provider is deciding for itself again",
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A session change while a request is out
// ---------------------------------------------------------------------------

describe("an answer for an earlier session", () => {
  const KEY = "identipet.session";
  function answers(status: number, body: unknown = {}) {
    return vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    })) as unknown as typeof fetch;
  }

  beforeEach(() => {
    store.clear();
    store.set(KEY, JSON.stringify(session({ accessToken: "newer" })));
    vi.restoreAllMocks();
  });

  it("a refresh success that lands after a sign-out or switch is not stored", async () => {
    vi.stubGlobal("fetch", answers(200, session({ accessToken: "stale-refresh" })));
    const outcome = await refresh("http://localhost:3000", "refresh", () => false);
    expect(outcome.kind).toBe("superseded");
    expect(JSON.parse(store.get(KEY)!).accessToken).toBe("newer");
  });

  it("a refusal for the earlier session does not clear the newer one", async () => {
    vi.stubGlobal("fetch", answers(401));
    const outcome = await refresh("http://localhost:3000", "refresh", () => false);
    expect(outcome.kind).toBe("superseded");
    expect(store.has(KEY)).toBe(true);
  });
});
