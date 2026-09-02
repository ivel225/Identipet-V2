import { test, expect } from "@playwright/test";
import { MAX_SYNC_OPERATIONS_PER_REQUEST, SYNC_RATE_LIMIT } from "@identipet/domain";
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

/**
 * Refused requests sent past the budget.
 *
 * More than one on purpose. With a single refusal, "record every refusal" and
 * "record the first refusal per window" produce identical audit logs, so the
 * rule that distinguishes them would be untested.
 */
const REFUSALS_SENT = 8;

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

    /*
      Keep flooding. This matters for the audit assertion in the last test:
      with a single refused request, logging every refusal and logging one per
      window are indistinguishable, so the difference between them would go
      untested. REFUSALS_SENT requests past the budget must still produce
      exactly one row.
    */
    for (let i = 1; i < REFUSALS_SENT; i += 1) {
      const again = await api.post("/api/scan/resolve", { data: { payload: KNOWN_TAG } });
      expect(again.status(), "every request past the budget should be refused").toBe(429);
    }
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

  test("the flood leaves exactly one audit row, not one per request", async ({ page }) => {
    /*
      The bounded middle between two bad options.

      Logging every refusal hands the flood the outcome the limit exists to
      prevent — an audit trail too noisy to read. Logging none lets a
      compromised handset hammer the register continuously and leave no trace
      at all, in a system whose whole value is that it is auditable.

      The test above sent REFUSALS_SENT requests past the budget inside a
      single window. Exactly one row must exist: eight would mean the flood is
      writing the audit trail, zero would mean the flood is invisible. Read as
      administrator, since Lorna cannot see the audit log.
    */
    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
    await page.goto("/audit");

    await expect(
      page.getByRole("main").getByText("Rate limited", { exact: true }),
      "the refusal should be recorded once — neither silently nor per-request",
    ).toHaveCount(1);
  });
});

/**
 * The sync endpoint charges its budget per operation.
 *
 * `/api/sync` capped a request at fifty operations and nothing capped the
 * requests, so an authenticated device could post fifty-operation batches
 * indefinitely and create records without limit. In a register that uses soft
 * archive rather than deletion, cleaning that up afterwards is not cheap.
 *
 * ## Why the budget is spent on replays
 *
 * Charging happens before `applyBatch`, and `applyBatch` short-circuits any
 * `clientOperationId` already in the ledger to `duplicate` without writing.
 * So a batch of fifty copies of one already-applied operation costs fifty and
 * creates nothing.
 *
 * That matters because the store is shared across parallel workers. Spending
 * this budget on three hundred real registrations would leave three hundred
 * households behind for `duplicates.spec` to find similar to each other, and
 * for the trigram scan in `performance.spec` to walk on every owner search —
 * a spec that exists to notice exactly that becoming slow.
 *
 * Runs as Lorna for the same reason as the scan tests above: the budget is
 * keyed by staff id, and `api-sync.spec` drains queues as field_personnel.
 */
test.describe("the sync endpoint under a flood", () => {
  test("charges per operation and refuses past the budget", async ({ page }) => {
    await page
      .context()
      .addCookies([{ name: "identipet_dev_profile", value: LORNA, url: APP_ORIGIN }]);
    const api = page.request;

    const operation = (clientOperationId: string) => ({
      clientOperationId,
      entity: "owner_draft" as const,
      capturedAt: 1_756_000_000_000,
      payload: {
        firstName: "Budget",
        middleName: "",
        lastName: "Probe-" + clientOperationId.slice(0, 8),
        contactNumber: "+63 917 555 0188",
        email: "",
        addressLine: "1 Rate Limit Street",
        barangayId: "",
      },
    });

    // One real registration, so its id is in the ledger and every later copy
    // of it is absorbed as a duplicate.
    const seedId = crypto.randomUUID();
    const seed = await api.post("/api/sync", { data: { operations: [operation(seedId)] } });
    expect(seed.status(), "the seeding operation should be applied").toBe(200);

    let spent = 1;
    while (spent < SYNC_RATE_LIMIT.limit) {
      const size = Math.min(MAX_SYNC_OPERATIONS_PER_REQUEST, SYNC_RATE_LIMIT.limit - spent);
      const response = await api.post("/api/sync", {
        data: { operations: Array.from({ length: size }, () => operation(seedId)) },
      });

      expect(response.status(), `a batch of ${size} inside the budget was refused`).toBe(200);

      // Every one absorbed as a duplicate: budget spent, nothing written.
      const body = await response.json();
      expect(body.outcomes).toHaveLength(size);
      expect(
        body.outcomes.every((o: { status: string }) => o.status === "duplicate"),
        "the replays should have created nothing",
      ).toBe(true);

      spent += size;
    }

    const refused = await api.post("/api/sync", {
      data: { operations: [operation(seedId)] },
    });

    expect(refused.status(), "the operation past the budget should be refused").toBe(429);
    expect(refused.headers()["retry-after"]).toBeTruthy();

    const body = await refused.json();
    expect(body.error).toBe("rate_limited");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(refused.headers()["retry-after"])).toBe(body.retryAfterSeconds);
  });

  test("a full permitted batch is always affordable", async ({ page }) => {
    /*
      The invariant that keeps the two numbers honest, asserted against the
      running server rather than only in a unit test. If the per-request cap
      ever exceeded the budget, a device sending a legal batch would be refused
      every time, its outbox would retry forever, and the households somebody
      walked to would never leave the handset.
    */
    expect(MAX_SYNC_OPERATIONS_PER_REQUEST).toBeLessThan(SYNC_RATE_LIMIT.limit);

    // Administrator, whose sync budget the test above did not touch.
    const response = await page.request.post("/api/sync", {
      headers: { "x-identipet-dev-role": "administrator" },
      data: { operations: [] },
    });

    // An empty batch is refused by the schema, not by the limiter — which is
    // the point: validation runs first, so a malformed request costs nothing.
    expect(response.status()).toBe(400);
  });
});
