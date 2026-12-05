import { expect, test } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

test("lists uploaded sync logs, pages filtered rows and exports the whole match", async ({
  page,
  request,
}) => {
  const instant = new Date().toISOString();
  const failed = Array.from({ length: 21 }, () => crypto.randomUUID());
  const pending = crypto.randomUUID();
  const upload = await request.post("/api/sync-logs", {
    headers: { authorization: "Bearer fixture", "x-identipet-dev-role": "field_personnel" },
    data: {
      entries: [...failed, pending].map((id) => ({
        entry_id: id,
        log_kind: "operation",
        entity: "scan_event",
        status: id === pending ? "pending" : "failed",
        local_saved_at: instant,
        queued_at: instant,
        latest_attempt_started_at: null,
        latest_attempt_finished_at: null,
        sync_finished_at: null,
        cloud_ack_at: null,
        persisted_at: null,
        attempt_count: 0,
      })),
    },
  });
  expect(upload.status()).toBe(200);
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);

  // The only way in: the button at the foot of Reports.
  await page.goto("/reports");
  await page.getByRole("link", { name: "System performance", exact: true }).click();
  await expect(page).toHaveURL(/\/reports\/system-performance$/);
  await expect(page.getByRole("heading", { level: 1, name: "System performance" })).toBeVisible();
  const section = page.getByTestId("mobile-sync-logs");
  await section.getByLabel("Staff name").fill("Jonas Uy");
  await section.getByLabel("Status", { exact: true }).selectOption("failed");
  await section.getByLabel("Uploaded from (UTC)").fill(instant.slice(0, 10));
  await section.getByRole("button", { name: "Apply filters for mobile sync logs" }).click();
  await expect(page).toHaveURL(/[?&]syncStatus=failed/);
  await expect(section.getByText("The field app does not send a device identifier.")).toBeVisible();
  const pager = section.getByRole("navigation", { name: "sync logs pages" });
  await expect(section.getByRole("table").locator("tbody tr")).toHaveCount(20);
  await pager.getByRole("link", { name: "Page 2", exact: true }).click();
  await expect(page).toHaveURL(/[?&]syncPage=2/);
  await expect(section.getByLabel("Staff name")).toHaveValue("Jonas Uy");
  /*
    Both browser projects upload into one fixture server, so the match is 21 or
    more rows. Page 2 starts at row 21 and shows exactly the rows its range says.
  */
  const range = section.getByText(/^Showing 21–\d+ of \d+ sync logs$/);
  await expect(range).toBeVisible();
  const last = Number(/–(\d+) of/.exec((await range.textContent()) ?? "")?.[1]);
  await expect(section.getByRole("table").locator("tbody tr")).toHaveCount(last - 20);

  // A reload keeps the sync logs' filters and page.
  await page.reload();
  await expect(section.getByLabel("Staff name")).toHaveValue("Jonas Uy");
  await expect(range).toBeVisible();

  const href = await section.getByRole("link", { name: "Download CSV" }).getAttribute("href");
  const download = await page.request.get(href!);
  expect(download.status()).toBe(200);
  const csv = await download.text();
  for (const id of failed) expect(csv).toContain(id);
  expect(csv).toContain("Jonas Uy");
  expect(csv).not.toContain(pending);

  const pdfHref = await section.getByRole("link", { name: "Download PDF" }).getAttribute("href");
  const params = new URL(pdfHref!, APP_ORIGIN).searchParams;
  expect(params.get("status")).toBe("failed");
  expect(params.get("staff")).toBe("Jonas Uy");
  const pdf = await page.request.get(pdfHref!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdf.headers()["cache-control"]).toContain("no-store");
  expect((await pdf.body()).subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
});

test("Field Personnel cannot open mobile sync logs or export them", async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "field_personnel", url: APP_ORIGIN }]);
  // The old address still lands on the new page, which refuses them.
  await page.goto("/audit/sync-logs");
  await expect(page).toHaveURL(/\/reports\/system-performance$/);
  await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  await expect(page.getByTestId("mobile-sync-logs")).toHaveCount(0);
  expect((await page.request.get("/api/sync-logs")).status()).toBe(403);
  expect((await page.request.get("/api/sync-logs?format=pdf")).status()).toBe(403);
});

test("the old sync-log address redirects permanently, keeping its filters", async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
  const response = await page.request.get("/audit/sync-logs?staff=Jonas&status=failed&page=2", {
    maxRedirects: 0,
  });
  expect(response.status()).toBe(308);
  expect(response.headers()["location"]).toBe(
    "/reports/system-performance?syncStaff=Jonas&syncStatus=failed&syncPage=2",
  );
});

test("System performance is reached from Reports only, not the Audit page", async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
  await page.goto("/audit");
  await expect(page.getByRole("link", { name: "Mobile sync logs" })).toHaveCount(0);

  await page.goto("/reports");
  // Neither section is on Reports any more.
  await expect(page.getByTestId("scan-performance")).toHaveCount(0);
  await expect(page.getByText("Mobile sync logs")).toHaveCount(0);
  await page.getByRole("link", { name: "System performance", exact: true }).click();
  await expect(page.getByTestId("scan-performance")).toBeVisible();
  await expect(page.getByTestId("mobile-sync-logs")).toBeVisible();
  await page.getByRole("link", { name: "Back to reports" }).click();
  await expect(page).toHaveURL(/\/reports$/);
});
