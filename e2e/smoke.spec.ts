import { test, expect } from "@playwright/test";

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
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"]).toContain("geolocation=(self)");
});

test("no service-role key or secret leaks into the client bundle", async ({ page }) => {
  const scriptBodies: string[] = [];

  page.on("response", async (response) => {
    const url = response.url();
    if (url.endsWith(".js") && response.status() === 200) {
      scriptBodies.push(await response.text().catch(() => ""));
    }
  });

  await page.goto("/", { waitUntil: "networkidle" });

  const haystack = scriptBodies.join("\n");
  // These must never be compiled into browser-delivered JavaScript.
  expect(haystack).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  expect(haystack).not.toContain("service_role");
  expect(haystack).not.toContain("SUPABASE_DB_URL");
});
