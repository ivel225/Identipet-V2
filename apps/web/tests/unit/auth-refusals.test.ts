import { describe, expect, it } from "vitest";
import {
  accountCreationRefusal,
  PASSWORD_RESET_REFUSAL,
  passwordChangeRefusal,
} from "@/lib/auth/refusals";

/**
 * Security checklist: don't leak internals.
 *
 * These are the sentences the user, password-reset and change-password
 * screens show when the auth service refuses. The two refusals somebody can
 * act on are named; anything else must come out as a plain sentence, never
 * the service's or the database's own words.
 */
const INTERNAL = {
  code: "unexpected_failure",
  message: 'Database error saving new user: duplicate key value violates "profiles_pkey"',
};

describe("auth refusals", () => {
  it("names an email that already has an account, by code or by message", () => {
    expect(accountCreationRefusal({ code: "email_exists" })).toBe(
      "An account already exists for that email address.",
    );
    expect(
      accountCreationRefusal({
        message: "A user with this email address has already been registered",
      }),
    ).toBe("An account already exists for that email address.");
  });

  it("names a password that is already the current one", () => {
    expect(passwordChangeRefusal({ code: "same_password" })).toBe(
      "That is already your password. Choose a different one.",
    );
    expect(passwordChangeRefusal({ code: "weak_password" })).toBe(
      "That password is too weak. Choose a longer one.",
    );
  });

  it.each([
    ["account creation", accountCreationRefusal(INTERNAL)],
    ["password change", passwordChangeRefusal(INTERNAL)],
    ["password reset", PASSWORD_RESET_REFUSAL],
    ["account creation, no error at all", accountCreationRefusal(null)],
  ])("%s never repeats what the service said", (_name, sentence) => {
    expect(sentence).not.toMatch(/database|duplicate key|profiles_pkey|unexpected_failure/i);
    expect(sentence).toMatch(/Try again\.$/);
  });
});
