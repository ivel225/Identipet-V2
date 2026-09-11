import { defineConfig, devices } from "@playwright/test";
import { APP_ORIGIN, DEV_ORIGIN } from "./e2e/support/origins";

/**
 * Ports.
 *
 * The suite deliberately avoids 3000, which is where `pnpm dev` lives.
 *
 * It used to use it, with `reuseExistingServer`, and that had two costs. Any
 * dev server someone had open was silently adopted as the target — so the
 * suite tested `next dev` with whatever the in-memory store had accumulated,
 * instead of the clean production build it intends to test, and produced
 * failures that were not real. And running the suite meant killing that server
 * first, so whoever was looking at the app in a browser watched it die.
 *
 * Two dedicated ports cost nothing and remove both problems: the app stays up
 * at 3000 all day, and every run starts from a build of its own.
 */
const PORT = Number(new URL(APP_ORIGIN).port);
const baseURL = APP_ORIGIN;

const devURL = DEV_ORIGIN;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // One local retry, for transient socket resets only.
  //
  // Under ~10-way parallelism against a single Node server, an occasional
  // ECONNRESET surfaces on a POST — a keep-alive socket being reused as the
  // server closes it. It is a harness artefact, not the app buckling: the
  // sync endpoint was load-probed at 400 requests / 40 concurrent with zero
  // resets and zero non-200s.
  //
  // Playwright reports a retried test as FLAKY rather than passed, so this
  // surfaces the problem instead of hiding it. Any test that needs the retry
  // regularly should be investigated, not accepted.
  retries: process.env.CI ? 2 : 1,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    // Desktop administration profile.
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      // hydration.spec runs against the dev server on its own project below.
      testIgnore: ["**/hydration.spec.ts"],
    },
    // Android field-personnel profile. Note: Web NFC cannot be exercised here —
    // Playwright has no NDEFReader implementation. Physical NFC verification is
    // tracked separately as a hardware checklist (see PLAN.md Chunk 15).
    {
      name: "android",
      use: { ...devices["Pixel 7"] },
      // users.spec mutates global staff state (roles, activation, permission
      // exceptions) against a single shared server. `serial` mode orders tests
      // WITHIN a project but not ACROSS them, so running it on both profiles
      // concurrently races: one project removes the exception another just
      // granted. It tests server-side guards rather than layout, so one
      // project is the right amount of coverage.
      //
      // duplicates.spec creates households on purpose similar to each other.
      // Run on both profiles, each project creates a TWIN of every household
      // the other made — same base name, different random suffix — and those
      // twins are similar enough to flag each other, so "an unrelated
      // household is left alone" fails against a warning that is technically
      // correct. It asserts a server-side similarity score and a line of text,
      // not layout.
      /*
        performance.spec measures server timing, which does not vary by
        viewport. Running it twice would double the noise and the runtime for
        the same number.
      */
      /*
        rate-limit.spec spends a real per-staff budget on the shared server.
        Run on both projects, the second meets a budget the first already
        exhausted and its "allowed" assertions fail. It asserts a server-side
        guard and an HTTP status, not layout.
      */
      testIgnore: [
        "**/users.spec.ts",
        "**/duplicates.spec.ts",
        "**/hydration.spec.ts",
        "**/performance.spec.ts",
        "**/rate-limit.spec.ts",
      ],
    },
    /*
      Hydration, against the DEVELOPMENT server.

      Its own project because it needs its own baseURL. A production build
      cannot see a hydration mismatch: React discards the server subtree and
      re-renders on the client with no console error. Verified, not assumed —
      a deliberately planted mismatch passed the production sweep.
    */
    {
      name: "hydration",
      testMatch: ["**/hydration.spec.ts"],
      use: { ...devices["Desktop Chrome"], baseURL: devURL },
    },
  ],
  webServer: [
    {
      // Next.js docs recommend E2E against a production build; dev mode is not
      // a reliable reference, particularly for offline behaviour.
      command: `pnpm build && pnpm start --port ${PORT}`,
      url: baseURL,
      /*
        NEVER reuse a server here, even locally.

        Reuse looks like a free speed-up and is actually a correctness hole. The
        command builds and then serves; adopting a server someone already has on
        this port skips the build, so the suite runs against whatever that
        server was started from. Edit code, re-run, and every test passes
        against the PREVIOUS build — a green suite that proves nothing about the
        change being tested.

        This is not hypothetical. It happened during development: a `pnpm start`
        was already holding 3200, a fresh `pnpm build` overwrote .next
        underneath it, and the old process kept answering — serving HTML that
        referenced chunks no longer on disk, so fonts and stylesheets 500'd
        while the page still returned 200.

        With reuse off, an occupied port is a loud startup failure instead of a
        silent lie. Anything wanting a server to poke at by hand should take a
        different port; this one belongs to the suite.
      */
      reuseExistingServer: false,
      timeout: 180_000,
      // Production-build tests use in-memory fixtures. This is the only
      // process allowed to enable the fixture role switcher in a production
      // build; deployed production remains fail-closed.
      //
      // The data source is pinned here, not left to `.env.local`: a developer's
      // `.env.local` may point at the local database, and a variable already in
      // the environment beats a `.env` file. Without this the whole suite would
      // run against real rows with no role switcher.
      env: { ...process.env, IDENTIPET_E2E: "1", IDENTIPET_DATA_SOURCE: "fixtures" },
    },
    {
      /*
        The dev server, for the hydration project only. React reports a
        server/client mismatch here and nowhere else.

        Reused when one is already running, unlike the production server above.
        Next refuses to start a second `next dev` for the same project on any
        port, so there is no dedicated port to take — and reuse costs nothing
        here, because a stale in-memory store cannot cause a render mismatch.
      */
      command: "pnpm dev",
      url: devURL,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
      // Pinned to fixtures for the same reason as the production server above.
      env: { ...process.env, IDENTIPET_DATA_SOURCE: "fixtures" },
    },
  ],
});
