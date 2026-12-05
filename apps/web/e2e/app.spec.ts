import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

type Role = "administrator" | "veterinary_staff" | "field_personnel";

/**
 * Sets the local dev-session role cookie directly.
 *
 * Deliberately not driven through the switcher UI: these tests are about
 * authorization, and racing a Server Action round-trip before every assertion
 * makes them flaky for reasons unrelated to what they verify. The switcher
 * control has its own dedicated test below.
 */
async function viewAs(page: Page, role: Role) {
  await page.context().addCookies([
    {
      name: "identipet_dev_role",
      value: role,
      url: APP_ORIGIN,
    },
  ]);
}

test.describe("application shell", () => {
  test("dashboard renders with navigation", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // The greeting is the page title on a phone and sits in the sidebar on a desktop.
    await expect(
      page
        .getByText(/Good day/)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
  });

  test("owners and pets lists load and link to detail pages", async ({ page }) => {
    await page.goto("/owners");
    await expect(page.getByRole("heading", { level: 1, name: "Owners" })).toBeVisible();

    await page
      .getByRole("link", { name: /Carmela B\. Aquino/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Carmela");

    await page.goto("/pets");
    await expect(page.getByRole("heading", { level: 1, name: "Pets" })).toBeVisible();
    await page
      .getByRole("link", { name: /Bantay/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Bantay" })).toBeVisible();
    // Age is derived from birth_date, never stored. `exact` matters here —
    // a loose match also hits "User Man-age-ment" in the navigation.
    await expect(page.getByText("Age", { exact: true })).toBeVisible();
  });

  test("owner search narrows the list and reports no matches honestly", async ({ page }) => {
    await page.goto("/owners?q=Villanueva");
    await expect(page.getByText(/1 owner matching/)).toBeVisible();

    await page.goto("/owners?q=zzzzzznotarealname");
    await expect(page.getByRole("heading", { name: "No matches" })).toBeVisible();
  });

  test("a missing record shows not-found rather than an empty page", async ({ page }) => {
    const response = await page.goto("/pets/d0000000-0000-4000-8000-00000000ffff");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Record not found" })).toBeVisible();
  });
});

test.describe("authorization is enforced server-side, not by hiding links", () => {
  /**
   * These assert against the DESKTOP sidebar, so they force a desktop viewport
   * regardless of project.
   *
   * The reason is worth recording: the sidebar is `hidden lg:block`, and
   * Tailwind's `hidden` is `display: none`, which removes the element from the
   * accessibility tree. Role-based locators therefore find nothing at all on a
   * narrow viewport — not an invisible element, no element. Mobile navigation
   * is covered separately by the overflow-menu test.
   */
  const DESKTOP = { width: 1280, height: 900 };

  test("administrator gets privileged navigation links", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.setViewportSize(DESKTOP);
    await page.goto("/");
    await expect(page.getByRole("link", { name: "User Management" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Reports" })).toBeVisible();
  });

  test("field personnel get no privileged navigation links", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.setViewportSize(DESKTOP);
    await page.goto("/");
    await expect(page.getByRole("link", { name: "User Management" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Reports" })).toHaveCount(0);
    // ...but the destinations they DO hold are present.
    await expect(page.getByRole("link", { name: "Scan Tag" })).toBeVisible();
  });

  test("field personnel reaching a privileged route by URL are refused", async ({ page }) => {
    await viewAs(page, "field_personnel");

    // The point of this test: bypassing the hidden link changes nothing.
    for (const route of ["/users", "/reports", "/audit", "/map"]) {
      await page.goto(route);
      await expect(
        page.getByRole("heading", { name: "You do not have access" }),
        `${route} must refuse field personnel`,
      ).toBeVisible();
    }
  });

  test("veterinary staff reach the map but not user management", async ({ page }) => {
    await viewAs(page, "veterinary_staff");

    await page.goto("/map");
    await expect(page.getByRole("heading", { level: 1, name: "Household map" })).toBeVisible();

    await page.goto("/users");
    await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  });

  // Exact-household-location gating moved to location.spec.ts, which asserts
  // it on the raw HTML (the coordinates must be absent, not merely hidden) and
  // uses a petless household so a scan in a neighbouring test cannot unlock it.
  // The assertions that lived here were weaker and order-dependent.
});

test.describe("navigation reachability", () => {
  test("secondary destinations are reachable on mobile via the overflow menu", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    // The bottom bar holds only five primary destinations, so the rest must be
    // reachable from the account menu or they are unreachable on a phone.
    await page.getByRole("button", { name: "Account menu" }).click();
    await expect(page.getByRole("link", { name: "User Management" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Reports" })).toBeVisible();
  });

  test("the dev role switcher actually changes the session", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/");
    await expect(page.getByRole("link", { name: "User Management" })).toBeVisible();

    await page.getByLabel("View the app as").selectOption({ label: "Field Personnel" });
    await page.getByRole("button", { name: "Switch" }).click();

    await expect(page.getByRole("link", { name: "User Management" })).toHaveCount(0);
  });
});

test.describe("changing pages", () => {
  test("a slow page change shows that it is loading", async ({ page }) => {
    /*
      Hold the next page back long enough for the bar to be seen. Installed
      BEFORE the dashboard loads, because Next fetches a visible link's page in
      the background as soon as it renders, and a navigation that reuses that
      early fetch would otherwise not wait at all.
    */
    await page.route(/\/owners(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    await page.goto("/");

    await page.getByRole("link", { name: "Owners", exact: true }).first().click();
    await expect(page.getByTestId("navigation-progress")).toBeVisible();

    await expect(page.getByRole("heading", { level: 1, name: "Owners" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("navigation-progress")).toHaveCount(0);
  });
});

test.describe("record pages", () => {
  test("a pet's tab is titled with its name, an owner's is not", async ({ page }) => {
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");
    await expect(page).toHaveTitle("Bantay · IdentiPet");

    // A household's full name must not land in browser history.
    await page.getByRole("link", { name: /View owner and household record/ }).click();
    await expect(page).toHaveTitle("Household record · IdentiPet");
  });

  test("a pet's page prints as the record, without the application around it", async ({ page }) => {
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");
    await expect(page.getByRole("button", { name: "Print" })).toBeVisible();
    await expect(page.getByText(/Printed from IdentiPet/)).toBeHidden();

    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();
    await expect(page.getByText(/Printed from IdentiPet/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Print" })).toBeHidden();
    await expect(page.getByRole("link", { name: "Your account" })).toBeHidden();
  });
});

test.describe("tag scanning", () => {
  test("explains that Web NFC is unavailable and offers the code fallback", async ({ page }) => {
    // Chromium on desktop has no NDEFReader, which is exactly the case field
    // staff hit on a non-Android device.
    await page.goto("/scan");

    // The code entry is the way through, and it is present.
    await expect(page.getByLabel("Tag ID", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Look up" })).toBeVisible();

    // A control that cannot work is not offered at all. Showing a disabled
    // "Start NFC scan" here would invite someone to press it and conclude the
    // tag is broken.
    await expect(page.getByRole("button", { name: "Start NFC scan" })).toHaveCount(0);

    // And the reason is stated, rather than the absence being left unexplained.
    await expect(page.getByText(/Web NFC/)).toBeVisible();
    await expect(page.getByText(/Tapping a tag needs Web NFC, in Chrome on Android/)).toBeVisible();
  });

  test("blames an insecure connection, not the browser, when that is the reason", async ({
    page,
  }) => {
    /*
      The first physical tag test hit this: Chrome on an Android phone, on the
      development server's plain-http LAN address, was told NFC "runs only in
      Chrome on Android". Chrome hides NDEFReader from insecure pages, so the
      browser looked unsupported when it was the connection that was not.
    */
    await page.addInitScript(() => {
      Object.defineProperty(window, "isSecureContext", { get: () => false });
    });
    await page.goto("/scan");

    await expect(page.getByRole("button", { name: "Start NFC scan" })).toHaveCount(0);
    await expect(page.getByText(/not on a secure connection/)).toBeVisible();
    await expect(page.getByText(/runs only in Chrome on Android/)).toHaveCount(0);
  });

  /*
    A collar read over NFC that belongs to a pet goes straight to its profile.
    Playwright has no Web NFC, so the read comes from a stand-in carrying
    Bantay's seeded code. A TYPED code keeps the result card — the test below.
  */
  test("a pet's tag read over NFC opens its profile", async ({ page }) => {
    await page.addInitScript(() => {
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener() {}
        async write() {}
        async scan() {
          setTimeout(() => {
            const data = new TextEncoder().encode("identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90");
            for (const handler of this.handlers.reading ?? []) {
              handler({ message: { records: [{ recordType: "text", encoding: "utf-8", data }] } });
            }
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });

    await page.goto("/scan");
    await page.getByRole("button", { name: "Start NFC scan" }).click();

    await expect(page).toHaveURL(/\/pets\/d0000000-0000-4000-8000-000000000001\?scanned=1$/);
    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();
    await expect(page.getByText("Found by scanning its collar tag.")).toBeVisible();

    await page.getByRole("link", { name: "Scan another tag" }).click();
    await expect(page).toHaveURL(/\/scan$/);
  });

  /*
    Once the site holds NFC permission the scan page listens on arrival, so a
    tag held to the phone is read here instead of by Android's own tag screen.
  */
  test("with NFC permission already granted, the scan page reads a tag without a tap", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const query = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = ((descriptor: PermissionDescriptor) =>
        descriptor.name === ("nfc" as PermissionName)
          ? Promise.resolve({ state: "granted" } as PermissionStatus)
          : query(descriptor)) as typeof navigator.permissions.query;

      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener() {}
        async write() {}
        async scan() {
          setTimeout(() => {
            const data = new TextEncoder().encode("identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90");
            for (const handler of this.handlers.reading ?? []) {
              handler({ message: { records: [{ recordType: "text", encoding: "utf-8", data }] } });
            }
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });

    await page.goto("/scan");
    // No button is pressed.
    await expect(page).toHaveURL(/\/pets\/d0000000-0000-4000-8000-000000000001\?scanned=1$/);
  });

  test("resolves a known tag code to a pet", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill("a1b2c3d4e5f60718293a4b5c6d7e8f90");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open full profile" })).toBeVisible();
  });

  test("reports an unknown tag without leaking a hint", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill("00000000000000000000000000000000");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "No tag has this ID" })).toBeVisible();
  });

  test("reports a replaced tag as inactive", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill("11223344556677889900aabbccddeeff");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Tag is no longer active" })).toBeVisible();
    await expect(page.getByText(/replaced by a newer one/)).toBeVisible();
  });

  test("reports a malformed code with a specific reason", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill("this-is-not-a-tag");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Not a tag ID" })).toBeVisible();
    await expect(page.getByText(/looks like CDO-000123/)).toBeVisible();
  });

  test("omits owner contact from the scan result for field personnel", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill("a1b2c3d4e5f60718293a4b5c6d7e8f90");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();
    await expect(page.getByText("Owner contact details are not included")).toBeVisible();
    // The contact number must be absent from the page entirely — not merely
    // rendered and visually hidden.
    await expect(page.getByText("+63 917 555 0101")).toHaveCount(0);
  });
});

/**
 * A browser that has never used the role switcher.
 *
 * Every other test calls viewAs() first, so none of them exercises a first
 * visit. That gap hid a real defect: page rendering fell back to administrator
 * when no cookie was set, while API routes correctly refused a request with no
 * credential — so the whole application rendered as an administrator and every
 * API call those pages made returned 401. Photo upload was the first
 * browser-driven API feature built, and it simply did not work until you
 * switched roles once.
 */
test.describe("a first visit, with no cookie", () => {
  test("gets an explicit session, so pages and API routes agree", async ({ browser }) => {
    // A context of its own: the default fixture may carry cookies from earlier
    // navigation within the same test.
    const context = await browser.newContext();
    const page = await context.newPage();

    try {
      await page.goto("/");

      const named = (await context.cookies()).find((c) => c.name === "identipet_dev_role");
      expect(named, "a first visit should be given an explicit dev session").toBeDefined();

      // The real assertion: an API call from that page succeeds. Before the
      // proxy existed this returned 401 while the page above rendered fine.
      const response = await page.request.get("/api/reports/owners");
      expect(response.status()).toBe(200);
    } finally {
      await context.close();
    }
  });

  /**
   * Every API route, with no credential at all.
   *
   * Listed one by one rather than looped over a wildcard, so adding a route
   * means adding a line here and thinking about it.
   *
   * This is the check that was missing. `/api/reports/owners` and
   * `/api/map/households` both returned 200 — the entire owner register, with
   * exact coordinates, to a request carrying nothing — and no test noticed,
   * because every other test authenticates before it does anything.
   */
  test("no API route answers a caller with no credential", async ({ request }) => {
    const calls: { name: string; status: number }[] = [
      {
        name: "GET /api/reports/owners",
        status: (await request.get("/api/reports/owners")).status(),
      },
      {
        name: "GET /api/map/households",
        status: (
          await request.get("/api/map/households?west=124.5&south=8.4&east=124.8&north=8.6")
        ).status(),
      },
      {
        name: "GET /api/photos/<id>",
        status: (await request.get(`/api/photos/${"0".repeat(32)}`)).status(),
      },
      {
        name: "POST /api/scan/resolve",
        status: (
          await request.post("/api/scan/resolve", { data: { payload: "identipet:v1:x" } })
        ).status(),
      },
    ];

    for (const call of calls) {
      expect(call.status, `${call.name} must refuse an anonymous caller`).toBe(401);
    }

    // Sync validates its body first, so either answer proves it did not act.
    const sync = await request.post("/api/sync", { data: { operations: [] } });
    expect([400, 401]).toContain(sync.status());
  });

  test("and none of them leaks data in the refusal", async ({ request }) => {
    const reports = await request.get("/api/reports/owners");
    const map = await request.get("/api/map/households?west=124.5&south=8.4&east=124.8&north=8.6");

    // A 401 whose body still carried the register would be no better.
    for (const body of [await reports.text(), await map.text()]) {
      expect(body).not.toContain("Carmela");
      expect(body).not.toContain("124.63");
    }
  });
});
