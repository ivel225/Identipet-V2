/**
 * Which backend the app is reading from.
 *
 * It lives in its own module so both the repository and the session layer can
 * read it without an import cycle.
 */
export type DataSource = "fixtures" | "supabase";

/**
 * Read from the environment, defaulting to fixtures.
 *
 * This used to be a hard-coded constant, which meant switching backends was a
 * source edit — and a source edit is something you can forget to undo before
 * committing. As a variable it is per-environment: the E2E suite and everyday
 * development stay on deterministic fixtures, and a machine with the local
 * Supabase stack running opts in explicitly.
 *
 * Defaulting to "fixtures" rather than to "supabase" is the safe direction. An
 * unset variable, a typo, or a shell that did not load `.env.local` all fall
 * back to the backend that cannot lose anybody's data, and the interface says
 * so on every page.
 *
 * Deliberately NOT prefixed `NEXT_PUBLIC_`. Every consumer is server-side —
 * the repository, the session layer, the proxy and two route handlers — and a
 * public variable would ship the choice to the browser for no reason.
 */
function readDataSource(): DataSource {
  const raw = process.env.IDENTIPET_DATA_SOURCE?.trim().toLowerCase();
  if (raw === "supabase") return "supabase";

  /*
    Anything unrecognised is fixtures, but say so once at startup. Silently
    ignoring `IDENTIPET_DATA_SOURCE=supbase` would present a fixture-backed app
    to someone who believes they are looking at their database, which is a far
    worse outcome than the typo itself.
  */
  if (raw !== undefined && raw !== "" && raw !== "fixtures") {
    console.warn(
      `[identipet] IDENTIPET_DATA_SOURCE="${raw}" is not a known backend. ` +
        `Falling back to fixtures. Valid values: fixtures, supabase.`,
    );
  }
  return "fixtures";
}

export const DATA_SOURCE: DataSource = readDataSource();

/**
 * Whether the local development session is permitted.
 *
 * Tied to the data source rather than to NODE_ENV, deliberately.
 *
 * NODE_ENV was the wrong condition: it made the app unusable in a production
 * *build* even when that build was running locally against fixtures, which is
 * exactly what the E2E suite does. Worse, it framed the risk incorrectly. The
 * danger of a fake session is not "a production build exists" — it is "a fake
 * session is standing in front of real records".
 *
 * Binding it to `DATA_SOURCE === "fixtures"` states that directly: the moment
 * a real database is attached, the development session stops working
 * everywhere, in every build, with no environment variable able to revive it.
 * There is no flag to forget to unset.
 *
 * The consequence is intentional and worth stating plainly: setting
 * IDENTIPET_DATA_SOURCE=supabase turns off the role switcher and the fake
 * session with it. Supabase mode requires a real sign-in, because a real
 * database requires a real `auth.uid()` for any policy to mean anything.
 */
export const DEV_SESSION_ENABLED: boolean = DATA_SOURCE === "fixtures";
