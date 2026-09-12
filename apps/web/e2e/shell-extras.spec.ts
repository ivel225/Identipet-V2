import { test, expect, type Page } from "@playwright/test";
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

test.describe("copying a tag ID", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  /**
   * A tag that remembers what was written to it, so a stock tag can be taken
   * all the way to confirmed — which is the only state that carries a printed
   * ID. Every seeded fixture tag has `label: null`, so there is nothing to
   * copy until one is made.
   */
  async function stubOneRealTag(page: Page) {
    await page.addInitScript(() => {
      const KEY = "e2e-fake-tag-contents";
      class FakeNDEFReader {
        private handlers: Record<string, ((event: unknown) => void)[]> = {};
        addEventListener(type: string, handler: (event: unknown) => void) {
          (this.handlers[type] ??= []).push(handler);
        }
        removeEventListener() {}
        async write(message: { records: { data: string }[] }) {
          localStorage.setItem(KEY, message.records[0]!.data);
        }
        async scan() {
          const stored = localStorage.getItem(KEY);
          setTimeout(() => {
            const records = stored
              ? [{ recordType: "text", encoding: "utf-8", data: new TextEncoder().encode(stored) }]
              : [];
            for (const handler of this.handlers.reading ?? []) handler({ message: { records } });
          }, 50);
        }
      }
      (window as unknown as { NDEFReader: unknown }).NDEFReader = FakeNDEFReader;
    });
  }

  test("puts it on the clipboard rather than leaving it to be retyped", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium",
      "Clipboard permissions are Chromium-only here.",
    );

    await stubOneRealTag(page);
    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "veterinary_staff", url: APP_ORIGIN }]);

    // A stock tag, written and read back, which is what gives it a printed ID.
    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    const idText = page.getByTestId("stock-tag-id");
    await expect(idText).toHaveText(/^CDO-\d{6}$/);
    const id = (await idText.textContent())!.trim();
    await page.getByRole("button", { name: "Write to tag" }).click();
    await expect(page.getByText(/Written\./)).toBeVisible();
    await page.goto("/scan");
    await page.getByRole("button", { name: /scan/i }).first().click();
    await expect(page.getByText("Written and confirmed.")).toBeVisible();

    // Onto an animal, where the ID is shown and where somebody would copy it.
    await page.goto("/pets/d0000000-0000-4000-8000-000000000002");
    await page.getByLabel("Link a tag from storage").fill(id);
    await page.getByRole("button", { name: "Link tag" }).click();
    await expect(page.getByTestId("tag-label").filter({ hasText: id })).toBeVisible();

    await page.getByRole("button", { name: `Copy tag ID ${id}` }).click();

    /*
      Read back from the clipboard. A button that says "Copied" and copied
      nothing is exactly the failure this exists to catch, and it is invisible
      without this line.
    */
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
    await expect(page.getByRole("button", { name: `tag ID ${id} copied` })).toBeVisible();
  });
});
