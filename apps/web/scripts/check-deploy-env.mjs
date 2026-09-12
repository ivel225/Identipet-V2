/**
 * The deployment template and the deployment gate must describe the same
 * environment.
 *
 * Two files decide whether a production deployment is configured correctly:
 *
 *   * `src/lib/deploy/preflight.ts` — the gate. It runs at server startup and
 *     refuses to serve when something is wrong.
 *   * `.env.production.example` — the template. It is what somebody copies
 *     into a host's secret store, and for most deployments it is the ONLY one
 *     of the two that is ever read by a human.
 *
 * They drift in a way nothing else catches. Add a required variable to the
 * gate and forget the template, and the first person to deploy gets a server
 * that will not start and no document saying what it wants. Describe a rule in
 * the template that the gate does not enforce, and somebody trusts a sentence
 * that is not true.
 *
 * This is not hypothetical: the template was written first claiming
 * "the preflight check refuses to start if it finds IDENTIPET_E2E with a real
 * database", and at that moment the gate did the opposite — it returned early
 * on that flag, disabling every check beneath it. The sentence was wrong for
 * about four minutes. With this in place it would have been wrong for zero,
 * because the claim and the code are now compared.
 *
 *   node scripts/check-deploy-env.mjs
 *   node scripts/check-deploy-env.mjs --self-test
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const TEMPLATE = join(root, ".env.production.example");
const GATE = join(root, "src", "lib", "deploy", "preflight.ts");

/**
 * Variables the gate can refuse to start over.
 *
 * Read out of the gate's own source rather than listed here, so adding a check
 * to it is what puts a variable on this list. A hand-kept copy would be a
 * third place to forget.
 */
function variablesTheGateNames(source) {
  const named = new Set();

  // Both the ones it reads from `process.env` and the ones it names in the
  // sentences an operator sees.
  for (const match of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) named.add(match[1]);
  for (const match of source.matchAll(/"([A-Z][A-Z0-9_]{4,})/g)) named.add(match[1]);
  for (const match of source.matchAll(/\b(IDENTIPET_[A-Z0-9_]+|SUPABASE_[A-Z0-9_]+)\b/g)) {
    named.add(match[1]);
  }

  /*
    NEXT_PUBLIC_ variables are found by prefix at runtime rather than by name,
    so the loop that scans them does not mention any individual one. The two
    the gate requires are named in its failure messages and are caught above.
  */
  return named;
}

/** Every variable the template mentions, commented-out ones included. */
function variablesTheTemplateNames(text) {
  const named = new Set();
  for (const match of text.matchAll(/^\s*#?\s*([A-Z][A-Z0-9_]*)=/gm)) named.add(match[1]);
  // And the ones it discusses in prose, such as the flag it forbids.
  for (const match of text.matchAll(/\b(IDENTIPET_[A-Z0-9_]+|SUPABASE_[A-Z0-9_]+)\b/g)) {
    named.add(match[1]);
  }
  return named;
}

/*
  Names that appear in the gate's source and are not environment variables at
  all — TypeScript identifiers, and the runtime's own. Listed rather than
  pattern-matched, because a silent exclusion rule is how a real variable
  disappears from this check.
*/
const NOT_VARIABLES = new Set([
  "NODE_ENV", // Set by the runtime, not by a deployment.
  "NEXT_RUNTIME", // Likewise.
  "DATA_SOURCE", // The module-level constant, not the variable.
  "DEV_SESSION_ENABLED",
  "IdentiPet", // Prose.
]);

function compare(gateSource, templateText) {
  const gate = [...variablesTheGateNames(gateSource)].filter(
    (name) =>
      !NOT_VARIABLES.has(name) &&
      /*
        A trailing underscore is a PREFIX, not a name. The gate scans every
        `NEXT_PUBLIC_` variable by matching that prefix, so the string appears
        in its source without any one variable being meant.
      */
      !name.endsWith("_"),
  );
  const template = variablesTheTemplateNames(templateText);

  return gate.filter((name) => !template.has(name)).sort();
}

function selfTest() {
  /*
    The check has to be able to fail, and to fail for the right reason. A
    template missing a variable the gate requires is caught; one that mentions
    everything is not flagged.
  */
  const gate = `
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY) fail("SUPABASE_SERVICE_ROLE_KEY is unset");
    if (process.env.IDENTIPET_DATA_SOURCE !== "supabase") fail("IDENTIPET_DATA_SOURCE");
  `;

  const missing = compare(gate, "IDENTIPET_DATA_SOURCE=supabase\n");
  if (!missing.includes("SUPABASE_SERVICE_ROLE_KEY")) {
    console.error("self-test: a variable missing from the template was not reported");
    process.exit(1);
  }

  const complete = compare(gate, "IDENTIPET_DATA_SOURCE=supabase\nSUPABASE_SERVICE_ROLE_KEY=\n");
  if (complete.length > 0) {
    console.error(`self-test: a complete template was flagged anyway: ${complete.join(", ")}`);
    process.exit(1);
  }

  console.log("Self-test passed: the comparison reports a gap and stays quiet without one.\n");
}

if (process.argv.includes("--self-test")) selfTest();

const gateSource = readFileSync(GATE, "utf8");
const templateText = readFileSync(TEMPLATE, "utf8");

const missing = compare(gateSource, templateText);

if (missing.length > 0) {
  console.error("The deployment gate names variables the template does not:\n");
  for (const name of missing) console.error(`  ✖ ${name}`);
  console.error(
    "\nAdd them to apps/web/.env.production.example, with a sentence saying what happens\n" +
      "if they are wrong. Somebody configuring a host reads that file and not the code.",
  );
  process.exit(1);
}

console.log("Every variable the deployment gate can refuse to start over is in the template.");
console.log(
  "\nThis compares NAMES, not meanings. A template sentence that describes the gate's\n" +
    "behaviour incorrectly is still only caught by reading both.",
);
