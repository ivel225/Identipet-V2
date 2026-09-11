import { test, expect } from "@playwright/test";
import { statePath } from "./support/accounts";

/**
 * Creating a staff account, against the two systems it actually spans.
 *
 * This is the one feature in the application that needs both Supabase clients
 * in a single function: the ADMIN client for the `auth.users` row, because
 * Supabase Auth owns that table and no application role may write it, and the
 * CALLER'S OWN client for the `public.profiles` row, so `profiles_admin_insert`
 * decides whether this person may create staff rather than the application
 * deciding for it.
 *
 * On fixtures none of that exists. There is no auth service, no policy and no
 * second system — `createStaffAccount` pushes an object onto an array and
 * invents a password nothing can be signed in with. The fixtures tests cover
 * the form and the refusals, and can say nothing about whether an account this
 * application creates can be used.
 *
 * That gap is not theoretical in this area. Permission exceptions — the
 * neighbouring feature, on the neighbouring table — had never recorded a row
 * against PostgreSQL at all, and every fixtures test of them passed
 * throughout. See HANDOFF.md §12.0.
 */

/** Unique per run: these rows persist until somebody resets the database. */
function newStaff() {
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  return {
    name: `Rufino Dela Peña ${stamp}`,
    email: `rufino.${stamp}@cdo.local`,
  };
}

/**
 * Handed from the creating test to the signing-in test.
 *
 * Module state between tests is usually a smell. It is sound here for a
 * specific reason: this suite is `fullyParallel: false` with `workers: 1`,
 * because it shares one database — so these two run in order, in this process.
 * The alternative was a second browser context inside one test, which hung on
 * a relative navigation and took two runs to diagnose. Two tests that each do
 * one thing are easier to read and easier to fail usefully.
 */
let created: { name: string; email: string; password: string } | null = null;

test.describe("an administrator creating an account", () => {
  test.use({ storageState: statePath("administrator") });

  test("is shown a one-time password, once", async ({ page }) => {
    const staff = newStaff();

    await page.goto("/users");
    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByLabel("Name").fill(staff.name);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Role").selectOption("veterinary_staff");
    await page
      .getByLabel("Reason")
      .fill("New veterinarian joining the pilot for its second month.");

    await page.getByRole("button", { name: "Create account" }).click();

    const secret = page.getByLabel(`One-time password for ${staff.email}`);
    await expect(secret).toBeVisible();

    const password = (await secret.textContent())?.trim() ?? "";
    expect(password).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);

    // The person is in the register, with the role they were given.
    await expect(page.getByRole("listitem").filter({ hasText: staff.name }).first()).toContainText(
      "Veterinary Staff",
    );

    created = { ...staff, password };
  });

  test("refuses a duplicate address and leaves no half-created account behind", async ({
    page,
  }) => {
    const staff = newStaff();

    await page.goto("/users");
    await page.getByRole("button", { name: "Add account" }).click();

    await page.getByLabel("Name").fill(staff.name);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Reason").fill("First registration of this staff member.");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByLabel(`One-time password for ${staff.email}`)).toBeVisible();

    const before = await page.getByRole("listitem").count();

    // A different person, the same address.
    await page.getByLabel("Name").fill(`${staff.name} (second)`);
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByLabel("Reason").fill("Deliberate duplicate, to check the refusal is clean.");
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(
      page.locator("form").filter({ hasText: "Create account" }).getByRole("alert"),
    ).toContainText(/already exists/);

    /*
      Nothing left behind. The auth user IS created before the profile insert is
      attempted, so a clean refusal depends on the compensating delete having
      run — the same path that was fault-injected by hand, see HANDOFF.md §10.8.
      A leaked `auth.users` row is an account that can authenticate and is
      nobody.
    */
    await expect(page.getByRole("listitem")).toHaveCount(before);
  });
});

/**
 * The assertion the fixtures suite cannot make.
 *
 * Everything above would pass against a backend that created nothing and
 * returned a plausible string — which is close to what the fixtures backend
 * does, deliberately. Signing in is what proves the `auth.users` row and the
 * `profiles` row both exist, are linked, and carry the credential the screen
 * displayed exactly once.
 */
test.describe("the account that was just created", () => {
  // No storageState: this is somebody arriving at the sign-in form.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("can sign in with the password the screen showed", async ({ page }) => {
    expect(created, "the creating test must run first — this suite is serial").not.toBeNull();
    const staff = created!;

    await page.goto("/sign-in");
    await page.getByLabel("Email address").fill(staff.email);
    await page.getByRole("textbox", { name: "Password", exact: true }).fill(staff.password);
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByText(staff.name, { exact: false }).first()).toBeVisible({
      timeout: 20_000,
    });

    /*
      And as the role they were given, not a default. A profile row that landed
      with the wrong role would sign in perfectly well and see the wrong
      application.
    */
    await expect(page.getByText("Veterinary Staff", { exact: false }).first()).toBeVisible();
  });
});
