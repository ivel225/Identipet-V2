import { inflateRawSync } from "node:zlib";
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { PERFORMANCE_CSV_HEADERS } from "@identipet/domain";
import { APP_ORIGIN } from "./support/origins";

/**
 * Three features that report on the register:
 *
 *   * the dashboard's registrations by month and year, archived kept apart;
 *   * the CSV exports' barangay / year / month filters, sorted by barangay,
 *     with archived records included and marked;
 *   * performance testing — timed scans recorded and exported, failures too.
 */

const ROLE = "x-identipet-dev-role";
const ADMIN = { [ROLE]: "administrator" };
const STAFF = { [ROLE]: "veterinary_staff" };
const CARMEN = "b1000000-0000-4000-8000-000000000001";
const LAPASAN = "b1000000-0000-4000-8000-000000000002";
const KNOWN_TAG = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

/** Every part of a downloaded workbook (a ZIP of deflated XML), joined into one text. */
function workbookText(bytes: Buffer): string {
  const parts: string[] = [];
  let at = 0;
  while (bytes.readUInt32LE(at) === 0x04034b50) {
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt16LE(at + 26);
    const data = bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    parts.push(inflateRawSync(data).toString("utf8"));
    at += 30 + nameLength + size;
  }
  return parts.join(" ");
}

function label(testInfo: { testId: string }) {
  return testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-8);
}

async function viewAs(page: Page, role: "administrator" | "veterinary_staff" | "field_personnel") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

