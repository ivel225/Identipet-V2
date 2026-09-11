import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A synced household point says, in the audit trail, that it came from the
 * field — and it says so in the same words in both backends.
 *
 * The sentence used to be written once, by `apply.ts`, after either backend
 * returned. Moving the location audit into `write_household_location` made the
 * write and its entry atomic and quietly dropped the sentence: the database had
 * no reason parameter, so a synced point read exactly like one typed in at a
 * desk. `sync.db.spec.ts` asserts the words against PostgreSQL; it could not
 * see the loss only because its setup could not sign in at the time.
 *
 * Now it exists twice by necessity. The fixtures backend passes
 * `SYNCED_LOCATION_REASON` from TypeScript, and `apply_sync_operation` passes a
 * SQL literal, because that call happens inside the database where no
 * TypeScript value can reach it. Two spellings of one sentence are the shape
 * this project keeps finding drifted, so they are compared here.
 *
 * Read as source rather than imported: `access.ts` pulls in `server-only` and
 * the fixtures store, and what must agree is the TEXT.
 */

const WEB = join(import.meta.dirname, "../..");
const ACCESS = readFileSync(join(WEB, "src/lib/location/access.ts"), "utf8");
const MIGRATION = readFileSync(
  join(WEB, "../../supabase/migrations/20260910000033_audited_household_location_write.sql"),
  "utf8",
);

function typescriptReason(): string {
  const match = /export const SYNCED_LOCATION_REASON\s*=\s*"([^"]+)";/.exec(ACCESS);
  if (!match) throw new Error("SYNCED_LOCATION_REASON not found in access.ts");
  return match[1]!;
}

describe("the synced-location reason", () => {
  it("is found in TypeScript, so the comparison below is not vacuous", () => {
    expect(typescriptReason().length).toBeGreaterThan(10);
  });

  it("is the literal apply_sync_operation passes to write_household_location", () => {
    // Quoted as a SQL string. An apostrophe would need doubling, and the
    // sentence deliberately has none.
    expect(MIGRATION).toContain(`'${typescriptReason()}'`);
  });

  it("is passed on the sync path and nowhere else", () => {
    // Once. A second occurrence would mean some other writer is claiming its
    // points were synced from a device.
    expect(MIGRATION.split(`'${typescriptReason()}'`).length - 1).toBe(1);
  });

  it("reaches the audit entry rather than being accepted and dropped", () => {
    // The parameter existing is not enough; the entry has to use it.
    expect(MIGRATION).toMatch(/p_reason text default null/);
    expect(MIGRATION).toMatch(/p_owner_id,\s*p_reason,\s*jsonb_build_object\('householdLocation'/);
  });
});
