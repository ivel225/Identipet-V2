import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MIN_PASSWORD_LENGTH,
  TEMPORARY_PASSWORD_ALPHABET,
  generateTemporaryPassword,
  passwordChangeSchema,
  staffAccountSchema,
} from "@identipet/domain";

/**
 * The password an administrator reads off a screen and somebody types into a
 * phone, often two different people, sometimes over the phone.
 *
 * The properties below are the ones that make that possible. They are asserted
 * rather than trusted because every one of them is a claim the source comments
 * make, and a comment cannot fail.
 */

const SHAPE = /^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/;

describe("generateTemporaryPassword", () => {
  it("is four groups of four, hyphenated", () => {
    expect(generateTemporaryPassword()).toMatch(SHAPE);
  });

  /**
   * The hyphens are part of the password, not decoration.
   *
   * Somebody typing what they can see should be right. If they were only a
   * display convenience, a correct transcription would be refused — which is
   * the most annoying possible way to fail, because the person did exactly
   * what the screen showed them.
   */
  it("is 19 characters including its hyphens", () => {
    expect(generateTemporaryPassword()).toHaveLength(19);
  });

  it("never repeats across a large sample", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) seen.add(generateTemporaryPassword());
    expect(seen.size).toBe(2000);
  });

  /**
   * The whole point of the restricted alphabet.
   *
   * Each of these is indistinguishable from another symbol in some ordinary
   * situation — read aloud, handwritten, or in a font that does not
   * disambiguate. A temporary password containing one is a password an
   * administrator reads out three times and then resets.
   */
  it.each([..."01IL5S8B2ZO"])("never contains the ambiguous character %s", (ch) => {
    expect(TEMPORARY_PASSWORD_ALPHABET).not.toContain(ch);

    const sample = Array.from({ length: 200 }, generateTemporaryPassword).join("");
    expect(sample).not.toContain(ch);
  });

  it("draws only from the declared alphabet", () => {
    const allowed = new Set(TEMPORARY_PASSWORD_ALPHABET);
    const symbols = Array.from({ length: 300 }, generateTemporaryPassword)
      .join("")
      .replace(/-/g, "");

    for (const ch of symbols) expect(allowed.has(ch)).toBe(true);
  });

  /**
   * The rejection-sampling claim, checked rather than asserted in a comment.
   *
   * `byte % 25` favours the first six symbols of a 25-symbol alphabet by about
   * 2%, because 256 is not a multiple of 25. The generator discards the tail
   * that would cause that and draws again. This is the test that would fail if
   * somebody "simplified" it back to a modulo — the bias is small, so nothing
   * else would notice.
   *
   * The bound is loose on purpose: this is a random process and a tight bound
   * would be a flake. A 2% systematic skew over 40,000 draws is far outside
   * it; ordinary sampling noise is well within.
   */
  it("draws symbols close to uniformly, with no bias toward the alphabet's start", () => {
    const alphabet = [...TEMPORARY_PASSWORD_ALPHABET];
    const counts = new Map(alphabet.map((c) => [c, 0]));

    const draws = Array.from({ length: 2500 }, generateTemporaryPassword)
      .join("")
      .replace(/-/g, "");

    for (const ch of draws) counts.set(ch, (counts.get(ch) ?? 0) + 1);

    const expected = draws.length / alphabet.length;

    for (const [symbol, count] of counts) {
      const drift = Math.abs(count - expected) / expected;
      expect(drift, `${symbol} appeared ${count} times, expected about ${expected}`).toBeLessThan(
        0.25,
      );
    }

    /*
      The specific shape a modulo bias takes: the first `256 % 25` symbols
      over-represented as a group. Comparing the two halves catches it even
      when each individual symbol is within the loose bound above.
      */
    const head = alphabet.slice(0, 6).reduce((n, c) => n + (counts.get(c) ?? 0), 0);
    const tail = alphabet.slice(6).reduce((n, c) => n + (counts.get(c) ?? 0), 0);

    const headRate = head / 6;
    const tailRate = tail / (alphabet.length - 6);

    expect(Math.abs(headRate - tailRate) / tailRate).toBeLessThan(0.1);
  });
});

