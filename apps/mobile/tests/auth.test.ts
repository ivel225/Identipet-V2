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

const { loadSession, isStale, sessionCan } = await import("../src/auth");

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
