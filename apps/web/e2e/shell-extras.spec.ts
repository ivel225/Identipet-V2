import { test, expect } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Three small things a long register needs, from the website checklist.
 *
 * None of them is clever. Each is the kind of omission that is invisible on a
 * laptop with six seeded records and obvious on a phone with fifty.
 */

test.beforeEach(async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
});

test.describe("back to the top of a long page", () => {
  /*
    A short viewport rather than a long register. The fixtures hold a handful
    of records, so on a laptop-sized window no page here scrolls far enough to
    earn the button — the first version of this test asserted against the
    volume of seeded data instead of against the behaviour, and failed for
    saying nothing. A 400px-tall window makes any list scroll, which is also
    much closer to a phone with the keyboard open.
  */
  test.use({ viewport: { width: 390, height: 400 } });

  test("is absent until there is something to go back to", async ({ page }) => {
    await page.goto("/owners");
    // Nothing has been scrolled, so the top is already in reach.
    await expect(page.getByTestId("back-to-top")).toHaveCount(0);
  });

  test("appears once scrolled, and returns to the top", async ({ page }) => {
    await page.goto("/owners");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(700);

    const button = page.getByTestId("back-to-top");
    await expect(button).toBeVisible();
    await button.click();

    await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBeLessThan(50);
    // And it takes itself away again once the top is reached.
    await expect(button).toHaveCount(0);
  });

  test("clears the bottom bar rather than sitting under it", async ({ page }) => {
    await page.goto("/owners");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    const button = await page.getByTestId("back-to-top").boundingBox();
    const bar = await page.locator("[data-bottom-nav]").boundingBox();
    expect(button!.y + button!.height, "the button is under the bottom bar").toBeLessThanOrEqual(
      bar!.y,
    );
  });
});

test.describe("the footer", () => {
  test("names whose register this is, and the year", async ({ page }) => {
    await page.goto("/");

    const footer = page.getByRole("contentinfo");
    await expect(footer).toContainText("City Veterinary Office of Cagayan de Oro");
    // The pilot label is a standing reminder that this is not the system of record.
    await expect(footer).toContainText("pilot");
    await expect(footer.locator("time")).toHaveText(/^\d{4}$/);
  });
});
