import { test, expect, type Page } from "@playwright/test";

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
      url: "http://localhost:3000",
    },
  ]);
}

test.describe("application shell", () => {
  test("dashboard renders with navigation", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Good day");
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

  test("exact household location is hidden from field personnel", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/owners/c0000000-0000-4000-8000-000000000001");
    await expect(page.getByText("Exact location hidden")).toBeVisible();
  });

  test("administrators are told the location exists and how it is sourced", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/owners/c0000000-0000-4000-8000-000000000001");
    await expect(page.getByText("Exact location hidden")).toHaveCount(0);
    await expect(page.getByText("Source", { exact: true })).toBeVisible();
  });
});

test.describe("navigation reachability", () => {
  test("secondary destinations are reachable on mobile via the overflow menu", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    // The bottom bar holds only five primary destinations, so the rest must be
    // reachable from the header menu or they are unreachable on a phone.
    const more = page.getByRole("group").filter({ hasText: "More" }).first();
    await more.getByText("More").click();
    await expect(more.getByRole("link", { name: "User Management" })).toBeVisible();
    await expect(more.getByRole("link", { name: "Reports" })).toBeVisible();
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

test.describe("tag scanning", () => {
  test("explains that Web NFC is unavailable and offers the code fallback", async ({ page }) => {
    // Chromium on desktop has no NDEFReader, which is exactly the case field
    // staff hit on a non-Android device.
    await page.goto("/scan");
    await expect(page.getByText("NFC scanning is not available in this browser")).toBeVisible();
    await expect(page.getByLabel("Tag code")).toBeVisible();
  });

  test("resolves a known tag code to a pet", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag code").fill("a1b2c3d4e5f60718293a4b5c6d7e8f90");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open full profile" })).toBeVisible();
  });

  test("reports an unknown tag without leaking a hint", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag code").fill("00000000000000000000000000000000");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Tag not recognised" })).toBeVisible();
  });

  test("reports a replaced tag as inactive", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag code").fill("11223344556677889900aabbccddeeff");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Tag is no longer active" })).toBeVisible();
    await expect(page.getByText(/replaced by a newer one/)).toBeVisible();
  });

  test("reports a malformed code with a specific reason", async ({ page }) => {
    await page.goto("/scan");
    await page.getByLabel("Tag code").fill("this-is-not-a-tag");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Unreadable tag" })).toBeVisible();
  });

  test("omits owner contact from the scan result for field personnel", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/scan");
    await page.getByLabel("Tag code").fill("a1b2c3d4e5f60718293a4b5c6d7e8f90");
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();
    await expect(page.getByText("Owner contact details are not included")).toBeVisible();
    // The contact number must be absent from the page entirely — not merely
    // rendered and visually hidden.
    await expect(page.getByText("+63 917 555 0101")).toHaveCount(0);
  });
});
