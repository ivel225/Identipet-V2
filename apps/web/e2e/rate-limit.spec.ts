import { test, expect } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * The scan endpoint refuses a caller that will not stop asking.
 *
 * `rate_limited` was a modelled outcome long before anything could produce it:
 * it sits in the `ScanResult` union, the scan contract gives it a
 * `retryAfterSeconds`, the scan panel renders a case for it, and both the
 * dashboard and the audit log have a label and a tone for it. Every one of
 * those branches was unreachable. A promised failure mode that cannot occur is
 * worse than an absent one, because it reads as coverage.
 *
 * The limiter's behaviour — window sliding, retry arithmetic, per-key
 * isolation, eviction — is covered by `tests/unit/rate-limit.test.ts` with
 * injected time. What only an end-to-end test can show is that the route is
 * actually wired to it: that the budget is spent per authenticated staff
 * member, that exhausting it produces a real 429 with a `Retry-After` header,
 * and that the body matches the contract the scan panel destructures.
 *
 * ## Why this acts as Lorna Vergara
 *
 * The budget is keyed by staff id, and the rest of the suite resolves tags as
 * administrator, veterinary_staff and field_personnel across parallel workers.
 * Spending sixty requests on any of those would leave other specs to be
 * refused by a limiter they never asked about — a genuinely confusing flake.
 *
 * Lorna is the fourth seeded profile, which exists (per its own comment in the
 * fixtures) to give a test "a subject nobody else asserts about". She is
 * reachable only through the `identipet_dev_profile` cookie, so the role
 * switcher never lands on her and no other scan test can spend her budget.
 *
 * ## Why this runs on one project
 *
 * The server and its limiter are shared across Playwright projects. Running
 * this on both would have the second project meet a budget the first had
 * already spent, and its "allowed" assertions would fail. It is excluded from
 * the android project for the same reason `users.spec` and `duplicates.spec`
 * are — it asserts a server-side guard, not a layout.
 */

const LORNA = "a0000000-0000-4000-8000-000000000004";
const KNOWN_TAG = "identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90";

/** Matches SCAN_RATE_LIMIT.limit in packages/domain/src/rate-limit.ts. */
const BUDGET = 60;

test.describe.configure({ mode: "serial" });

test.describe("the scan endpoint under a flood", () => {
  test("spends a budget, then refuses with a retry-after", async ({ page }) => {
    await page
      .context()
      .addCookies([{ name: "identipet_dev_profile", value: LORNA, url: APP_ORIGIN }]);

    // page.request shares the browser context's cookie jar, which is how this
    // is attributed to Lorna rather than to whoever the role header names.
    const api = page.request;

    const statuses: number[] = [];
    for (let i = 0; i < BUDGET; i += 1) {
      const response = await api.post("/api/scan/resolve", { data: { payload: KNOWN_TAG } });
      statuses.push(response.status());
    }

    /*
      Every request inside the budget must be served. Asserted on the whole
      set rather than on a sample, because a limiter that is slightly too
      strict is the failure that quietly interrupts real field work, and it
      would not show up in a spot check.
    */
    expect(
      statuses.filter((s) => s !== 200),
      "a request inside the budget was refused",
    ).toEqual([]);

    const refused = await api.post("/api/scan/resolve", { data: { payload: KNOWN_TAG } });
    expect(refused.status(), "the request past the budget should be refused").toBe(429);

    // The header is what an HTTP client obeys on its own; the body field is
    // what the scan panel renders to a person. Both must be present and agree.
    const header = refused.headers()["retry-after"];
    expect(header, "a 429 without Retry-After tells the client nothing").toBeTruthy();

    const body = await refused.json();
    expect(body.result).toBe("rate_limited");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(header)).toBe(body.retryAfterSeconds);

    // A refusal must not be cached: the answer changes second by second.
    expect(refused.headers()["cache-control"]).toContain("no-store");
  });

  test("a refused caller does not spend anyone else's budget", async ({ page }) => {
    /*
      Runs after the test above has exhausted Lorna. Administrator must be
      entirely unaffected — a per-staff budget is the whole reason this is not
      a global counter. A global limit would let one misbehaving handset deny
      the service to every other officer in the field, converting an abuse
      problem into an outage.
    */
    const response = await page.request.post("/api/scan/resolve", {
      headers: { "x-identipet-dev-role": "administrator" },
      data: { payload: KNOWN_TAG },
    });

    expect(response.status(), "one caller's flood must not refuse another").toBe(200);
  });

  test("a refused scan writes no telemetry", async ({ page }) => {
    /*
      Refusing must be cheaper than serving, and specifically must not write an
      audit row. Inflating the audit trail is most of what the limit is
      defending against, so a limiter that logged every refusal would hand the
      flood the outcome it wanted.

      Read as administrator, since Lorna cannot see the audit log.
    */
    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
    await page.goto("/audit");

    await expect(
      page.getByRole("main").getByText("Rate limited", { exact: true }),
      "a refused request should leave no trace in the audit log",
    ).toHaveCount(0);
  });
});
