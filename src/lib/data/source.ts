/**
 * Which backend the app is reading from.
 *
 * Flip this to "supabase" in Chunk 10, when the local stack is running and the
 * real Supabase session replaces the development one. It lives in its own
 * module so both the repository and the session layer can read it without an
 * import cycle.
 */
export type DataSource = "fixtures" | "supabase";

export const DATA_SOURCE: DataSource = "fixtures";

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
 */
export const DEV_SESSION_ENABLED: boolean = DATA_SOURCE === "fixtures";
