import { test, expect, type Page } from "@playwright/test";
import { OTHER_VACCINE } from "@identipet/domain";
import { APP_ORIGIN } from "./support/origins";

/**
 * CSV exports and the audit trail.
 *
 * An export is the highest-leverage read in the app: one request, the whole
 * register, and it leaves the system in a file nobody can revoke. These tests
 * are mostly about who may do it and what the file is allowed to contain.
 */

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

test("pages report downloads on the server while preserving filters", async ({ page }) => {
  await viewAs(page, "administrator");
  await page.goto("/reports?year=2026&pageSize=2");
  const pager = page.getByRole("navigation", { name: "reports pages" });
  await expect(pager).toContainText(/Showing 1.*2 of 3 reports/);
  await expect(page.getByRole("heading", { name: "Pet register", exact: true })).toHaveCount(0);
  await pager.getByRole("link", { name: "Page 2", exact: true }).click();
  await expect(page).toHaveURL(/[?&]page=2/);
  await expect(page.getByRole("link", { name: "Download CSV for Pet register" })).toHaveAttribute(
    "href",
    "/api/reports/pets?year=2026",
  );
  await page.reload();
  await expect(pager).toContainText(/Showing 3.*of 3 reports/);
});

test.describe("who may export", () => {
  test("administrators may", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get("/api/reports/owners");

    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/csv");
    expect(response.headers()["content-disposition"]).toContain("attachment");
    // A snapshot of PII must not sit in a shared cache.
    expect(response.headers()["cache-control"]).toContain("no-store");
  });

  test("veterinary staff may NOT — export is not part of clinical work", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    const response = await page.request.get("/api/reports/owners");
    expect(response.status()).toBe(403);
  });

  test("field personnel may not", async ({ page }) => {
    await viewAs(page, "field_personnel");
    const response = await page.request.get("/api/reports/owners");
    expect(response.status()).toBe(403);
  });

  test("the reports page refuses without the capability", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  });

  test("an unknown report is a 404, not an empty file", async ({ page }) => {
    await viewAs(page, "administrator");
    const response = await page.request.get("/api/reports/everything");
    expect(response.status()).toBe(404);
  });
});

test.describe("what the file contains", () => {
  test("owner export carries coordinates for an entitled requester", async ({ page }) => {
    await viewAs(page, "administrator");
    const csv = await (await page.request.get("/api/reports/owners")).text();

    expect(csv.replace(/^\uFEFF/, "").split("\r\n")[0]).toBe(
      "full_name,barangay,pet_count,has_household_location,longitude,latitude,registered_on",
    );
    expect(csv).toContain("Carmela B. Aquino");
    // Administrators hold view_exact_location.
    expect(csv).toContain("124.63");
    expect(csv).not.toContain("restricted");
  });

  test("starts with a byte-order mark and uses CRLF", async ({ page }) => {
    await viewAs(page, "administrator");
    const csv = await (await page.request.get("/api/reports/pets")).text();

    expect(csv.replace(/^\uFEFF/, "").split("\r\n")[0]).toBe(
      "name,species,breed,sex,age,owner_name,barangay,has_active_tag,registered_on",
    );
    // Without the BOM, Excel on Windows mangles accented names.
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("\r\n");
  });

  test("the vaccinations-due report lists only what needs action", async ({ page }) => {
    await viewAs(page, "administrator");
    const csv = await (await page.request.get("/api/reports/vaccinations-due")).text();

    expect(csv.replace(/^\uFEFF/, "").split("\r\n")[0]).toBe(
      "pet_name,species,owner_name,barangay,vaccination_status,earliest_next_due",
    );
    // Rocky is seeded overdue; a pet that is up to date must not appear.
    expect(csv).toContain("Rocky");
    for (const line of csv.split("\r\n").slice(1).filter(Boolean)) {
      expect(line).toMatch(/overdue|due soon/);
    }
  });

  test("pet export derives age rather than exporting a stored one", async ({ page }) => {
    await viewAs(page, "administrator");
    const csv = await (await page.request.get("/api/reports/pets")).text();

    expect(csv).toContain("age");
    // Derived at export time, so it reads as a human duration.
    expect(csv).toMatch(/\d+ (year|month)/);
  });
});

