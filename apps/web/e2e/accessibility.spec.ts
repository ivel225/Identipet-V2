import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { APP_ORIGIN } from "./support/origins";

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
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

async function audit(page: Page) {
  /*
    Wait for the document to be settled before scanning.

    axe reads the DOM as it finds it. Run mid-navigation it reports things that
    are true for a few milliseconds and false thereafter — a missing <title>
    while the next document is still assembling, most often. That produced an
    intermittent `document-title` failure on a test that archives a record and
    re-renders, which is a flake in the harness rather than a defect in the
    page, and a flaky audit is one people learn to re-run instead of read.
  */
  await page.waitForLoadState("domcontentloaded");
  await expect.poll(async () => (await page.title()).length, { timeout: 5_000 }).toBeGreaterThan(0);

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
  ["system performance", "/reports/system-performance"],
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
    await page.getByRole("button", { name: "Register owner" }).click();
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

/**
 * States reached only by interacting.
 *
 * A route audit sees a component in its resting state. These panels differ
 * structurally once opened — new labelled controls, a new heading level, a
 * status region — and that is exactly where labels and heading order get
 * broken. Each builds its own record so archiving here cannot disturb the
 * fixtures other specs assert against.
 */
test.describe("WCAG 2.1 AA — states reached by interacting", () => {
  async function makeOwner(request: APIRequestContext, lastName: string): Promise<string> {
    const res = await request.post("/api/sync", {
      headers: { "x-identipet-dev-role": "administrator" },
      data: {
        operations: [
          {
            clientOperationId: crypto.randomUUID(),
            entity: "owner_draft",
            capturedAt: 1_756_000_000_000,
            payload: {
              firstName: "Axe",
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

  function label(testInfo: { testId: string }) {
    return `Axe${testInfo.testId.replace(/[^a-zA-Z0-9]/g, "").slice(-5)}${Math.random()
      .toString(36)
      .slice(2, 7)}`;
  }

  /** A pet with a photograph, built here so no other spec's fixture is touched. */
  async function makePetWithPhoto(request: APIRequestContext, lastName: string): Promise<string> {
    const ownerRef = crypto.randomUUID();
    const res = await request.post("/api/sync", {
      headers: { "x-identipet-dev-role": "administrator" },
      data: {
        operations: [
          {
            clientOperationId: ownerRef,
            entity: "owner_draft",
            capturedAt: 1_756_000_000_000,
            payload: {
              firstName: "Axe",
              middleName: "",
              lastName,
              contactNumber: "",
              email: "",
              addressLine: "",
              barangayId: "",
            },
          },
          {
            clientOperationId: crypto.randomUUID(),
            entity: "pet_draft",
            capturedAt: 1_756_000_000_001,
            ownerClientOperationId: ownerRef,
            payload: {
              name: `${lastName}Dog`,
              species: "dog",
              breed: "",
              sex: "male",
              color: "",
              birthDate: "",
              distinguishingMarks: "",
            },
          },
        ],
      },
    });
    const petId = (await res.json()).outcomes[1].entityId as string;

    // A minimal valid JPEG. The bytes only have to survive the sanitiser.
    const jpeg = Buffer.from([
      0xff, 0xd8, 0xff, 0xdb, 0x00, 0x05, 0x00, 0x01, 0x02, 0xff, 0xc0, 0x00, 0x08, 0x08, 0x00,
      0x10, 0x00, 0x10, 0x01, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa,
      0xff, 0xd9,
    ]);
    await request.post(`/api/pets/${petId}/photo`, {
      headers: { "x-identipet-dev-role": "administrator", "content-type": "image/jpeg" },
      data: jpeg,
    });
    return petId;
  }

  test("the vaccine picker's free-text branch", async ({ page }) => {
    // Choosing "Other" reveals a second labelled input next to the select.
    // Two controls for one concept is where a missing label usually appears.
    await viewAs(page, "veterinary_staff");
    await page.goto("/pets/d0000000-0000-4000-8000-000000000001");
    await page.getByRole("button", { name: "Add vaccination" }).click();
    await page.getByRole("combobox", { name: "Vaccine" }).selectOption("__other__");
    await expect(page.getByRole("textbox", { name: "Vaccine name" })).toBeVisible();

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });

  test("the archive panel, open", async ({ page, request }, testInfo) => {
    const ownerId = await makeOwner(request, label(testInfo));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Archive this owner" }).click();
    await expect(page.getByLabel("Reason")).toBeVisible();

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });

  test("a pet record showing a photograph", async ({ page, request }, testInfo) => {
    // The image needs an alt text that says what it is, and the upload control
    // is a styled <label> wrapping a visually-hidden input — a pattern that is
    // easy to build so that a keyboard user can never reach it.
    const petId = await makePetWithPhoto(request, label(testInfo));

    await viewAs(page, "administrator");
    await page.goto(`/pets/${petId}`);
    await expect(page.getByRole("img", { name: /photographed for identification/ })).toBeVisible();

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });

  test("an archived record", async ({ page, request }, testInfo) => {
    const ownerId = await makeOwner(request, label(testInfo));

    await viewAs(page, "administrator");
    await page.goto(`/owners/${ownerId}`);
    await page.getByRole("button", { name: "Archive this owner" }).click();
    await page.getByLabel("Reason").fill("Registered in error during a training session.");
    await page.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(page.getByText("This record is archived")).toBeVisible();

    const { violations } = await audit(page);
    expect(violations, describe(violations)).toEqual([]);
  });
});
