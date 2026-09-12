import "server-only";

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Keep a server-side failure that the person on the screen is not shown.
 *
 * The other half of `lib/auth/refusals.ts`: the screen gets a plain sentence,
 * and this keeps what an operator needs to find out why — the service's code,
 * status and message. Deliberately NOT the input: an email address or a
 * password attempt has no business in a log.
 *
 * ## Why this writes a file as well as the console
 *
 * The console is where this went and only where it went, which made it a log
 * nobody can read. A failure a clerk hits at a barangay hall on Tuesday is
 * gone by Wednesday: `next dev` scrolls, `next start` writes to whatever
 * terminal somebody happened to launch it from, and a restart takes the lot.
 * "It broke yesterday afternoon" is then unanswerable, and the audit trail
 * cannot help — it records what the register DID, not what failed to happen.
 *
 * ## Why a file rather than a table
 *
 * The failure being logged is, more often than any other, "the database could
 * not be reached". A sink that needs the database is not a sink. A file also
 * survives `supabase db reset`, which this project does routinely and which
 * would take a log table with it.
 *
 * It is not an audit log and must never be used as one: audit entries are
 * written inside the transaction they describe, are append-only in the
 * database, and are what an auditor reads. This is an operator's diagnostic.
 */

/** One line per failure, so a partial write loses one entry rather than the file. */
const FILE = "server-errors.jsonl";

/**
 * Rotate at 5 MB, keeping one previous file.
 *
 * A pilot laptop must not run out of disk because an endpoint started failing
 * in a loop overnight, and a log that grew without bound would do exactly
 * that. One previous file is enough to cover a restart that happens mid-day.
 */
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Where the log lives. Overridable, which is what the unit test uses so it
 * never writes into the working tree.
 */
export function serverErrorLogPath(): string {
  return join(process.env.IDENTIPET_LOG_DIR ?? join(process.cwd(), ".logs"), FILE);
}

function rotateIfLarge(path: string): void {
  try {
    if (statSync(path).size < MAX_BYTES) return;
    renameSync(path, `${path}.1`);
  } catch {
    // No file yet, or a rename somebody else won. Either way there is nothing
    // to rotate and the append below will create what it needs.
  }
}

export function logServerError(
  where: string,
  error:
    { code?: string | null; status?: number | null; message?: string | null } | null | undefined,
): void {
  const entry = {
    at: new Date().toISOString(),
    where,
    code: error?.code ?? null,
    status: error?.status ?? null,
    message: error?.message ?? null,
  };

  console.error(`[identipet] ${where} failed`, {
    code: entry.code,
    status: entry.status,
    message: entry.message,
  });

  /*
    Everything below is best-effort and silent on failure.

    A read-only disk, a full one, or a directory somebody removed must not turn
    a handled error into an unhandled one — the request this is reporting on has
    already failed, and failing it a second time on the way to writing that down
    would replace a plain message to the user with a stack trace. The console
    line above has already happened, so nothing is lost that was not already
    going to be lost.
  */
  try {
    const path = serverErrorLogPath();
    mkdirSync(dirname(path), { recursive: true });
    rotateIfLarge(path);
    appendFileSync(path, `${JSON.stringify(entry)}\n`, "utf8");
  } catch {
    // Deliberately empty. See above.
  }
}
