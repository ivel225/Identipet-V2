import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * The possible-duplicate warning.
 *
 * Two records for one household mean two rabies histories for the same animals
 * and a coverage figure that overstates the pilot. Merging them afterwards
 * means deciding which vaccination record is real.
 *
 * Surnames here are deliberately NOT fixture surnames. Owner search matches on
 * substrings, so creating a second "Villanueva" changed the count another spec
 * asserts exactly.
 *
 * The check used to compare first and last name for exact equality, which
 * caught only the case nobody makes — retyping a name perfectly — and missed
 * every case people do make. It now runs the same trigram similarity that
 * PostgreSQL's pg_trgm computes, so moving it into a `similarity()` query
 * against the index from migration 002 flags the same households.
 */

const ADMIN_HEADER = { "x-identipet-dev-role": "administrator" };
const SEEDED_CARMELA = "/owners/c0000000-0000-4000-8000-000000000001";

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/** A per-run suffix. The in-memory store survives between runs on a reused server. */
function unique(testInfo: { testId: string }) {
  return `${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

async function createOwner(
  request: APIRequestContext,
  firstName: string,
  lastName: string,
): Promise<string> {
  const res = await request.post("/api/sync", {
    headers: ADMIN_HEADER,
    data: {
      operations: [
        {
          clientOperationId: crypto.randomUUID(),
          entity: "owner_draft",
          capturedAt: 1_756_000_000_000,
          payload: {
            firstName,
            middleName: "",
            lastName,
            contactNumber: "",
            email: "",
            addressLine: "",
            barangayId: "",
          },
        },
      ],
    },
  });
  return (await res.json()).outcomes[0].entityId;
}

const warning = (page: Page) => page.getByRole("status").filter({ hasText: "Possible duplicate" });

test.describe("what gets flagged", () => {
  test("an identical name is flagged and labelled as identical", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto(SEEDED_CARMELA);

    // Two seeded households share this name exactly.
    await expect(warning(page)).toBeVisible();
    await expect(warning(page)).toContainText("identical name");
  });

  test("a one-letter typo is flagged — the case the old exact match missed", async ({
    page,
    request,
  }, testInfo) => {
    const suffix = unique(testInfo);
    await createOwner(request, "Carmela", `Tabor${suffix}`);
    const typo = await createOwner(request, "Carmella", `Tabor${suffix}`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${typo}`);

    await expect(warning(page)).toBeVisible();
    await expect(warning(page)).toContainText(`Carmela Tabor${suffix}`);
    // A near miss is not an identical name, and saying so would make the
    // warning look broken to anyone reading the two names side by side.
    await expect(warning(page)).not.toContainText("identical name");
  });

  test("a transposed pair of letters is flagged", async ({ page, request }, testInfo) => {
    const suffix = unique(testInfo);
    await createOwner(request, "Marites", `Quirino${suffix}`);
    const transposed = await createOwner(request, "Marites", `Quirnio${suffix}`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${transposed}`);

    await expect(warning(page)).toBeVisible();
    await expect(warning(page)).toContainText(`Quirino${suffix}`);
  });

  test("a hyphenated surname matches its spaced form", async ({ page, request }, testInfo) => {
    const suffix = unique(testInfo);
    await createOwner(request, "Rosa", `San Pedro${suffix}`);
    const hyphenated = await createOwner(request, "Rosa", `San-Pedro${suffix}`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${hyphenated}`);

    await expect(warning(page)).toBeVisible();
  });
});

test.describe("what does not get flagged", () => {
  test("an unrelated household is left alone", async ({ page, request }, testInfo) => {
    const id = await createOwner(request, "Teodoro", `Larrazabal${unique(testInfo)}`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${id}`);

    // A warning that fires on everything is a warning nobody reads.
    await expect(warning(page)).toHaveCount(0);
  });

  test("an archived household does not raise a warning it cannot act on", async ({
    page,
    request,
  }, testInfo) => {
    const suffix = unique(testInfo);
    const first = await createOwner(request, "Belen", `Yulo${suffix}`);
    const second = await createOwner(request, "Belen", `Yulo${suffix}`);

    await viewAs(page, "administrator");
    await page.goto(`/owners/${second}`);
    await expect(warning(page)).toBeVisible();

    // Archive the other one. It no longer appears in any list, so pointing at
    // it as a possible duplicate gives staff nothing they can do.
    await page.goto(`/owners/${first}`);
    await page.getByRole("button", { name: "Archive this owner" }).click();
    await page.getByLabel("Reason").fill("Duplicate of an existing household record.");
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByText("This record is archived")).toBeVisible({ timeout: 15_000 });

    await page.goto(`/owners/${second}`);
    await expect(warning(page)).toHaveCount(0);
  });
});

test.describe("the warning is advice, not a gate", () => {
  test("a household with a duplicate name still saves", async ({ page, request }, testInfo) => {
    const suffix = unique(testInfo);
    await createOwner(request, "Ignacio", `Zamora${suffix}`);

    // Genuine same-name households exist. Refusing the registration teaches
    // field staff to misspell names to get past the check.
    const second = await createOwner(request, "Ignacio", `Zamora${suffix}`);
    expect(second).toBeTruthy();

    await viewAs(page, "administrator");
    await page.goto(`/owners/${second}`);

    await expect(warning(page)).toBeVisible();
    // The record exists and is usable, warning or not.
    await expect(page.getByRole("heading", { name: `Ignacio Zamora${suffix}` })).toBeVisible();
  });
});
