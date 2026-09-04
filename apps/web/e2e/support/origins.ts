/**
 * Where the suite talks to.
 *
 * One definition, imported by both `playwright.config.ts` and every spec that
 * sets a cookie. A cookie is scoped to an origin, so a spec holding its own
 * copy of the port silently stops authenticating the moment the port moves —
 * and the failure reads as an authorization bug rather than a wrong constant.
 *
 * Neither of these is 3000. That is where `pnpm dev` lives, and the suite used
 * to take it: `reuseExistingServer` adopted whatever dev server happened to be
 * running, so the tests ran against `next dev` and whatever its in-memory store
 * had accumulated instead of the clean production build they intend to test.
 * Running the suite also meant killing that server, so anyone looking at the
 * app in a browser watched it die.
 */

/** The production build the suite is really testing. */
export const APP_ORIGIN = "http://localhost:3200";

/**
 * A development build, for the hydration project alone.
 *
 * React reports a server/client mismatch in development and patches it silently
 * in production, so that one spec cannot use the build above.
 *
 * This IS 3000, and it is reused rather than started fresh, which is the
 * opposite of the rule above. Two reasons it is safe here and nowhere else.
 *
 * Next refuses to run a second `next dev` for the same project directory at
 * all, on any port — so a dedicated dev port is not available, only a fight
 * over the one that exists.
 *
 * And the objection to reuse does not apply. Reusing a dev server means
 * inheriting whatever its in-memory store has accumulated, which is fatal for a
 * test that asserts on data and irrelevant to one that asserts the server and
 * the client rendered the same markup. Stale households do not cause a
 * hydration mismatch.
 */
export const DEV_ORIGIN = "http://localhost:3000";

/**
 * A production build pointed at PostgreSQL, for the database suite alone.
 *
 * Its own port because it must never be confused with 3200. That one runs on
 * fixtures and needs no Docker; this one refuses to start without a live
 * Supabase stack, which is why it lives behind its own config and its own
 * script rather than inside `pnpm test:e2e`. Same reasoning as `check:db`
 * being kept out of `verify`: a gate that cannot run is worse than one that
 * says so.
 */
export const DB_ORIGIN = "http://localhost:3300";
