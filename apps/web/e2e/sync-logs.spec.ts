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

  await page.goto("/audit");
  await page.getByRole("link", { name: "Mobile sync logs" }).click();
  await page.getByLabel("Staff name").fill("Jonas Uy");
  await page.getByLabel("Status", { exact: true }).selectOption("failed");
  await page.getByLabel("Uploaded from (UTC)").fill(instant.slice(0, 10));
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("The field app does not send a device identifier.")).toBeVisible();
  const pager = page.getByRole("navigation", { name: "sync logs pages" });
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(20);
  await pager.getByRole("link", { name: "Page 2", exact: true }).click();
  await expect(page).toHaveURL(/[?&]page=2/);
  await expect(page.getByLabel("Staff name")).toHaveValue("Jonas Uy");
  /*
    Both browser projects upload into one fixture server, so the match is 21 or
    more rows. Page 2 starts at row 21 and shows exactly the rows its range says.
  */
  const range = page.getByText(/^Showing 21–\d+ of \d+ sync logs$/);
  await expect(range).toBeVisible();
  const last = Number(/–(\d+) of/.exec((await range.textContent()) ?? "")?.[1]);
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(last - 20);

  const href = await page.getByRole("link", { name: "Download CSV" }).getAttribute("href");
  const download = await page.request.get(href!);
  expect(download.status()).toBe(200);
  const csv = await download.text();
  for (const id of failed) expect(csv).toContain(id);
  expect(csv).toContain("Jonas Uy");
  expect(csv).not.toContain(pending);
});

test("Field Personnel cannot open mobile sync logs or export them", async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "field_personnel", url: APP_ORIGIN }]);
  await page.goto("/audit/sync-logs");
  await expect(page.getByRole("heading", { name: "You do not have access" })).toBeVisible();
  expect((await page.request.get("/api/sync-logs")).status()).toBe(403);
});