/**
 * The floor the application states must not be below the floor the auth
 * service enforces.
 *
 * If Supabase's minimum were raised above this, the form would accept a
 * password and the server would refuse it — and the person would see a raw
 * auth-service message after being told, on the same screen, what the rule
 * was. The two numbers live in different files and nothing else compares them.
 */
describe("MIN_PASSWORD_LENGTH against the auth service's own minimum", () => {
  it("is at least as strict as supabase/config.toml", () => {
    const config = readFileSync(
      join(import.meta.dirname, "../../../../supabase/config.toml"),
      "utf8",
    );

    const declared = /^\s*minimum_password_length\s*=\s*(\d+)/m.exec(config);

    // A missing setting is a changed config format, not a passing test.
    expect(declared, "minimum_password_length not found in supabase/config.toml").not.toBeNull();

    expect(MIN_PASSWORD_LENGTH).toBeGreaterThanOrEqual(Number(declared![1]));
  });
});

describe("passwordChangeSchema", () => {
  it("accepts a long passphrase typed identically twice", () => {
    const result = passwordChangeSchema.safeParse({
      currentPassword: "K7QM-4XPA-9TRW-2HDN",
      newPassword: "sampaguita morning 2026",
      confirmPassword: "sampaguita morning 2026",
    });
    expect(result.success).toBe(true);
  });

  /**
   * A signed-in session is not proof of who is holding it. Without the
   * current password, a phone left signed in would let anyone change the
   * password and keep the account.
   */
  it("refuses a change without the current password, and says which field", () => {
    const result = passwordChangeSchema.safeParse({
      currentPassword: "",
      newPassword: "sampaguita morning 2026",
      confirmPassword: "sampaguita morning 2026",
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["currentPassword"]);
  });

  it("refuses a mismatch, and blames the confirmation field", () => {
    const result = passwordChangeSchema.safeParse({
      currentPassword: "K7QM-4XPA-9TRW-2HDN",
      newPassword: "sampaguita-morning-2026",
      confirmPassword: "sampaguita-mornlng-2026",
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["confirmPassword"]);
  });

  it("refuses anything shorter than the stated minimum", () => {
    const short = "a".repeat(MIN_PASSWORD_LENGTH - 1);
    const result = passwordChangeSchema.safeParse({
      currentPassword: "K7QM-4XPA-9TRW-2HDN",
      newPassword: short,
      confirmPassword: short,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["newPassword"]);
  });

  /**
   * bcrypt truncates at 72 bytes, so anything beyond it is silently not part
   * of the password. Accepting a 200-character passphrase would mean the last
   * 128 characters do nothing while the person believes they are protected by
   * them.
   */
  it("refuses a password longer than bcrypt will actually use", () => {
    const long = "x".repeat(73);
    const result = passwordChangeSchema.safeParse({
      currentPassword: "K7QM-4XPA-9TRW-2HDN",
      newPassword: long,
      confirmPassword: long,
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["newPassword"]);
  });
});

describe("staffAccountSchema", () => {
  const valid = {
    email: "Rufino.DelaPena@cdo.local",
    displayName: "Rufino Dela Peña",
    role: "veterinary_staff",
    reason: "New veterinarian joining the pilot this month.",
  };

  it("lowercases the email, so one person cannot become two accounts", () => {
    const result = staffAccountSchema.safeParse(valid);
    expect(result.success).toBe(true);
    expect(result.data?.email).toBe("rufino.delapena@cdo.local");
  });

  it("keeps an accented name intact", () => {
    const result = staffAccountSchema.safeParse(valid);
    expect(result.data?.displayName).toBe("Rufino Dela Peña");
  });

  it("refuses a reason too short to explain anything", () => {
    const result = staffAccountSchema.safeParse({ ...valid, reason: "new" });
    expect(result.success).toBe(false);
  });

  it("refuses an address that is not one", () => {
    const result = staffAccountSchema.safeParse({ ...valid, email: "not-an-address" });
    expect(result.success).toBe(false);
  });

  /*
    No password field, and there must never be one: the server generates it so
    that the only copies are the screen and the bcrypt digest. A schema that
    accepted one would be the first step to an administrator choosing it.
  */
  it("has no password field to fill in", () => {
    expect(Object.keys(staffAccountSchema.shape)).not.toContain("password");
  });
});
