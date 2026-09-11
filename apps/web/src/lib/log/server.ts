import "server-only";

/**
 * Keep a server-side failure that the person on the screen is not shown.
 *
 * The other half of `lib/auth/refusals.ts`: the screen gets a plain sentence,
 * and this keeps what an operator needs to find out why — the service's code,
 * status and message. Deliberately NOT the input: an email address or a
 * password attempt has no business in a log.
 */
export function logServerError(
  where: string,
  error:
    { code?: string | null; status?: number | null; message?: string | null } | null | undefined,
): void {
  console.error(`[identipet] ${where} failed`, {
    code: error?.code ?? null,
    status: error?.status ?? null,
    message: error?.message ?? null,
  });
}
