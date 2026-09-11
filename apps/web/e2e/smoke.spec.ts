import { test, expect } from "@playwright/test";
import { APP_ORIGIN } from "./support/origins";

test("app shell responds", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
});

test("serves a valid, installable web app manifest", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.status()).toBe(200);

  const manifest = await response.json();
  expect(manifest.short_name).toBe("IdentiPet");
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/");
  expect(Array.isArray(manifest.icons)).toBe(true);
  expect(manifest.icons.length).toBeGreaterThan(0);
});

test("manifest icons are actually fetchable", async ({ request }) => {
  for (const src of ["/icon.svg", "/icon-maskable.svg"]) {
    const response = await request.get(src);
    expect(response.status(), `${src} should be served`).toBe(200);
    expect(response.headers()["content-type"]).toContain("svg");
  }
});

test("security headers are applied", async ({ request }) => {
  const response = await request.get("/");
  const headers = response.headers();

  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["strict-transport-security"]).toBe("max-age=63072000; includeSubDomains");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"]).toContain("geolocation=(self)");
});

/**
 * No secret reaches the browser.
 *
 * This covers the DELIVERY path — what a real browser is handed over the wire,
 * with the server and the CSP in play. On its own it is much weaker than it
 * reads, in two ways worth stating rather than discovering later:
 *
 *   - It only sees the routes it visits. Next code-splits per route, so a
 *     secret in a chunk that no visited route loads is never fetched here. It
 *     now walks the privileged screens rather than just the dashboard.
 *   - It matches variable NAMES. A key assigned to an innocently-named
 *     constant is inlined by the bundler as a bare base64 string, and none of
 *     these names appear anywhere near it. That was demonstrated rather than
 *     assumed: a service_role JWT planted on a NEXT_PUBLIC_ variable shipped
 *     into a chunk every page loads, and all three assertions below passed.
 *
 * `pnpm check:bundle` is what actually enforces the brief's constraint. It
 * walks every emitted asset in `.next/static` regardless of route, decodes JWT
 * payloads instead of searching for the word "service_role", and matches the
 * VALUES of secret-shaped variables in the environment.
 *
 * Both are kept deliberately: this one proves the wire, that one proves the
 * build.
 */
test("no service-role key or secret leaks over the wire", async ({ page }) => {
  const scriptBodies: string[] = [];

  page.on("response", async (response) => {
    const url = response.url();
    if (url.endsWith(".js") && response.status() === 200) {
      scriptBodies.push(await response.text().catch(() => ""));
    }
  });

  await page
    .context()
    .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);

  /*
    Signed in as an administrator and across several routes, because the chunks
    behind a capability gate are the ones most likely to reference a
    server-only value by mistake, and they are exactly the chunks an anonymous
    visit to "/" never downloads.
  */
  for (const route of ["/", "/map", "/reports", "/users", "/audit"]) {
    await page.goto(route, { waitUntil: "networkidle" });
  }

  const haystack = scriptBodies.join("\n");
  expect(scriptBodies.length, "no scripts were captured, so this proved nothing").toBeGreaterThan(
    0,
  );

  // These must never be compiled into browser-delivered JavaScript.
  expect(haystack).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  expect(haystack).not.toContain("service_role");
  expect(haystack).not.toContain("SUPABASE_DB_URL");
});

/**
 * The Content Security Policy.
 *
 * `next.config.ts` carried a CSP for `/sw.js` and nothing else, so the
 * application itself — a staff tool holding household names, contact numbers,
 * photographs and exact coordinates — had no script restriction at all. One
 * injected script could read every one of those and post them anywhere.
 *
 * These assert the shape of the policy rather than its exact text, so
 * tightening it does not fail them and weakening it does.
 */
test.describe("content security policy", () => {
  async function csp(page: import("@playwright/test").Page) {
    const response = await page.request.get("/");
    return response.headers()["content-security-policy"] ?? "";
  }

  test("is present on a page, not only on the service worker", async ({ page }) => {
    expect(await csp(page)).not.toBe("");
  });

  test("locks scripts to a per-request nonce", async ({ page }) => {
    const policy = await csp(page);

    expect(policy).toContain("'strict-dynamic'");
    expect(policy).toMatch(/script-src[^;]*'nonce-[A-Za-z0-9+/=_-]{16,}'/);
    // 'unsafe-inline' in script-src would defeat the nonce entirely — browsers
    // ignore it when a nonce is present, but writing it signals the opposite
    // intent to whoever reads this next.
    expect(policy).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  test("mints a different nonce on every request", async ({ page }) => {
    const first = (await csp(page)).match(/'nonce-([^']+)'/)?.[1];
    const second = (await csp(page)).match(/'nonce-([^']+)'/)?.[1];

    expect(first).toBeTruthy();
    // A fixed nonce is not a nonce; it is a password an attacker can read off
    // the page they are attacking.
    expect(second).not.toBe(first);
  });

  test("allows exactly one external origin, the map tiles", async ({ page }) => {
    const policy = await csp(page);
    const origins = [...policy.matchAll(/https?:\/\/[^\s;]+/g)].map((m) => m[0]);

    // Photographs, fonts and every API response are same-origin by design.
    expect([...new Set(origins)]).toEqual(["https://tiles.openfreemap.org"]);
  });

  test("forbids objects, framing and base-tag hijacking", async ({ page }) => {
    const policy = await csp(page);

    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("frame-ancestors 'none'");
    // Without base-uri, an injected <base> silently redirects every relative
    // URL on the page, including the API calls.
    expect(policy).toContain("base-uri 'self'");
    expect(policy).toContain("form-action 'self'");
  });
});

/**
 * The policy must not block the application's own scripts.
 *
 * Adding the CSP broke exactly one page and no test noticed. `/offline` was
 * the only statically prerendered route, so its HTML was built once with no
 * nonce to stamp, and every script on it was refused — the page arrived with
 * no JavaScript at all. The markup still read correctly, which is why 387
 * passing tests said nothing: the failure lived in the console.
 *
 * This asserts the absence of that, on the routes most likely to regress: the
 * one that broke, a server-rendered page, and the two that carry the heaviest
 * client components.
 */
test.describe("the CSP does not block the app itself", () => {
  for (const [name, path] of [
    ["the offline fallback", "/offline"],
    ["the dashboard", "/"],
    ["the household map", "/map"],
    ["a pet record", "/pets/d0000000-0000-4000-8000-000000000001"],
  ] as const) {
    test(`${name} loads every script it asks for`, async ({ page }) => {
      await page
        .context()
        .addCookies([{ name: "identipet_dev_role", value: "administrator", url: APP_ORIGIN }]);

      const refused: string[] = [];
      page.on("console", (message) => {
        const text = message.text();
        if (message.type() === "error" && text.includes("Content Security Policy")) {
          refused.push(text.slice(0, 160));
        }
      });
      page.on("requestfailed", (request) => {
        if (request.failure()?.errorText === "csp") refused.push(`blocked: ${request.url()}`);
      });

      await page.goto(path, { waitUntil: "networkidle" });

      expect(refused, `${path} had scripts refused by the CSP`).toEqual([]);
    });
  }
});
