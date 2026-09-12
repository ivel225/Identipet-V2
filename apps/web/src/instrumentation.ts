import { preflight } from "@/lib/deploy/preflight";

/**
 * Runs once, when a server instance starts, before it handles any request.
 *
 * The only thing in it is the deployment preflight: a production server that
 * is pointed at the wrong backend, or carrying a secret in a public variable,
 * refuses to start rather than serving pages that look right.
 *
 * `register` is awaited by Next before the server accepts traffic, which is
 * what makes this a gate rather than a log line. Throwing here stops the
 * process; see `lib/deploy/preflight.ts` for why that is the intended
 * behaviour and why the same check cannot live at module scope.
 */
export async function register() {
  /*
    The Edge runtime has no environment to check and cannot read the server's
    variables anyway. The Node.js server is the one that talks to the database.
  */
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  preflight();
}
