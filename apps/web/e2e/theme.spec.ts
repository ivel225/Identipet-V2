import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * The colour theme control.
 *
 * Three things are worth an end-to-end test here and none of them can be
 * checked from a unit test:
 *
 *   1. The choice survives a reload with NO flash of the other theme, which
 *      depends on an inline script running during HTML parsing.
 *   2. That script is allowed to run at all. It is inline, and this app serves
 *      a nonce-based Content Security Policy with no `unsafe-inline` — so a
 *      missing or mismatched nonce means the browser refuses it silently and
 *      the page paints in the wrong theme.
 *   3. Choosing "System" hands control back rather than freezing whatever the
 *      OS happened to say at the time.
 */

const STORAGE_KEY = "identipet-theme";

async function viewAs(page: Page) {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
}

/** The resolved page background, which is what "the theme" means to a reader. */
async function background(page: Page) {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

/**
 * Bring the control on screen. On a desktop it is in the sidebar's Appearance
 * panel; on a phone it is inside the account menu. Retried, because a press
 * that lands before the page has hydrated opens nothing.
 */
async function revealThemeControl(page: Page) {
  const radio = page.getByRole("radio", { name: "Dark" });
  await expect(async () => {
    if (!(await radio.isVisible())) {
      await page.getByRole("button", { name: "Account menu" }).click();
    }
    await expect(radio).toBeVisible({ timeout: 1_000 });
  }).toPass();
}

async function stamped(page: Page) {
  return page.evaluate(() => document.documentElement.dataset.theme ?? null);
}

test.describe("choosing a theme", () => {
  test.beforeEach(async ({ page }) => {
    await viewAs(page);
  });

  test("the control offers Light, Dark and System", async ({ page }) => {
    await page.goto("/");
    await revealThemeControl(page);

    const group = page.getByRole("radiogroup", { name: "Colour theme" });
    await expect(group.getByRole("radio", { name: "Light" })).toBeVisible();
    await expect(group.getByRole("radio", { name: "Dark" })).toBeVisible();
    await expect(group.getByRole("radio", { name: "System" })).toBeVisible();
  });

  test("picking Dark changes the page and is remembered", async ({ page }) => {
    await page.goto("/");
    await revealThemeControl(page);
    await page.getByRole("radio", { name: "Dark" }).check();

    expect(await stamped(page)).toBe("dark");
    const dark = await background(page);

    await page.getByRole("radio", { name: "Light" }).check();
    expect(await stamped(page)).toBe("light");
    const light = await background(page);

    /*
      Asserted against each other rather than against a literal colour. The
      tokens are allowed to change; "light and dark are different" is the
      property that must hold, and a hard-coded rgb() string would fail the
      next time somebody adjusts a surface by 0.01 L.
    */
    expect(dark).not.toBe(light);

    expect(await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).toBe("light");
  });

  /*
    The mechanism the no-flash behaviour depends on, asserted on the wire.

    An earlier version of this test read `data-theme` after navigating with
    `waitUntil: "domcontentloaded"` and was flaky for a real reason: React
    reconciles `<html>`'s attributes during hydration and briefly drops the one
    the script set, before the toggle's `useLayoutEffect` puts it back in the
    same commit — before paint, so no flash, but observable to a probe that
    samples in between.

    Testing the served DOCUMENT instead is both stabler and stronger. What
    prevents the flash is the script existing inside <head>, ahead of <body>,
    with a nonce the policy accepts. If it moves after the body, or loses its
    nonce, the page paints in the wrong theme first — and this fails.
  */
  test("the stamping script is inside head, ahead of any content", async ({ page }) => {
    const response = await page.request.get("/pets");
    const html = await response.text();

    const script = html.indexOf("identipet-theme");
    const headEnd = html.indexOf("</head>");
    const bodyStart = html.indexOf("<body");

    expect(script, "the stamping script is present").toBeGreaterThan(-1);
    expect(script).toBeLessThan(headEnd);
    expect(script).toBeLessThan(bodyStart);

    // Nonced, and with the same nonce the policy names — an inline script with
    // the wrong one is refused as silently as one with none.
    const nonce = /nonce-([A-Za-z0-9+/=_-]+)/.exec(
      response.headers()["content-security-policy"] ?? "",
    )?.[1];
    expect(nonce, "the response carries a nonce-based policy").toBeTruthy();
    expect(html).toContain(`nonce="${nonce}"`);
  });

  test("the choice still applies after a full page load", async ({ page }) => {
    await page.goto("/");
    await revealThemeControl(page);
    await page.getByRole("radio", { name: "Dark" }).check();
    const dark = await background(page);

    await page.goto("/pets");

    /*
      Polled, not sampled once.

      `goto` resolves on `load`, which can land inside the hydration window
      described above — React has dropped the attribute and the layout effect
      has not yet put it back. A single read there fails about one run in ten.
      Polling states the property that actually matters: the page SETTLES on
      the chosen theme. The no-flash guarantee is covered separately, by the
      document-order test, which has no timing in it at all.
    */
    await expect.poll(() => stamped(page)).toBe("dark");

    /*
      Polled as well, for the same reason.

      Reading the background once, straight after the attribute settles, still
      caught the hydration window on the slower Android profile — the attribute
      was back but the style recalculation had not landed. Both halves of this
      assertion are about where the page ENDS UP, so both wait for it.
    */
    await expect.poll(() => background(page)).toBe(dark);
  });

  /*
    The CSP check. The script is inline under a nonce-based `script-src` with
    no `unsafe-inline`, so a missing nonce is refused by the browser — which
    reports it as a console error and nothing else. Without this, that failure
    looks exactly like "the theme did not stick".
  */
  test("the inline script is not refused by the Content Security Policy", async ({ page }) => {
    const refusals: string[] = [];
    page.on("console", (message) => {
      const text = message.text();
      if (/content security policy|refused to execute/i.test(text)) refusals.push(text);
    });

    await page.goto("/");
    await revealThemeControl(page);
    await page.getByRole("radio", { name: "Dark" }).check();
    await page.goto("/");
    await revealThemeControl(page);

    /*
      No `domcontentloaded` wait here, and no assertion about the attribute at
      that instant — see the note on the previous test for why sampling mid-
      hydration is a race. This one is only about whether the browser was
      willing to run the script at all.
    */
    expect(refusals).toEqual([]);
    await expect.poll(() => stamped(page)).toBe("dark");
  });

  /*
    System removes the attribute rather than stamping a resolved value.

    Stamping "light" or "dark" would freeze the theme at whatever the operating
    system reported on load, so a laptop switching to dark at dusk would leave
    the register bright until the next reload. With no attribute, the media
    query decides continuously.
  */
  test("System hands control back to the operating system", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await revealThemeControl(page);

    await page.getByRole("radio", { name: "Light" }).check();
    expect(await stamped(page)).toBe("light");
    const forcedLight = await background(page);

    await page.getByRole("radio", { name: "System" }).check();
    expect(await stamped(page)).toBeNull();
    expect(await background(page)).not.toBe(forcedLight);

    // And it keeps following: flipping the OS setting moves the page with it,
    // with no reload and no listener in the application.
    await page.emulateMedia({ colorScheme: "light" });
    expect(await background(page)).toBe(forcedLight);
  });

  test("the stored choice is reflected in which button reads as pressed", async ({ page }) => {
    await page.goto("/");
    await revealThemeControl(page);
    await page.getByRole("radio", { name: "Dark" }).check();

    await page.goto("/owners");
    await revealThemeControl(page);
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "System" })).not.toBeChecked();
  });
});
