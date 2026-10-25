/**
 * What a person is told when the auth service refuses — never its own words.
 *
 * Supabase Auth and PostgreSQL phrase their errors for developers: they name
 * tables, constraints, codes and service internals, and they can change in any
 * release. Shown on a screen, that is a leak of how the system is built and a
 * sentence a clerk cannot act on. So the refusals somebody CAN act on are named
 * here, keyed on the error code the service commits to (the message test is a
 * fallback for a client that surfaces no code), and everything else gets a
 * plain sentence. The detail goes to the server log instead — see
 * `logServerError`.
 *
 * Both codes were checked against the running auth service, not guessed:
 *
 *   POST /auth/v1/admin/users  {"email": <one already registered>}
 *     -> 422 {"error_code":"email_exists", ...}
 *   PUT /auth/v1/user  {"password": <the current one>}
 *     -> 422 {"error_code":"same_password", ...}
 */

interface AuthRefusal {
  code?: string | null;
  message?: string | null;
}

export function accountCreationRefusal(error: AuthRefusal | null | undefined): string {
  const duplicate =
    error?.code === "email_exists" ||
    /already (been )?registered|already exists/i.test(error?.message ?? "");
  return duplicate
    ? "An account already exists for that email address."
    : "That account could not be created. Try again.";
}

export const PASSWORD_RESET_REFUSAL = "That password could not be reset. Try again.";

export function passwordChangeRefusal(error: AuthRefusal | null | undefined): string {
  if (
    error?.code === "same_password" ||
    /same.*password|should be different/i.test(error?.message ?? "")
  ) {
    return "That is already your password. Choose a different one.";
  }
  if (error?.code === "weak_password") {
    return "That password is too weak. Choose a longer one.";
  }
  // "Secure password change" asks for a recent sign-in before a change.
  if (error?.code === "reauthentication_needed") {
    return "For your security, sign out and sign in again, then change your password.";
  }
  return "That password could not be set. Try again.";
}
