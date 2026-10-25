import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Changing your own password: the current one is checked first, and the new
 * one is set for whoever the access token belongs to.
 *
 * The check must charge only real wrong guesses to the sign-in budget — an
 * outage or an unrelated refusal must not lock a person out — and the change
 * must go out with the caller's own token, which is what the phone's bearer
 * requests used to fail to do.
 */

const auth = vi.hoisted(() => ({
  signIn: { error: null as null | { code?: string; status?: number } },
  signedOut: [] as string[],
  charged: 0,
  allowed: true,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/attempts", () => ({
  mayAttemptSignIn: async () => ({ allowed: auth.allowed }),
  recordFailedSignIn: async () => {
    auth.charged += 1;
  },
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      signInWithPassword: async () => ({ error: auth.signIn.error }),
      signOut: async ({ scope }: { scope: string }) => {
        auth.signedOut.push(scope);
        return { error: null };
      },
    },
  }),
}));

const { checkCurrentPassword, setOwnPassword } = await import("@/lib/auth/current-password");

describe("checkCurrentPassword", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "dummy-anon-key";
    auth.signIn.error = null;
    auth.signedOut = [];
    auth.charged = 0;
    auth.allowed = true;
  });

  it("accepts the right password, and ends only the throwaway session", async () => {
    expect(await checkCurrentPassword("ana@cdo.local", "right")).toBe("correct");
    expect(auth.signedOut).toEqual(["local"]);
    expect(auth.charged).toBe(0);
  });

  it("refuses a wrong password and charges the sign-in budget", async () => {
    auth.signIn.error = { code: "invalid_credentials", status: 400 };
    expect(await checkCurrentPassword("ana@cdo.local", "wrong")).toBe("wrong");
    expect(auth.charged).toBe(1);
  });

  it("does not charge a refusal that is about something else", async () => {
    auth.signIn.error = { code: "captcha_failed", status: 400 };
    expect(await checkCurrentPassword("ana@cdo.local", "right")).toBe("unavailable");
    expect(auth.charged).toBe(0);
  });

  it("does not charge an outage", async () => {
    auth.signIn.error = { status: 503 };
    expect(await checkCurrentPassword("ana@cdo.local", "right")).toBe("unavailable");
    expect(auth.charged).toBe(0);
  });

  it("stops before guessing once the budget is spent", async () => {
    auth.allowed = false;
    expect(await checkCurrentPassword("ana@cdo.local", "right")).toBe("limited");
    expect(auth.signedOut).toEqual([]);
  });
});

describe("setOwnPassword", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "dummy-anon-key";
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the new password with the caller's own token", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));

    expect(await setOwnPassword("caller-token", "sampaguita morning 2026")).toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:54321/auth/v1/user");
    expect(init.method).toBe("PUT");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer caller-token");
    expect(JSON.parse(String(init.body))).toEqual({ password: "sampaguita morning 2026" });
  });

  it("passes the auth service's refusal code through", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error_code: "same_password", msg: "should be different" }), {
        status: 422,
      }),
    );

    expect(await setOwnPassword("caller-token", "the same one")).toEqual({
      ok: false,
      code: "same_password",
      message: "should be different",
    });
  });
});
