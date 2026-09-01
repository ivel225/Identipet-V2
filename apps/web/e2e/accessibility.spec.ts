import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

/**
 * Automated accessibility audit.
 *
 * Scope and honesty: axe catches roughly a third of WCAG issues. A clean run
 * here does NOT mean the app is accessible — it means the machine-checkable
 * subset is clean. Keyboard order, focus management, screen-reader phrasing and
 * whether an error message actually helps still need a person.
 *
 * What it does catch reliably is the stuff that is embarrassing to ship and
 * easy to regress: contrast, missing labels, unlabelled controls, broken
 * heading order, duplicate landmarks.
 *
 * Standard: WCAG 2.1 A and AA, which is the bar for a public-sector tool.
 */

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: role, url: "http://localhost:3000" }]);
}

async function audit(page: Page) {
  return new AxeBuilder({ page }).withTags(WCAG).analyze();
}

/** Readable failure output — the default dump is unusable in a terminal. */
function describe(violations: Awaited<ReturnType<typeof audit>>["violations"]): string {
  return violations
    .map(
      (v) =>
        `\n[${v.impact}] ${v.id}: ${v.help}\n  ${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join("\n  ")}`,
    )
    .join("\n");
}

const ADMIN_ROUTES = [
  ["dashboard", "/"],
  ["owners list", "/owners"],
  ["owner detail", "/owners/c0000000-0000-4000-8000-000000000001"],
  ["owner create", "/owners/new"],
  ["pets list", "/pets"],
  ["pet detail", "/pets/d0000000-0000-4000-8000-000000000001"],
  ["pet create", "/pets/new"],
  ["scan", "/scan"],
  ["map", "/map"],
  ["reports", "/reports"],
  ["audit log", "/audit"],
  ["user management", "/users"],
  ["offline fallback", "/offline"],
] as const;

test.describe("WCAG 2.1 AA — administrator routes", () => {
  for (const [name, path] of ADMIN_ROUTES) {
    test(name, async ({ page }) => {
      await viewAs(page, "administrator");
      await page.goto(path);
      // The map needs its style before the canvas is meaningful to audit.
      if (path === "/map") await page.waitForTimeout(2500);

      const { violations } = await audit(page);
      expect(violations, describe(violations)).toEqual([]);
    });
  }
});

test.describe("WCAG 2.1 AA — other roles see different UI", () => {
  test("field personnel dashboard", async ({ page }) => {
    // A different role renders different controls and different empty states,
    // so auditing only the administrator view leaves most of the app unchecked.
    await viewAs(page, "field_personnel");
    await page.goto("/");

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });

  test("permission-denied state", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/reports");

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });

  test("veterinary staff pet detail, with tag and vaccination controls", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });
});

test.describe("WCAG 2.1 AA — forms in their error state", () => {
  test("owner form showing validation errors", async ({ page }) => {
    // An error state is where labelling and aria-describedby usually break, and
    // it is the state a stressed user is most likely to be looking at.
    await viewAs(page, "administrator");
    await page.goto("/owners/new");
    await page.getByRole("button", { name: "Create owner" }).click();
    await expect(page.getByText("First name is required")).toBeVisible();

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });

  test("vaccination form expanded", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");
    await page.getByRole("button", { name: "Add vaccination" }).click();

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });
});
