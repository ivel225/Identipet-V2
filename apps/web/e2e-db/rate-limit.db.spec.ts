import { test, expect, type APIRequestContext } from "@playwright/test";
import { ACCOUNTS, PASSWORD, SEEDED_TAG } from "./support/accounts";
import { forgetBucket } from "./support/sql";

/**
 * The rate limiter, refusing, from the SHARED store.
 *
 * `supabase/tests/rate-limit.sql` proves the window arithmetic and
 * `check-rate-limit-parity.mjs` proves the budgets match. Neither says the
 * application is wired to any of it. Until this existed, every database test
 * passed just as happily against a build whose limiter had been deleted: they
 * all stay well inside sixty requests a minute, so nothing ever asked the
 * endpoint to say no.
 *
 * That is the gap worth closing on the day the windows moved out of process
 * memory. The move replaced a `Map` that could not fail with an RPC that can,
 * and a limiter that silently allows everything looks exactly like a limiter
 * that is working — right up until somebody exercises it.
 *
 * Cookies are cleared to nothing. These are bearer-token requests, the way the
 * field app makes them, and with a session cookie present the request would be
 * authorised from the cookie jar instead and key on somebody else's id.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/*
  These specs exist to exhaust a budget, and the budget now outlives the server
  — which is the whole point of checklist item 14 and the reason this cleanup is
  required rather than tidy. Without it the second run of this suite starts at
  the limit and fails in a way that looks like an authorisation bug.

  Before AND after: before, so a previous run cannot decide this one; after, so
  this run cannot decide an unrelated spec that happens to scan.
*/
test.beforeAll(() => forgetBucket("scan"));
test.afterAll(() => forgetBucket("scan"));

/** The scan budget, from SCAN_RATE_LIMIT. The parity check keeps it true. */
const SCAN_LIMIT = 60;

async function bearer(request: APIRequestContext, role: keyof typeof ACCOUNTS): Promise<string> {
  const response = await request.post("/api/auth/token", {
    data: { grant: "password", email: ACCOUNTS[role].email, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(200);
  return ((await response.json()) as { accessToken: string }).accessToken;
}

function scan(request: APIRequestContext, token: string) {
  return request.post("/api/scan/resolve", {
    headers: { Authorization: `Bearer ${token}` },
    data: { payload: `identipet:v1:${SEEDED_TAG}` },
  });
}

test.describe("a device scanning faster than anybody works", () => {
  test("is refused once the budget is spent, and told when to return", async ({ request }) => {
    /*
      Sixty a minute is far above human use -- a person scanning collars works
      at roughly one tag every three to five seconds including handling the
      animal -- and far below a script's. So this cannot be reached by doing
      the job, which is the point of the number.

      Sent sequentially rather than in parallel. The budget is spent under a
      row lock, and firing sixty-one at once would prove the lock works rather
      than that the budget does; the lock has its own argument in the migration.
    */
    const token = await bearer(request, "veterinary_staff");

    let refused: Awaited<ReturnType<typeof scan>> | null = null;

    for (let i = 0; i < SCAN_LIMIT + 1; i += 1) {
      const response = await scan(request, token);
      if (response.status() === 429) {
        refused = response;
        break;
      }
      expect(response.status(), `request ${i + 1} was neither allowed nor rate limited`).toBe(200);
    }

    expect(refused, `${SCAN_LIMIT + 1} scans went through; the limiter is not consulted`).not.toBe(
      null,
    );

    /*
      A number the client can actually obey. Rounded down it would still be
      refused on return, which reads to a device as the register being broken
      -- and this response is the one a field worker sees at a doorstep.
    */
    const retryAfter = Number(refused!.headers()["retry-after"]);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  test("does not spend a colleague's budget", async ({ request }) => {
    /*
      The key is derived from auth.uid() inside `rate_limit_consume` and cannot
      be supplied, precisely so this holds. A global budget would let one
      misbehaving handset deny scanning to every other officer in the field,
      which converts an abuse problem into an outage -- and a caller-supplied
      key would let somebody do it deliberately, since profile ids are on
      screen in user management.

      This runs after the test above has exhausted veterinary_staff, so the
      administrator's first scan proves the two budgets are separate rather
      than merely both unspent.
    */
    const spent = await bearer(request, "veterinary_staff");
    for (let i = 0; i < SCAN_LIMIT + 1; i += 1) {
      if ((await scan(request, spent)).status() === 429) break;
    }

    const other = await bearer(request, "administrator");
    const response = await scan(request, other);

    expect(response.status(), await response.text()).toBe(200);
  });
});

test.describe("the limiter is not refusing for the wrong reason", () => {
  test("a single scan on a fresh budget still succeeds", async ({ request }) => {
    /*
      The counterfactual. Every assertion above is satisfied by an endpoint
      that answers 429 to everything, or by one that is simply broken. Field
      personnel have their own untouched budget, so this proves a 200 is still
      reachable in the same build and the same run.
    */
    const token = await bearer(request, "field_personnel");
    const response = await scan(request, token);

    expect(response.status(), await response.text()).toBe(200);
  });
});
