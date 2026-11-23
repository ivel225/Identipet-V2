import { expect, test, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

async function viewAs(page: Page, role: "administrator" | "field_personnel" = "administrator") {
  await page.context().addCookies([{ name: "identipet_dev_role", value: role, url: APP_ORIGIN }]);
}

test("Search offers quick links and profile-scoped history that can be rerun and cleared", async ({
  page,
}) => {
  await viewAs(page);
  await page.goto("/search");
  await expect(page.getByRole("heading", { name: "Go to" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Vaccinations due" })).toHaveAttribute(
    "href",
    "/#quick-actions",
  );
  await expect(page.getByText("No recent searches.")).toBeVisible();

  const search = page.getByRole("searchbox");
  await search.fill("Bantay");
  await expect(page.getByTestId("search-pets")).toBeVisible();
  await page.goto("/search");
  const recent = page.getByRole("link", { name: "Bantay", exact: true });
  await recent.click();
  await expect(page.getByTestId("search-pets")).toBeVisible();

  await viewAs(page, "field_personnel");
  await page.goto("/search");
  await expect(page.getByText("No recent searches.")).toBeVisible();
  await viewAs(page);
  await page.goto("/search");
  await expect(recent).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("No recent searches.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("No recent searches.")).toBeVisible();
});

test("Scan normalises a bare number and reruns the printed ID from Recent lookups", async ({
  page,
}) => {
  await viewAs(page, "field_personnel");
  await page.goto("/scan");
  await page.getByRole("textbox", { name: "Tag ID" }).fill("123");
  await page.getByRole("button", { name: "Look up" }).click();
  const lookup = page.getByRole("button", { name: "CDO-000123", exact: true });
  await expect(lookup).toBeVisible();
  await expect(lookup.locator("..").getByText("no such tag", { exact: true })).toBeVisible();
  await expect(lookup.locator("..").locator("time")).toHaveAttribute("datetime", /^\d{4}-/);

  await page.reload();
  await lookup.click();
  await expect(page.getByRole("textbox", { name: "Tag ID" })).toHaveValue("CDO-000123");
  await expect(page.getByText(/No tag has this ID/)).toBeVisible();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByText("No recent lookups.")).toBeVisible();
});

for (const path of ["owners", "pets"] as const) {
  test(`${path} accept shared filters, retain page size and clear the filter state`, async ({
    page,
  }) => {
    await viewAs(page);
    await page.goto(`/${path}?pageSize=10&page=2`);
    const barangay = page.getByRole("combobox", { name: "Barangay", exact: true });
    const status = page.getByRole("combobox", { name: "Status", exact: true });
    await barangay.selectOption({ label: "Barangay Nazareth" });
    await status.selectOption({ label: "Verified" });
    if (path === "pets")
      await page.getByRole("combobox", { name: "Species", exact: true }).selectOption("dog");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page).toHaveURL(/barangay=.*status=verified/);
    const filtered = new URL(page.url()).searchParams;
    expect(filtered.get("pageSize")).toBe("10");
    expect(filtered.get("page")).toBeNull();
    if (path === "pets") expect(filtered.get("species")).toBe("dog");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page).toHaveURL(new RegExp(`/${path}\\?pageSize=10$`));
    await expect(barangay).toHaveValue("");
    await expect(status).toHaveValue("");
  });
}

test("Map shows the legend, fits the selected barangay, and describes active filters", async ({
  page,
}) => {
  await viewAs(page);
  const firstViewport = page.waitForResponse((response) =>
    response.url().includes("/api/map/households?"),
  );
  await page.goto("/map");
  const original = new URL((await firstViewport).url()).searchParams;
  const span = Number(original.get("east")) - Number(original.get("west"));
  const legend = page.getByRole("list", { name: "Map legend" });
  await expect(legend.getByText("Barangay count bubbles")).toBeVisible();
  await expect(legend.getByText("Overdue")).toBeVisible();
  const focused = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/map/households" &&
      url.searchParams.has("barangayId") &&
      Number(url.searchParams.get("east")) - Number(url.searchParams.get("west")) < span
    );
  });
  await page
    .getByRole("combobox", { name: "Barangay", exact: true })
    .selectOption({ label: "Barangay Nazareth" });
  await focused;
  await page.getByRole("combobox", { name: "Species", exact: true }).selectOption("dog");
  await expect(page.getByText(/households? in view · Barangay Nazareth · Dogs/)).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("combobox", { name: "Barangay", exact: true })).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Species", exact: true })).toHaveValue("");
  await expect(page.getByText(/^\d+ households? in view$/)).toBeVisible();
});

test("Map jumps to a displayed household by name and lets staff hide household markers", async ({
  page,
}) => {
  await viewAs(page);
  await page.goto("/map");
  await expect(page.getByText(/^\d+ households? in view$/)).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Jump to a household" });
  await search.fill("no matching household");
  await expect(page.getByText("No matching households in this view.")).toBeVisible();

  await search.fill("aQUINO");
  const results = page.getByRole("list", { name: "Matching households" });
  const aquino = results.getByRole("button", { name: /Carmela B\. Aquino/ });
  await expect(aquino).toBeVisible();
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("/api/map/households?")),
    aquino.click(),
  ]);
  const map = page.getByRole("application", { name: "Map of registered households" });
  const record = map.getByRole("link", { name: "Open record" });
  await expect(record).toHaveAttribute("href", "/owners/c0000000-0000-4000-8000-000000000001");
  await expect(page).toHaveURL(/\/map$/);

  const households = page.getByRole("checkbox", { name: "Households", exact: true });
  await households.uncheck();
  await expect(record).toHaveCount(0);
  await search.fill("Aquino");
  await aquino.click();
  await expect(households).toBeChecked();
  await expect(record).toBeVisible();
});
