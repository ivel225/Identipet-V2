import { defineConfig, devices } from "@playwright/test";

const PORT = 3000;
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    // Desktop administration profile.
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Android field-personnel profile. Note: Web NFC cannot be exercised here —
    // Playwright has no NDEFReader implementation. Physical NFC verification is
    // tracked separately as a hardware checklist (see PLAN.md Chunk 15).
    { name: "android", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    // Next.js docs recommend E2E against a production build; dev mode is not a
    // reliable reference, particularly for offline behaviour.
    command: "pnpm build && pnpm start",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
