import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Offline, as somebody using the website experiences it.
 *
 * offline.spec.ts checks the mechanics — what the service worker may store.
 * This checks the promises the screen makes: pages opened online open again
 * offline, a page never opened says so plainly, and the banner's "anything you
 * save waits in this page and is sent when the connection returns" is true.
 */

async function viewAs(page: Page) {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "veterinary_staff", url: APP_ORIGIN }]);
}

/** Wait until the service worker controls the page, so its cache is in play. */
async function controlled(page: Page) {
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, null, {
    timeout: 20_000,
  });
}

function unique(testInfo: { testId: string }) {
  return `Off${testInfo.testId.replace(/[^a-z0-9]/gi, "").slice(-6)}`;
}

const BANNER = /anything you save waits in this page/i;

test.describe("reading offline", () => {
  test("pages opened online open again offline, under the offline banner", async ({
    page,
    context,
  }) => {
    await viewAs(page);
    await page.goto("/");
    await controlled(page);

    for (const path of ["/", "/pets", "/owners", "/due"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    }

    await context.setOffline(true);

    for (const [path, heading] of [
      ["/pets", "Pets"],
      ["/owners", "Owners"],
      ["/due", "Vaccinations due"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(heading);
    }
    await expect(page.getByText(BANNER)).toBeVisible({ timeout: 15_000 });

    await context.setOffline(false);
  });

  test("a page never opened says it is unavailable offline", async ({ page, context }) => {
    await viewAs(page);
    await page.goto("/");
    await controlled(page);

    await context.setOffline(true);
    await page.goto("/reports");
    await expect(page.getByText(/offline/i).first()).toBeVisible();
    await context.setOffline(false);
  });
});

test.describe("saving offline", () => {
  /*
    The banner's promise. With the framework's offline mode a Server Action
    that cannot reach the origin is held and retried on reconnect — so a
    household registered with no signal is created when the signal returns,
    with nothing retyped.
  */
  test("a household saved offline is created when the connection returns", async ({
    page,
    context,
  }, testInfo) => {
    const last = unique(testInfo);
    await viewAs(page);
    await page.goto("/owners/new");
    await controlled(page);

    await context.setOffline(true);
    await page.getByLabel("First name").fill("Signal");
    await page.getByLabel("Last name").fill(last);
    await page.getByRole("button", { name: "Register owner" }).click();

    await expect(page.getByText(BANNER)).toBeVisible({ timeout: 15_000 });
    // Still here, still holding what was typed.
    await expect(page).toHaveURL(/\/owners\/new$/);
    await expect(page.getByLabel("Last name")).toHaveValue(last);

    await context.setOffline(false);
    await expect(page).toHaveURL(/\/owners\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    await expect(page.getByRole("heading", { level: 1 })).toContainText(last);
  });

  /*
    "Kept on this device" is kept in this TAB: the retry lives in the page's
    memory, not in storage. Closing or reloading the tab before the signal
    returns loses it — so leaving must be asked about while a save is pending.
  */
  test("leaving while a save is pending offline is asked about first", async ({
    page,
    context,
  }, testInfo) => {
    await viewAs(page);
    await page.goto("/owners/new");
    await controlled(page);

    await context.setOffline(true);
    await page.getByLabel("First name").fill("Pending");
    await page.getByLabel("Last name").fill(unique(testInfo));
    await page.getByRole("button", { name: "Register owner" }).click();
    await expect(page.getByText(BANNER)).toBeVisible({ timeout: 15_000 });

    let asked = "";
    page.once("dialog", async (dialog) => {
      asked = dialog.message();
      await dialog.dismiss();
    });
    await page.getByRole("link", { name: "Cancel" }).click();

    expect(asked).toContain("Discard changes?");
    await expect(page).toHaveURL(/\/owners\/new$/);
    await context.setOffline(false);
  });
});
