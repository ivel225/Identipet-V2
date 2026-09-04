import { defineConfig, devices } from "@playwright/test";
import { DB_ORIGIN } from "./e2e/support/origins";

/**
 * The end-to-end suite, against PostgreSQL.
 *
 * ## Why this exists
 *
 * `playwright.config.ts` runs 587 tests and not one of them touches the
 * database. They run on the in-memory fixtures, which have no Row Level
 * Security, no CHECK constraints and no policies — so a whole class of defect
 * is invisible to all of them at once.
 *
 * That is not a theory. Every defect found by running this application against
 * a live database was in that blind spot: a seed digest the application could
 * never match, a scan message that lied about a tag's state, and — the worst —
 * field personnel who could never capture a location for a verified household,
 * because the write depended on a policy that had no branch for the
 * entitlement it ran on. All three passed the full suite. See HANDOFF.md §12.0.
 *
 * This config is the beginning of closing that. It is deliberately small: the
 * point is not to re-run 587 tests against Postgres, it is to run the handful
 * whose ANSWER DIFFERS between the two backends, and to keep running them.
 *
 * ## Why it is separate rather than another project
 *
 * Playwright starts every `webServer` in a config whenever any project in it
 * runs. Folding this in would mean `pnpm test:e2e` needed Docker, and the
 * project's convention is the opposite — `check:db` is kept out of `verify`
 * for exactly this reason. A gate that cannot run without a daemon should say
 * so and be invoked deliberately, not silently become a prerequisite of the
 * gate everyone runs.
 *
 * ## What it needs
 *
 *   npx supabase start          # the stack this talks to
 *   npx supabase db reset       # a known, seeded state
 *   pnpm test:e2e:db
 *
 * ## It leaves residue, on purpose
 *
 * Nothing here resets the database. A run creates staff accounts and tags and
 * leaves them, so a second run without `db reset` starts from a fuller
 * register than the first.
 *
 * That is a deliberate trade rather than an oversight: a global reset would
 * add roughly half a minute to every run and would silently destroy whatever
 * somebody had in their local stack. The cost is that every test here has to
 * be written to tolerate residue — unique emails per run, its own tags, counts
 * asserted relatively rather than absolutely. A test that asserts "there are
 * three owners" will pass once and never again, and that is the reviewer's
 * thing to watch for.
 *
 * It signs in as real seeded accounts through the real form. There is no
 * development role switcher here — that is gated on the fixtures flag and does
 * not exist in this build, which is precisely why these tests can see things
 * the other suite cannot.
 */
const PORT = Number(new URL(DB_ORIGIN).port);

export default defineConfig({
  testDir: "./e2e-db",
  /*
    SERIAL, not parallel, and it is not a performance decision.

    These tests share one database. The fixtures suite gets away with
    parallelism because each worker mutates an in-memory store the others
    cannot see; here a tag issued by one test is visible to every other, and
    the seeded fixtures they assert on are a single shared set of rows.
  */
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  /*
    No retries. A retry against a shared database re-runs a test whose first
    attempt may already have changed the rows it depends on, so a green retry
    can mean less than the red attempt did.
  */
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: DB_ORIGIN,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "setup",
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: "postgres",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
      testIgnore: [/auth\.setup\.ts/],
    },
  ],
  webServer: {
    /*
      A production build, like the fixtures suite, and pointed at PostgreSQL.

      `IDENTIPET_DATA_SOURCE` is read at request time rather than baked in, so
      one build serves either backend — but it is set for the build too, so
      that anything deciding at build time decides the same way the server
      will.
    */
    command: `pnpm build && pnpm start --port ${PORT}`,
    url: DB_ORIGIN,
    env: { IDENTIPET_DATA_SOURCE: "supabase" },
    // Same reasoning as the fixtures config: reuse would silently test a
    // previous build.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
