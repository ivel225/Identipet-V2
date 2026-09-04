/**
 * The seeded accounts this suite signs in as, and where their sessions are kept.
 *
 * A plain module, not a test file: Playwright refuses to let one test file
 * import another, so anything shared between `auth.setup.ts` and the specs has
 * to live outside both.
 */

/**
 * From `supabase/seed.sql`.
 *
 * The password is in that file too, in plaintext, and it is not a secret — the
 * accounts exist only inside a container that `supabase db reset` destroys, and
 * they grant nothing anywhere else.
 */
export const ACCOUNTS = {
  administrator: { email: "ana.reyes@cdo.local", name: "Ana Reyes" },
  veterinary_staff: { email: "lito.santos@cdo.local", name: "Dr. Lito Santos" },
  field_personnel: { email: "jonas.uy@cdo.local", name: "Jonas Uy" },
} as const;

export type Role = keyof typeof ACCOUNTS;

export const PASSWORD = "identipet-local";

/**
 * Where a signed-in session is saved.
 *
 * Relative to the working directory Playwright is invoked from, which is
 * `apps/web` — the same assumption `playwright.db.config.ts` makes for its
 * `testDir`. Written as a plain string rather than resolved from
 * `import.meta`, which Playwright's transpilation of these files does not
 * support.
 */
export function statePath(role: Role): string {
  return `e2e-db/.auth/${role}.json`;
}

/** From `supabase/seed.sql`: Bantay's tag, and the code the documentation quotes. */
export const SEEDED_TAG = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