test.describe("exports are audited", () => {
  test("an export appears in the audit log with its row count", async ({ page }) => {
    await viewAs(page, "administrator");

    await page.request.get("/api/reports/owners");

    await page.goto("/audit");
    // Scoped to THIS report: other export tests run in parallel against the
    // same server, so matching only on "Report exported" picks up whichever
    // export happened to be most recent.
    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Report exported" })
      .filter({ hasText: /report:\s*owners/ })
      .first();
    await expect(entry).toBeVisible();
    // An export that leaves no trace is indistinguishable from a leak.
    await expect(entry).toContainText("rows");
  });
});

test.describe("the audit trail records changes", () => {
  test("a vaccination correction is logged with its reason", async ({ page }, testInfo) => {
    await viewAs(page, "veterinary_staff");
    const name = `Audit${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
      .toString(36)
      .slice(2, 7)}`;
    const reason = "Recorded against the wrong animal at the clinic.";

    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");
    await page.getByRole("button", { name: "Add vaccination" }).click();
    // The Vaccine field is a species-filtered select. A name invented for this
    // test is not in the catalog, so it goes through the "Other" escape hatch.
    await page.getByRole("combobox", { name: "Vaccine" }).selectOption(OTHER_VACCINE);
    await page.getByRole("textbox", { name: "Vaccine name" }).fill(name);
    await page.getByLabel("Date administered").fill("2026-07-05");
    await page.locator("form").getByRole("button", { name: "Add vaccination" }).click();

    const row = page
      .getByTestId("vaccination-record")
      .filter({ hasText: name })
      .filter({ visible: true });
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: /^View / }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Correct this record" }).click();

    const form = page.locator("form").filter({ hasText: "Reason for the correction" });
    await form.getByLabel("Reason for the correction").fill(reason);
    await form.getByRole("button", { name: "Record correction" }).click();
    await expect(page.getByText(/retained for audit/)).toBeVisible();

    await viewAs(page, "administrator");
    await page.goto("/audit");

    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Vaccination corrected" })
      .first();
    await expect(entry).toBeVisible();
    await expect(entry).toContainText(reason);
  });

  test("sensitive VALUES never reach the log", async ({ page, request }, testInfo) => {
    await viewAs(page, "administrator");

    // Its OWN owner. An earlier version of this test edited the seeded
    // household and broke location.spec.ts, which asserts against those exact
    // seeded coordinates — cross-spec interference through shared server state.
    const label = `AuditLoc${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
      .toString(36)
      .slice(2, 7)}`;
    const created = await request.post("/api/sync", {
      headers: { "x-identipet-dev-role": "administrator" },
      data: {
        operations: [
          {
            clientOperationId: crypto.randomUUID(),
            entity: "owner_draft",
            capturedAt: 1_756_000_000_000,
            payload: {
              firstName: "Audit",
              middleName: "",
              lastName: label,
              contactNumber: "",
              email: "",
              addressLine: "",
              barangayId: "",
            },
          },
        ],
      },
    });
    const ownerId = (await created.json()).outcomes[0].entityId;

    async function recordLocation(longitude: string, latitude: string) {
      await page.goto(`/owners/${ownerId}`);
      await page.getByRole("button", { name: "Enter coordinates" }).click();
      await page.getByLabel("Longitude").fill(longitude);
      await page.getByLabel("Latitude").fill(latitude);
      await page.getByLabel(/household was asked and agreed/).check();
      await page.getByRole("button", { name: "Record location" }).click();
      await expect(page.getByText(/needs verifying/)).toBeVisible();
    }

    // Capture, then CHANGE. The update path is the one that carries a "before"
    // value, so it is where a leak would actually show up.
    await recordLocation("124.611111", "8.511111");
    await recordLocation("124.655555", "8.555555");

    const response = await page.goto("/audit");
    const html = (await response?.text()) ?? "";

    // The log says a location changed; it must not say to what. Viewing this
    // log is a lower bar than viewing an exact location, so recording the
    // values would route around that gate entirely.
    expect(html).toContain("Location changed");
    // Neither the new values nor the ones they replaced.
    expect(html).not.toContain("124.655555");
    expect(html).not.toContain("8.555555");
    expect(html).not.toContain("124.611111");
    expect(html).not.toContain("8.511111");
  });
});
