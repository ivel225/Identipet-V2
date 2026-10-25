import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The sign-in budget key cannot be worked out from an address alone.
 *
 * `rate_limit_signin` is callable before anyone signs in, so anybody holding
 * the public key can call it. When the key was a plain SHA-256 of the
 * address, a stranger could compute a named person's key and spend their
 * budget — locking them out without trying a password. The key is now an
 * HMAC under a server-only secret, so the digest an outsider can compute
 * names nobody.
 */

const sent = vi.hoisted(() => ({ digests: [] as string[] }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "supabase", DEV_SESSION_ENABLED: false }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (_name: string, args: { p_subject_digest?: string }) => {
      if (args.p_subject_digest) sent.digests.push(args.p_subject_digest);
      return {
        data: [{ allowed: true, retry_after_seconds: 0, remaining: 9, is_first_refusal: false }],
        error: null,
      };
    },
  }),
}));

const { peekRateLimit } = await import("@/lib/rate-limit/limiter");

const ADDRESS = "ana.reyes@cdo.local";
const plain = createHash("sha256").update(ADDRESS).digest("hex");

describe("sign-in budget key", () => {
  const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;

  beforeEach(() => {
    sent.digests = [];
  });

  afterEach(() => {
    if (saved === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
  });

  it("is not the plain digest an outsider could compute", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-server-secret-one";
    await peekRateLimit("signin", ADDRESS, 1);

    expect(sent.digests).toHaveLength(1);
    expect(sent.digests[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.digests[0]).not.toBe(plain);
  });

  it("is stable for one secret and changes with the secret", async () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-server-secret-one";
    await peekRateLimit("signin", ADDRESS, 1);
    await peekRateLimit("signin", ADDRESS, 1);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "dummy-server-secret-two";
    await peekRateLimit("signin", ADDRESS, 1);

    expect(sent.digests[0]).toBe(sent.digests[1]);
    expect(sent.digests[2]).not.toBe(sent.digests[0]);
  });
});