/** A household in a barangay, with one animal, created now. */
async function freshHousehold(
  request: APIRequestContext,
  lastName: string,
  barangayId: string,
): Promise<{ ownerId: string; petId: string }> {
  const ownerRef = crypto.randomUUID();
  const response = await request.post("/api/sync", {
    headers: ADMIN,
    data: {
      operations: [
        {
          clientOperationId: ownerRef,
          entity: "owner_draft",
          capturedAt: Date.now(),
          payload: {
            firstName: "Report",
            middleName: "",
            lastName,
            contactNumber: "",
            email: "",
            addressLine: "",
            barangayId,
          },
        },
        {
          clientOperationId: crypto.randomUUID(),
          entity: "pet_draft",
          capturedAt: Date.now(),
          ownerClientOperationId: ownerRef,
          payload: {
            name: `${lastName}Pet`,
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
  expect(response.status()).toBe(200);
  const outcomes = (await response.json()).outcomes;
  return { ownerId: outcomes[0].entityId, petId: outcomes[1].entityId };
}

/** The pilot city's current year and month. */
function pilotYearMonth(): { year: number; month: number } {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

function rowsOf(csv: string): string[][] {
  return csv
    .replace(/^﻿/, "")
    .trim()
    .split("\r\n")
    .map((line) => line.split(","));
}

test.describe("registrations on the dashboard", () => {
  test("shows each month of the year and each year, archived apart", async ({ page }) => {
    await viewAs(page, "veterinary_staff");
    await page.goto("/?year=2026");
    const card = page.getByTestId("registrations");
    await expect(card.getByRole("heading", { name: "Registrations in 2026" })).toBeVisible();
    await expect(card.getByTestId("registrations-by-month").locator("tbody tr")).toHaveCount(12);
    await expect(card.getByRole("columnheader", { name: "Pets archived" }).first()).toBeVisible();
    await expect(card.getByTestId("archived-totals")).toContainText("Archived to date");
    // The seeded register's households and animals were registered in March 2026.
    const march = card.getByTestId("registrations-by-month").getByRole("row", { name: /March/ });
    await expect(march).not.toContainText(/March\s*0\s*0\s*0\s*0/);
  });

  test("an archived animal stays counted in its month, in the archived column", async ({
    page,
    request,
  }, testInfo) => {
    const { year, month } = pilotYearMonth();
    const before = await (
      await request.get(`/api/summary?year=${year}`, { headers: STAFF })
    ).json();
    const was = before.registrations.months[month - 1];

    const { petId } = await freshHousehold(request, `Arc${label(testInfo)}`, CARMEN);
    const archived = await request.post(`/api/pets/${petId}/archive`, {
      headers: ADMIN,
      data: { archived: true, reason: "Registered by mistake during the report test." },
    });
    expect(archived.status()).toBe(200);

    const after = await (await request.get(`/api/summary?year=${year}`, { headers: STAFF })).json();
    const now = after.registrations.months[month - 1];
    // At least: other specs may register and archive in this month meanwhile.
    expect(now.petsArchived).toBeGreaterThanOrEqual(was.petsArchived + 1);
    expect(now.owners).toBeGreaterThanOrEqual(was.owners + 1);
    expect(after.registrations.archivedTotals.pets).toBeGreaterThanOrEqual(
      before.registrations.archivedTotals.pets + 1,
    );

    await viewAs(page, "veterinary_staff");
    await page.goto(`/?year=${year}`);
    await expect(page.getByTestId("registrations")).toBeVisible();
  });

  test("the phone's summary carries the same figures for a chosen year", async ({ request }) => {
    const body = await (await request.get("/api/summary?year=2026", { headers: STAFF })).json();
    expect(body.registrations.year).toBe(2026);
    expect(body.registrations.months).toHaveLength(12);
    expect(body.registrations.years).toContain(2026);
  });
});

test.describe("report filters", () => {
  test("a barangay and month cut the owner register, including archived households", async ({
    request,
  }, testInfo) => {
    const { year, month } = pilotYearMonth();
    const last = `Flt${label(testInfo)}`;
    const carmen = await freshHousehold(request, last, CARMEN);
    await freshHousehold(request, `${last}L`, LAPASAN);
    // The animal first: a household is archived once nothing live is left in it.
    for (const path of [
      `/api/pets/${carmen.petId}/archive`,
      `/api/owners/${carmen.ownerId}/archive`,
    ]) {
      const archived = await request.post(path, {
        headers: ADMIN,
        data: { archived: true, reason: "Moved out of the city before the report test." },
      });
      expect(archived.status(), path).toBe(200);
    }

    const response = await request.get(
      `/api/reports/owners?barangay=${CARMEN}&year=${year}&month=${month}`,
      { headers: ADMIN },
    );
    expect(response.status()).toBe(200);
    expect(response.headers()["content-disposition"]).toContain(
      `identipet-owners-carmen-${year}-${String(month).padStart(2, "0")}-`,
    );
    const [headers, ...rows] = rowsOf(await response.text());
    expect(headers).toEqual(expect.arrayContaining(["barangay", "registered_on"]));
    const at = (name: string) => headers!.indexOf(name);

    // Only Carmen, only this month.
    for (const row of rows) {
      // Report files print the PSGC name, "Carmen", not the stored one.
      expect(row[at("barangay")]).toBe("Carmen");
      expect(row[at("registered_on")]).toMatch(
        new RegExp(`^${year}-${String(month).padStart(2, "0")}-`),
      );
    }
    const mine = rows.find((row) => row[at("full_name")]?.includes(last));
    expect(mine).toBeDefined();
    expect(rows.some((row) => row[at("full_name")]?.includes(`${last}L`))).toBe(false);
  });

  test("the pet register is sorted by barangay", async ({ request }) => {
    const [headers, ...rows] = rowsOf(
      await (await request.get("/api/reports/pets", { headers: ADMIN })).text(),
    );
    const places = rows.map((row) => row[headers!.indexOf("barangay")]!);
    const named = places.filter(Boolean);
    // Every barangay's rows are together, and rows with none come last.
    const firstSeen = [...new Set(named)];
    expect(named).toEqual(firstSeen.flatMap((place) => named.filter((p) => p === place)));
    expect(places.slice(named.length).every((p) => p === "")).toBe(true);
  });

  test("a month's vaccinations-due list includes what is months away, and what an overdue dose would hide", async ({
    request,
  }, testInfo) => {
    const { year } = pilotYearMonth();
    const plan = year + 1;
    const last = `Vax${label(testInfo)}`;
    const { petId } = await freshHousehold(request, last, CARMEN);
    for (const [vaccineName, given, due] of [
      // Overdue now: the soonest date, which used to be the only one checked.
      ["Leptospirosis (standalone)", `${year - 1}-01-10`, `${year - 1}-06-10`],
      // Due in January next year: outside the coming thirty days.
      ["Anti-Rabies", `${year}-01-15`, `${plan}-01-15`],
    ]) {
      const response = await request.post(`/api/pets/${petId}/vaccinations`, {
        headers: STAFF,
        data: {
          vaccineName,
          dateAdministered: given,
          nextDueDate: due,
          dose: "",
          manufacturer: "",
          batchLot: "",
          administeredBy: "",
          facility: "",
          notes: "",
        },
      });
      expect(response.status(), vaccineName).toBe(201);
    }

    const [headers, ...rows] = rowsOf(
      await (
        await request.get(`/api/reports/vaccinations-due?barangay=${CARMEN}&year=${plan}&month=1`, {
          headers: ADMIN,
        })
      ).text(),
    );
    const mine = rows.find((row) => row[headers!.indexOf("pet_name")] === `${last}Pet`);
    expect(mine?.[headers!.indexOf("earliest_next_due")]).toBe(`${plan}-01-15`);
  });

  test("vaccinations due can be cut by the month they fall due", async ({ request }) => {
    const response = await request.get("/api/reports/vaccinations-due?year=2027&month=1", {
      headers: ADMIN,
    });
    expect(response.status()).toBe(200);
    const [headers, ...rows] = rowsOf(await response.text());
    for (const row of rows) {
      expect(row[headers!.indexOf("earliest_next_due")]).toMatch(/^2027-01-/);
    }
  });

  test("refuses filters it cannot honour, rather than exporting everything", async ({
    request,
  }) => {
    for (const query of [
      "barangay=Carmen",
      "year=26",
      "year=2026&month=13",
      "month=3",
      "barangay=b1000000-0000-4000-8000-0000000000ff",
    ]) {
      const response = await request.get(`/api/reports/owners?${query}`, { headers: ADMIN });
      expect(response.status(), query).toBe(400);
    }
  });

  test("the reports page carries its filters into every download", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/reports");
    await page.getByLabel("Barangay").selectOption(CARMEN);
    await page.getByLabel("Year").selectOption("2026");
    await page.getByLabel("Month").selectOption("3");
    // Applied as each one is picked: there is no button to press.
    const reportFilters = page.locator("form").filter({ has: page.locator("#report-barangay") });
    await expect(reportFilters.getByRole("button")).toHaveCount(0);

    await expect(page).toHaveURL(new RegExp(`barangay=${CARMEN}&year=2026&month=3`));
    await expect(page.getByTestId("report-scope")).toContainText("Barangay Carmen");
    await expect(page.getByTestId("report-scope")).toContainText("March 2026");
    for (const link of await page.locator('a[href^="/api/reports/"]').all()) {
      await expect(link).toHaveAttribute(
        "href",
        new RegExp(`barangay=${CARMEN}&year=2026&month=3`),
      );
    }
    await expect(
      page.getByRole("link", { name: "Download PDF for Summary by species and sex" }),
    ).toHaveAttribute(
      "href",
      `/api/reports/species-summary?barangay=${CARMEN}&year=2026&month=3&format=pdf`,
    );
    await expect(
      page.getByRole("link", { name: "Download Excel for Pet owners and pets by barangay" }),
    ).toHaveAttribute(
      "href",
      `/api/reports/barangay-summary?barangay=${CARMEN}&year=2026&month=3&format=xlsx`,
    );
    await expect(
      page.getByRole("link", { name: "Download PDF for Owner register" }),
    ).toHaveAttribute(
      "href",
      `/api/reports/owners?barangay=${CARMEN}&year=2026&month=3&format=pdf`,
    );
  });

  test("a month waits for a year, and clearing the year clears the month", async ({ page }) => {
    await viewAs(page, "administrator");
    await page.goto("/reports");
    await expect(page.getByLabel("Month")).toBeDisabled();
    await page.getByLabel("Year").selectOption("2026");
    await page.getByLabel("Month").selectOption("3");
    await expect(page).toHaveURL(/year=2026&month=3/);
    await page.getByLabel("Year").selectOption("");
    await expect(page).not.toHaveURL(/month=/);
    await expect(page.getByLabel("Month")).toBeDisabled();
  });

  test("the summaries download as CSV and as PDF, and are audited", async ({
    page,
    request,
  }, testInfo) => {
    // A period of this project's own, so the audit check below cannot match
    // the identical download another browser profile made on the same server.
    const period = testInfo.project.name === "chromium" ? "2031" : "2032";
    const csv = await (
      await request.get("/api/reports/barangay-summary", { headers: ADMIN })
    ).text();
    const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Barangay,No. of Pet Owner Registered,No. of Dog,No. of Cat");
    expect(lines.at(-1)).toMatch(/^TOTAL,\d+,\d+,\d+/);

    const species = await (
      await request.get(`/api/reports/species-summary?barangay=${CARMEN}`, { headers: ADMIN })
    ).text();
    expect(species).toContain("Species,FEMALE,MALE");
    expect(species).toContain("GRAND TOTAL");

    const pdf = await request.get(`/api/reports/species-summary?year=${period}&format=pdf`, {
      headers: ADMIN,
    });
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    expect(pdf.headers()["content-disposition"]).toMatch(/\.pdf"$/);
    expect(pdf.headers()["cache-control"]).toContain("no-store");
    expect((await pdf.body()).subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");

    const staff = await request.get("/api/reports/owners?format=pdf", {
      headers: { [ROLE]: "veterinary_staff" },
    });
    expect(staff.status()).toBe(403);

    // The PDF download above left an entry saying what was taken, and in which format.
    await viewAs(page, "administrator");
    await page.goto("/audit");
    const entry = page
      .getByTestId("audit-entry")
      .filter({ hasText: "Report exported" })
      .filter({ hasText: /report:\s*species-summary/ })
      .filter({ hasText: /format:\s*pdf/ })
      .filter({ hasText: new RegExp(`period:\\s*${period}`) })
      .first();
    await expect(entry).toBeVisible();
  });

  test("every report downloads as Excel and PDF", async ({ request }) => {
    for (const kind of [
      "barangay-summary",
      "species-summary",
      "owners",
      "pets",
      "vaccinations-due",
    ]) {
      const response = await request.get(`/api/reports/${kind}?format=xlsx`, { headers: ADMIN });
      expect(response.status(), kind).toBe(200);
      expect(response.headers()["content-type"]).toBe(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      expect(response.headers()["content-disposition"]).toMatch(/\.xlsx"$/);
      expect(response.headers()["cache-control"]).toContain("no-store");
      // A ZIP holding a real Excel table and an About sheet.
      const bytes = await response.body();
      expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
      const body = workbookText(bytes);
      expect(body).toContain(
        '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
      );
      expect(body).toContain('<sheet name="About"');

      const pdf = await request.get(`/api/reports/${kind}?format=pdf`, { headers: ADMIN });
      expect(pdf.status(), kind).toBe(200);
      expect(pdf.headers()["content-type"]).toBe("application/pdf");
      expect(pdf.headers()["content-disposition"]).toMatch(/\.pdf"$/);
      expect(pdf.headers()["cache-control"]).toContain("no-store");
      expect((await pdf.body()).subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");

      if (kind === "owners" || kind === "pets" || kind === "vaccinations-due") {
        expect(body).not.toMatch(
          /(?:name="|>)(?:Archived|Archived on|Registration status|Owner ID|Pet ID)(?:"|<)/,
        );
      }
    }

    const summary = workbookText(
      await (
        await request.get("/api/reports/barangay-summary?format=xlsx", { headers: ADMIN })
      ).body(),
    );
    expect(summary).toContain("Pet owners and pets by barangay");
    expect(summary).toContain("Total Pets");

    // The same gate as the CSV.
    const staff = await request.get("/api/reports/owners?format=xlsx", {
      headers: { [ROLE]: "veterinary_staff" },
    });
    expect(staff.status()).toBe(403);
  });
});

test.describe("scan performance, collected automatically", () => {
  function attempt(testId: string | null, status = "success") {
    const at = new Date().toISOString();
    return {
      attemptId: crypto.randomUUID(),
      testId,
      platform: "android",
      operation: "scan_nfc",
      status,
      errorCode: null,
      occurredAt: at,
      response: { start: at, end: at, ms: 310.25 },
      lookup: { start: at, end: at, ms: 120.5 },
      record: { start: at, end: at, ms: 150 },
      appVersion: "android 0.1.0",
      interrupted: false,
    };
  }

  const exportFor = (request: APIRequestContext, query: string) =>
    request.get(`/api/performance/export?${query}`, { headers: ADMIN });

  /** Scans in this browser are labelled, so a test can find its own. */
  function labelScans(page: Page, testLabel: string) {
    return page.addInitScript((value) => {
      window.localStorage.setItem("identipet.perf.label.v2", JSON.stringify({ label: value }));
    }, testLabel);
  }

  test("anyone signed in may send results; resending one is not counted twice", async ({
    request,
  }, testInfo) => {
    const one = attempt(`API-${label(testInfo)}`);
    const first = await request.post("/api/performance", {
      headers: { [ROLE]: "field_personnel" },
      data: { attempts: [one] },
    });
    expect(first.status()).toBe(200);
    expect((await first.json()).stored).toBe(1);

    const again = await request.post("/api/performance", {
      headers: { [ROLE]: "field_personnel" },
      data: { attempts: [one] },
    });
    expect((await again.json()).stored).toBe(0);
  });

  test("refuses no session, and anything outside the fixed shape", async ({ request }) => {
    expect((await request.post("/api/performance", { data: { attempts: [] } })).status()).toBe(401);
    const smuggled = { ...attempt(null), errorCode: "Owner Maria Santos" };
    const response = await request.post("/api/performance", {
      headers: STAFF,
      data: { attempts: [smuggled] },
    });
    expect(response.status()).toBe(400);
  });

  test("the export is for exporters, filtered like the overview, with a role and no person", async ({
    request,
  }, testInfo) => {
    const testLabel = `EXP-${label(testInfo)}`;
    await request.post("/api/performance", {
      headers: { [ROLE]: "field_personnel" },
      data: { attempts: [attempt(testLabel), attempt(testLabel, "failed_offline")] },
    });

    expect(
      (await request.get("/api/performance/export?format=pdf", { headers: STAFF })).status(),
    ).toBe(403);

    const response = await exportFor(request, `days=1&label=${testLabel}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["content-disposition"]).toContain(
      `identipet-scan-performance-1d-${testLabel.toLowerCase()}-`,
    );
    const pdf = await exportFor(request, `days=1&label=${testLabel}&format=pdf`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    expect(pdf.headers()["content-disposition"]).toMatch(/\.pdf"$/);
    expect((await pdf.body()).subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
    const [headers, ...rows] = rowsOf(await response.text());
    expect(headers).toEqual(
      expect.arrayContaining([
        "date_time",
        "role",
        "app_version",
        "interrupted",
        "test_label",
        "lookup_retrieval_ms",
        "record_retrieval_ms",
        "response_ms",
        "status",
      ]),
    );
    // Exactly the defined columns: nothing naming a member of staff can ride along.
    expect(headers).toEqual([...PERFORMANCE_CSV_HEADERS]);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row[headers!.indexOf("role")])).toEqual([
      "field_personnel",
      "field_personnel",
    ]);
    expect(rows.map((row) => row[headers!.indexOf("status")]).sort()).toEqual([
      "failed_offline",
      "success",
    ]);
  });

  test("a scan is measured with no switch and no label at all", async ({ page, request }) => {
    const count = async () =>
      rowsOf(await (await exportFor(request, "days=1&operation=lookup_typed")).text()).length - 1;
    const before = await count();

    await viewAs(page, "veterinary_staff");
    await page.goto("/scan");
    await page.getByLabel("Tag ID", { exact: true }).fill("00000000000000000000000000000000");
    await page.getByRole("button", { name: "Look up" }).click();
    await expect(page.getByText(/no tag has this id/i).first()).toBeVisible();

    await expect.poll(count, { timeout: 15_000 }).toBeGreaterThan(before);
  });

  test("a real NFC scan in the console is timed through to the pet's page", async ({
    page,
    request,
  }, testInfo) => {
    const testLabel = `NFC-${label(testInfo)}`;
    await viewAs(page, "veterinary_staff");
    await labelScans(page, testLabel);
    await page.addInitScript((tag) => {
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener() {}
        async write() {}
        async scan() {
          setTimeout(() => {
            const data = new TextEncoder().encode(`identipet:v1:${tag}`);
            for (const handler of this.handlers.reading ?? []) {
              handler({ message: { records: [{ recordType: "text", encoding: "utf-8", data }] } });
            }
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    }, KNOWN_TAG);

    await page.goto("/scan");
    await page.getByRole("button", { name: "Start NFC scan" }).click();
    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();

    const fetchRows = async () =>
      rowsOf(await (await exportFor(request, `days=1&label=${testLabel}`)).text());
    await expect.poll(async () => (await fetchRows()).length - 1, { timeout: 15_000 }).toBe(1);

    const [headers, row] = await fetchRows();
    const at = (name: string) => row![headers!.indexOf(name)]!;
    expect(at("platform")).toBe("web");
    expect(at("status")).toBe("success");
    expect(at("app_version")).toMatch(/^web /);
    expect(at("interrupted")).toBe("no");
    // The button was pressed and the fake reader answered 50 ms later.
    expect(Number(at("nfc_wait_ms"))).toBeGreaterThanOrEqual(40);
    // Each retrieval split into server, database and network.
    for (const request of ["lookup", "record"]) {
      const server = Number(at(`${request}_server_ms`));
      const database = Number(at(`${request}_database_ms`));
      const network = Number(at(`${request}_network_ms`));
      expect(server, request).toBeGreaterThan(0);
      expect(database, request).toBeLessThanOrEqual(server);
      expect(network, request).toBeGreaterThanOrEqual(0);
    }
    const lookup = Number(at("lookup_retrieval_ms"));
    const record = Number(at("record_retrieval_ms"));
    const response = Number(at("response_ms"));
    expect(lookup).toBeGreaterThan(0);
    expect(record).toBeGreaterThan(0);
    // The response contains both retrievals.
    expect(response).toBeGreaterThan(lookup + record);
    // Nothing about the animal is in the row.
    expect(row!.join(",")).not.toContain("Bantay");
    expect(row!.join(",")).not.toContain(KNOWN_TAG);
  });

  test("the Reports page shows the overview for a period, platform and label", async ({
    page,
    request,
  }, testInfo) => {
    const testLabel = `OVR-${label(testInfo)}`;
    await request.post("/api/performance", {
      headers: STAFF,
      data: {
        attempts: [attempt(testLabel), attempt(testLabel), attempt(testLabel, "failed_offline")],
      },
    });

    await viewAs(page, "administrator");
    await page.goto(`/reports/system-performance?days=7&label=${testLabel}`);
    const section = page.getByTestId("scan-performance");
    await expect(
      section.getByRole("heading", { name: "System performance overview" }),
    ).toBeVisible();
    const tiles = section.getByTestId("perf-tiles");
    await expect(tiles).toContainText(/Operations\s*3/);
    await expect(tiles).toContainText(/Completed\s*2/);
    await expect(tiles).toContainText(/Technical failures\s*1/);
    await expect(
      section.getByTestId("perf-timings").getByRole("row", { name: /^Response Action/ }),
    ).toContainText("310.3 ms");
    await expect(section.getByRole("link", { name: "Download CSV" })).toHaveAttribute(
      "href",
      `/api/performance/export?days=7&label=${testLabel}`,
    );
    await expect(
      section.getByRole("link", { name: "Download PDF for scan performance timings" }),
    ).toHaveAttribute("href", `/api/performance/export?days=7&label=${testLabel}&format=pdf`);

    // The sync logs' filters and the overview's filters do not reset each other.
    const syncLogs = page.getByTestId("mobile-sync-logs");
    await syncLogs.getByLabel("Status", { exact: true }).selectOption("failed");
    await syncLogs.getByRole("button", { name: "Apply filters for mobile sync logs" }).click();
    await expect(page).toHaveURL(/syncStatus=failed/);
    await expect(page).toHaveURL(new RegExp(`label=${testLabel}`));
    await section.getByLabel("Period").selectOption("30");
    await section.getByRole("button", { name: "Apply filters for scan performance" }).click();
    await expect(page).toHaveURL(/days=30/);
    await expect(page).toHaveURL(/syncStatus=failed/);
    await expect(syncLogs.getByLabel("Status", { exact: true })).toHaveValue("failed");
  });

  test("the account page offers an optional test-run label, not a switch", async ({ page }) => {
    await viewAs(page, "field_personnel");
    await page.goto("/account");
    const card = page.getByTestId("performance-testing");
    await expect(card.getByRole("heading", { name: "Scan performance" })).toBeVisible();
    await expect(card.getByTestId("performance-state")).toContainText("without a label");
    await expect(card.getByRole("button", { name: /turn on/i })).toHaveCount(0);
    await card.getByLabel("Test run label (optional)").fill("Field T-02");
    await card.getByRole("button", { name: "Use label" }).click();
    await expect(card.getByTestId("performance-state")).toContainText("Field T-02");
    await page.reload();
    await expect(page.getByTestId("performance-state")).toContainText("labelled Field T-02");
    await page.getByRole("button", { name: "Clear label" }).click();
    await expect(page.getByTestId("performance-state")).toContainText("without a label");
  });

  test("the device routes say what the server spent, in a Server-Timing header", async ({
    request,
  }) => {
    const scan = await request.post("/api/scan/resolve", {
      headers: STAFF,
      data: { payload: `identipet:v1:${KNOWN_TAG}` },
    });
    const pet = await request.get("/api/pets/d0000000-0000-4000-8000-000000000001", {
      headers: STAFF,
    });
    for (const response of [scan, pet]) {
      expect(response.headers()["server-timing"]).toMatch(/app;dur=[\d.]+, db;dur=[\d.]+/);
    }
  });

  test("opening a pet from the Pets list is timed, with its request split", async ({
    page,
    request,
  }, testInfo) => {
    const testLabel = `OPN-${label(testInfo)}`;
    await viewAs(page, "veterinary_staff");
    await labelScans(page, testLabel);
    await page.goto("/pets");
    await page
      .getByRole("link", { name: /Bantay/ })
      .first()
      .click();
    await expect(page.getByRole("heading", { name: "Bantay" })).toBeVisible();

    const fetchRows = async () =>
      rowsOf(
        await (await exportFor(request, `days=1&operation=open_pet&label=${testLabel}`)).text(),
      );
    await expect.poll(async () => (await fetchRows()).length - 1, { timeout: 15_000 }).toBe(1);
    const [headers, row] = await fetchRows();
    const at = (name: string) => row![headers!.indexOf(name)]!;
    expect(at("operation")).toBe("Open pet from list");
    expect(at("status")).toBe("success");
    expect(Number(at("record_retrieval_ms"))).toBeGreaterThan(0);
    expect(Number(at("record_server_ms"))).toBeGreaterThan(0);
    expect(at("lookup_retrieval_ms")).toBe("");
  });

  test("saving a record is timed from Save to the saved record on screen", async ({
    page,
    request,
  }, testInfo) => {
    const testLabel = `SAV-${label(testInfo)}`;
    await viewAs(page, "veterinary_staff");
    await labelScans(page, testLabel);
    await page.goto("/owners/new");
    await page.getByLabel("First name").fill("Timed");
    await page.getByLabel("Last name").fill(`Save${label(testInfo)}`);
    await page.getByRole("button", { name: "Register owner" }).click();
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/, { timeout: 30_000 });

    const fetchRows = async () =>
      rowsOf(
        await (await exportFor(request, `days=1&operation=save_record&label=${testLabel}`)).text(),
      );
    await expect.poll(async () => (await fetchRows()).length - 1, { timeout: 15_000 }).toBe(1);
    const [headers, row] = await fetchRows();
    const at = (name: string) => row![headers!.indexOf(name)]!;
    expect(at("operation")).toBe("Save a record");
    expect(at("status")).toBe("success");
    expect(Number(at("write_request_ms"))).toBeGreaterThan(0);
    expect(Number(at("response_ms"))).toBeGreaterThanOrEqual(Number(at("write_request_ms")));
  });
});

test.describe("the timings table", () => {
  test("folds each request's network, server and database times away until asked", async ({
    page,
  }) => {
    await viewAs(page, "administrator");
    await page.goto("/reports/system-performance");
    const timings = page.getByTestId("perf-timings");
    const toggle = timings.getByRole("button", {
      name: "Show network, server and database times for Pet record",
    });

    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(timings.getByRole("row", { name: /^Network/ })).toHaveCount(0);
    await page.screenshot({ path: "test-results/timings-folded.png", fullPage: true });

    await toggle.click();
    await expect(
      timings.getByRole("button", {
        name: "Hide network, server and database times for Pet record",
      }),
    ).toHaveAttribute("aria-expanded", "true");
    // Only that request's breakdown opens.
    await expect(timings.getByRole("row", { name: /^Network/ })).toHaveCount(1);
    await expect(timings.getByRole("row", { name: /^Database/ })).toHaveCount(1);
    await page.screenshot({ path: "test-results/timings-open.png", fullPage: true });
  });
});
