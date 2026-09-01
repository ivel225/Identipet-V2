/**
 * Test stub for the `server-only` package.
 *
 * `server-only` deliberately throws when resolved under a client condition,
 * which is exactly what makes it useful in the app: importing a server module
 * into a client bundle fails the build rather than silently shipping report
 * generation or token hashing to the browser.
 *
 * Vitest resolves that same client condition, so a unit test importing one of
 * those modules would fail for a reason that has nothing to do with the test.
 * vitest.config.mts aliases the package here. The guard stays real in the app
 * build; only the test runner sees this no-op.
 */
export {};
