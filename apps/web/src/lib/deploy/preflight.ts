import { DATA_SOURCE, DEV_SESSION_ENABLED } from "@/lib/data/source";

/**
 * What must be true before this server accepts a single request in production.
 *
 * Everything here is checked at STARTUP and refuses to boot, rather than being
 * checked per request or written down in a checklist. A deployment that is
 * wrong in one of these ways does not announce itself: it serves pages, it
 * looks finished, and the fault is discovered by somebody trusting what they
 * read on a screen.
 *
 * ## Why a crash rather than a warning
 *
 * Because the failures below are all silent-but-serious. A log line saying
 * "serving fixture data" scrolls past an operator once and is never seen
 * again; a server that will not start is noticed in the first minute, by the
 * person who has the context to fix it and has not yet told anybody the system
 * is live.
 *
 * ## Why this is not in `source.ts`
 *
 * `next build` evaluates these modules, and a build machine legitimately has
 * no database credentials — throwing there would make the application
 * impossible to build rather than impossible to misdeploy. `register()` in
 * `instrumentation.ts` runs when a SERVER starts, which is the moment the
 * question actually matters.
 */

export interface PreflightEnvironment {
  nodeEnv: string | undefined;
  isE2e: boolean;
  dataSource: string;
  devSessionEnabled: boolean;
  supabaseUrl: string | undefined;
  serviceRoleKey: string | undefined;
  publicVariables: Record<string, string | undefined>;
}

/**
 * The faults worth refusing to start over, as sentences an operator can act on.
 *
 * Returns them all rather than throwing on the first, so somebody fixing a
 * deployment learns everything wrong with it in one attempt instead of one
 * restart per mistake.
 */
export function preflightFailures(env: PreflightEnvironment): string[] {
  // Only production deployments are held to this. A developer running a
  // production build locally is not deploying anything.
  if (env.nodeEnv !== "production") return [];

  const failures: string[] = [];

  /*
    The E2E harness is an exception, and only in the shape it actually takes.

    It serves the shipping bundle against IN-MEMORY FIXTURES, so `IDENTIPET_E2E`
    with a fixtures backend is a test run and none of the checks below apply.
    The same flag with a REAL database is not a test run — it is a production
    server with the development role switcher reopened, which is the most
    dangerous state this application has.

    Written this way round deliberately. The first draft of this function
    returned early on `isE2e` alone, which made one environment variable a
    master key that silently disabled every check underneath it.
  */
  if (env.isE2e) {
    if (env.dataSource === "supabase") {
      return [
        "IDENTIPET_E2E=1 is set against the real database. That flag reopens the development " +
          "role switcher inside a production build; it belongs only to the test harness, which " +
          "runs on fixtures.",
      ];
    }

    return [];
  }

  /*
    The misconfiguration this exists for.

    `IDENTIPET_DATA_SOURCE` defaults to fixtures — the right default for a
    laptop, and a trap for a deployment, because a server that forgets it
    starts cleanly and serves a register of invented households. Staff would
    be reading seeded names and addresses and believing them, and no page says
    otherwise loudly enough to survive a busy morning.
  */
  if (env.dataSource !== "supabase") {
    failures.push(
      "IDENTIPET_DATA_SOURCE is not 'supabase'. A production server must read the real " +
        "database; on fixtures it would serve invented households as though they were the register.",
    );
  }

  /*
    The development session must be off. It is already tied to fixtures AND to
    a non-production build, so this is belt and braces — and it is the check
    §12.2 item 6 asks for, made a startup condition rather than a test that
    passes on somebody's laptop.
  */
  if (env.devSessionEnabled) {
    failures.push(
      "The development session is enabled. It grants a role to whoever sends a header and must " +
        "never be reachable in production.",
    );
  }

  if (!env.supabaseUrl) {
    failures.push("NEXT_PUBLIC_SUPABASE_URL is unset, so there is no database to read.");
  }

  /*
    Checklist §12.4 item 13. Without it every write that runs as the service
    role fails at the moment somebody tries to use it, which is a worse time to
    find out than startup.
  */
  if (!env.serviceRoleKey) {
    failures.push(
      "SUPABASE_SERVICE_ROLE_KEY is unset. The writes that must bypass RLS — audited " +
        "corrections, staff account creation — cannot run without it.",
    );
  }

  /*
    And the rule the whole brief turns on: no secret may be public. This
    catches the specific way it happens, which is not a typo but a habit —
    somebody prefixes a variable with NEXT_PUBLIC_ to make it reachable from a
    component, and ships the key to every browser.

    `check:bundle` looks at the built bundle; this looks at the environment the
    server was started with, so a variable introduced after the last build is
    still caught.
  */
  for (const [name, value] of Object.entries(env.publicVariables)) {
    if (!value) continue;

    const looksSecret =
      /secret|service[_-]?role|private[_-]?key|password|_sk_|^sk-/i.test(name) ||
      // A Supabase service-role JWT carries its own role claim in the payload.
      (value.startsWith("eyJ") && decodeRole(value) === "service_role");

    if (looksSecret) {
      failures.push(
        `${name} is a NEXT_PUBLIC_ variable that looks like a secret. Every NEXT_PUBLIC_ value is ` +
          "compiled into the JavaScript every visitor downloads.",
      );
    }
  }

  return failures;
}

/** The `role` claim of a JWT, without verifying it — shape is all that matters. */
function decodeRole(token: string): string | null {
  try {
    const [, payload] = token.split(".");
    if (!payload) return null;

    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      role?: unknown;
    };
    return typeof json.role === "string" ? json.role : null;
  } catch {
    return null;
  }
}

/** The running process's own answer to the questions above. */
export function currentEnvironment(): PreflightEnvironment {
  const publicVariables: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.startsWith("NEXT_PUBLIC_")) publicVariables[name] = value;
  }

  return {
    nodeEnv: process.env.NODE_ENV,
    isE2e: process.env.IDENTIPET_E2E === "1",
    dataSource: DATA_SOURCE,
    devSessionEnabled: DEV_SESSION_ENABLED,
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    publicVariables,
  };
}

/**
 * Run the checks, and stop the server if any fail.
 *
 * The message names every fault and the file that explains it, because the
 * person reading it at seven in the morning is not necessarily the person who
 * wrote any of this.
 */
export function preflight(env: PreflightEnvironment = currentEnvironment()): void {
  const failures = preflightFailures(env);
  if (failures.length === 0) return;

  const message = [
    "IdentiPet refused to start. This deployment is not safe to serve:",
    "",
    ...failures.map((failure) => `  • ${failure}`),
    "",
    "See HANDOFF.md §12 (deployment checklist). Fix the environment and start again.",
  ].join("\n");

  throw new Error(message);
}
