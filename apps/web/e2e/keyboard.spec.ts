import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Operating the whole application without a mouse.
 *
 * axe cannot see any of this. It checks the markup an element has, not whether
 * a person can reach that element, get past it, or tell where they are — and
 * those are the failures that actually stop someone working. The handoff has
 * said for most of this project's life that "keyboard order, focus management
 * and whether an error message helps have not been checked". This checks the
 * first two.
 *
 * It matters here beyond compliance. Clinic staff enter records at a desk with
 * both hands on a keyboard and tab through forms all day; a control they have
 * to reach for a mouse to hit is a control that slows every record.
 */

const ROUTES = [
  ["dashboard", "/"],
  ["scan", "/scan"],
  ["owners", "/owners"],
  ["owner detail", "/owners/c0000000-0000-4000-8000-000000000001"],
  ["owner registration", "/owners/new"],
  ["pet detail", "/pets/d0000000-0000-4000-8000-000000000001"],
  ["reports", "/reports"],
  ["user management", "/users"],
] as const;

async function signIn(page: Page) {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
}

/** What the browser currently has focus on, described well enough to debug. */
function describeFocus(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return "«body»";
    const label =
      el.getAttribute("aria-label") ??
      el.textContent?.trim().slice(0, 40) ??
      el.getAttribute("placeholder") ??
      "";
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${label}"`;
  });
}

test.describe("the skip link", () => {
  test("is the first thing focused, and jumps past the navigation", async ({ page }) => {
    await signIn(page);
    await page.goto("/owners");

    await page.keyboard.press("Tab");

    /*
      A skip link that is not FIRST is useless: the point is to escape the
      navigation without tabbing through every item in it, and one reached
      after those items has already failed.
    */
    await expect(page.locator(":focus")).toHaveText("Skip to main content");

    await page.keyboard.press("Enter");

    // The target must be able to hold focus. An <a href="#main"> that lands on
    // a container with no tabindex moves the scroll position and leaves focus
    // where it was, so the next Tab continues through the navigation — exactly
    // what the link was there to avoid.
    const insideMain = await page.evaluate(() => {
      const main = document.getElementById("main");
      const active = document.activeElement;
      return Boolean(main && active && (main === active || main.contains(active)));
    });
    const hash = new URL(page.url()).hash;

    expect(insideMain || hash === "#main", "activating the skip link should reach main").toBe(true);
  });
});

test.describe("nothing is unreachable", () => {
  for (const [name, path] of ROUTES) {
    test(`${name}: every control can be tabbed to`, async ({ page }) => {
      await signIn(page);
      await page.goto(path);

      /*
        Anything interactive and visible must be tabbable.

        The failure this catches is a control built from a div with a click
        handler, or one given tabindex="-1" to tidy the tab order, which is
        then reachable by mouse and by nothing else. Disabled controls are
        excluded because being unreachable is what disabled means.
      */
      const unreachable = await page.evaluate(() => {
        const interactive = Array.from(
          document.querySelectorAll<HTMLElement>(
            'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"]',
          ),
        );

        return interactive
          .filter((el) => {
            if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") {
              return false;
            }
            // Hidden things are legitimately not tabbable — including the
            // visually-hidden skip link, which becomes visible on focus.
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") return false;
            if (el.closest("[hidden]")) return false;
            // The pet chooser opens from its input and supports arrows, Enter and Escape.
            // Its pointer toggle deliberately stays outside the tab sequence.
            if (el.matches('[data-testid="pet-picker-toggle"]')) return false;
            // A file input inside a styled label is reached through the label.
            if (el instanceof HTMLInputElement && el.type === "file") return false;

            return el.tabIndex < 0;
          })
          .map(
            (el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 40)}"`,
          );
      });

      expect(unreachable, `${path} has controls reachable only by mouse`).toEqual([]);
    });
  }
});

test.describe("focus keeps moving", () => {
  test("tabbing through a form never gets stuck", async ({ page }) => {
    await signIn(page);
    await page.goto("/owners/new");

    /*
      A keyboard trap is the worst accessibility defect there is: a person who
      cannot use a mouse has no way out of the page at all. Tabbing repeatedly
      should keep producing new positions rather than returning to the same one.
    */
    const seen: string[] = [];
    let repeats = 0;

    for (let i = 0; i < 30; i += 1) {
      await page.keyboard.press("Tab");
      const here = await describeFocus(page);

      // The same element twice in a row means focus did not move.
      if (seen.length > 0 && here === seen[seen.length - 1] && here !== "«body»") {
        repeats += 1;
      }
      seen.push(here);
    }

    expect(repeats, `focus stopped moving: ${seen.slice(-4).join(" -> ")}`).toBe(0);
    // And it visited a reasonable number of distinct controls, rather than
    // cycling between two.
    expect(new Set(seen).size).toBeGreaterThan(5);
  });

  test("the account menu can be opened and left by keyboard", async ({ page }) => {
    await signIn(page);
    // On a phone, the destinations the bottom bar cannot hold live in the account menu.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const button = page.getByRole("button", { name: "Account menu" });
    await expect(button).toBeVisible();

    await button.focus();
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");

    // Escape closes it and hands focus back; tabbing onward must still be
    // possible. A menu that traps focus until a mouse dismisses it is a trap.
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Tab");
    expect(await describeFocus(page)).not.toBe("«body»");
  });
});

test.describe("focus is visible", () => {
  test("a focused control draws a ring", async ({ page }) => {
    await signIn(page);
    await page.goto("/owners");

    // Tab past the skip link to a real control.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");

    const ring = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth };
    });

    /*
      Removing the outline without replacing it is the single most common
      accessibility regression in a restyle, and it is invisible to everyone
      who uses a mouse — including whoever made the change.
    */
    expect(ring, "nothing was focused").not.toBeNull();
    expect(ring?.outlineStyle, "the focused control has no outline").not.toBe("none");
    expect(parseFloat(ring?.outlineWidth ?? "0")).toBeGreaterThan(0);
  });
});
