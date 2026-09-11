import { test, expect, type Page } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

/**
 * Every route, loaded and looked at.
 *
 * The rest of the suite asserts specific behaviour on specific screens. This
 * asserts the things that are true of every screen and that nobody writes a
 * test for: it answers, it does not log an error, it does not fail a request,
 * and it does not scroll sideways.
 *
 * It exists because a manual sweep found something 387 targeted tests could
 * not. Adding a Content Security Policy silently broke `/offline` — the only
 * statically prerendered page, so its build-time HTML had no nonce for the
 * per-request policy to match, and every script on it was refused. The page
 * arrived with no JavaScript at all. Nothing failed, because the content is
 * server-rendered and reads correctly with scripts dead. The failure was
 * visible only in the console, and only if someone was looking.
 *
 * Runs on both device projects, so the overflow check covers 375px — where a
 * layout regression shows up first and where field staff actually work.
 */

const ROUTES = [
  ["dashboard", "/"],
  ["scan", "/scan"],
  ["pets", "/pets"],
  ["pet detail", "/pets/d0000000-0000-4000-8000-000000000001"],
  ["pet registration", "/pets/new"],
  ["owners", "/owners"],
  ["owner detail", "/owners/c0000000-0000-4000-8000-000000000001"],
  ["owner registration", "/owners/new"],
  ["household map", "/map"],
  ["reports", "/reports"],
  ["audit log", "/audit"],
  ["user management", "/users"],
  ["offline fallback", "/offline"],
] as const;

const ORIGIN = APP_ORIGIN;

/**
 * Noise that is not the application's fault.
 *
 * Deliberately short. Every entry here is a hole in the check, so each one has
 * to earn its place — the temptation when this goes red is to silence it, and
 * that is how a sweep like this stops being worth running.
 */
function isOurProblem(text: string): boolean {
  // Next's dev-time hot reload socket. Absent from the production build these
  // tests run against, but harmless to exclude and confusing to debug.
  if (text.includes("_next/hmr")) return false;

  /*
    "Failed to load resource: the server responded with a status of 404 ()".

    Chromium logs this with NO URL, so it cannot be attributed to an origin.
    Ignoring the message is not ignoring the failure: the response listener
    below sees the same event WITH the url, and judges it there.

    This mattered. The map page failed intermittently on this message alone,
    and it turned out to be a tile the map host does not have at that zoom —
    nothing this codebase controls, and not reproducible when run on its own.
  */
  if (text.startsWith("Failed to load resource")) return false;

  return true;
}

function watch(page: Page) {
  const problems: string[] = [];

  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (isOurProblem(text)) problems.push(`console: ${text.slice(0, 180)}`);
  });

  page.on("pageerror", (error) => {
    problems.push(`uncaught: ${String(error).slice(0, 180)}`);
  });

  /*
    A 4xx or 5xx is a SUCCESSFUL response as far as the network is concerned,
    so `requestfailed` never fires for one. It has to be caught here.

    Only same-origin responses count. A tile host returning 404 for a tile it
    does not have is a fact about the map data, not a defect in this
    application, and failing a build on it would make this sweep something
    people re-run rather than read.
  */
  page.on("response", (response) => {
    if (response.status() < 400) return;
    if (!response.url().startsWith(ORIGIN)) return;
    problems.push(`${response.status()} from ${response.url().slice(ORIGIN.length) || "/"}`);
  });

  page.on("requestfailed", (request) => {
    const reason = request.failure()?.errorText ?? "";
    // An aborted request is usually navigation cancelling its own fetches.
    if (reason.includes("ERR_ABORTED")) return;
    if (!request.url().startsWith(ORIGIN)) return;
    problems.push(`request failed (${reason}): ${request.url().slice(ORIGIN.length)}`);
  });

  return problems;
}

test.describe("every route", () => {
  test.beforeEach(async ({ page }) => {
    await page
      .context()
      .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
  });

  for (const [name, path] of ROUTES) {
    test(`${name} loads clean`, async ({ page }) => {
      const problems = watch(page);

      const response = await page.goto(path, { waitUntil: "networkidle" });
      expect(response?.status(), `${path} should answer 200`).toBe(200);

      // The map fetches a style and tiles after first paint; everything else is
      // server-rendered and settled by networkidle.
      if (path === "/map") await page.waitForTimeout(1500);

      expect(problems, `${path} logged errors`).toEqual([]);

      /*
        Horizontal overflow.

        A page wider than its own viewport is the classic mobile regression:
        one element with a fixed width, and the whole document scrolls
        sideways. It has happened here before — the header needed ~392px at
        375px and pushed the document into horizontal scroll.
      */
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(0);
    });
  }
});

test("an unknown URL uses the IdentiPet 404 page", async ({ page }) => {
  const response = await page.goto("/this-page-does-not-exist", { waitUntil: "networkidle" });

  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to sign in" })).toHaveAttribute(
    "href",
    "/sign-in",
  );
});

test("owner contact values open the phone and mail applications", async ({ page }) => {
  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);
  await page.goto("/owners/c0000000-0000-4000-8000-000000000001", { waitUntil: "networkidle" });

  await expect(page.getByText(/^Last updated/)).toBeVisible();
  await expect(page.getByRole("link", { name: "+63 917 555 0101" })).toHaveAttribute(
    "href",
    "tel:+639175550101",
  );
  await expect(page.getByRole("link", { name: "owner1@example.test" })).toHaveAttribute(
    "href",
    "mailto:owner1@example.test",
  );
});
