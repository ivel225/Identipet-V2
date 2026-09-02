/**
 * Scan every byte the browser is allowed to download, for secrets.
 *
 * The brief's constraint is absolute: "Never put a service-role key or secret
 * in NEXT_PUBLIC variables or the client bundle." There was already an E2E
 * test for it, and it proved less than it read.
 *
 * It loaded `/`, collected the .js responses that page happened to fetch, and
 * asserted three variable NAMES were absent. Three holes in that:
 *
 *   1. Next code-splits per route. A secret compiled into the chunk for /map
 *      or /reports is never requested by `/`, so it was never in the haystack.
 *      The test passed by not looking.
 *
 *   2. It checked names, not values. A key assigned to an innocuously-named
 *      constant contains no occurrence of "SUPABASE_SERVICE_ROLE_KEY" and
 *      leaks in full. The name check catches a careless reference; it cannot
 *      catch the leak itself.
 *
 *   3. It scanned what a running server chose to serve, rather than the build
 *      output itself. The authoritative artefact is on disk.
 *
 * This walks `.next/static` — every emitted client asset, whichever route
 * loads it — and looks for names, for the VALUES of any secret-shaped variable
 * present in the environment, and for the shapes secrets have regardless of
 * what they are called.
 *
 * Usage:
 *   node scripts/check-bundle-secrets.mjs --self-test   # prove each rule fires
 *   node scripts/check-bundle-secrets.mjs               # scan the real build
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dirname, "..");
const BUILD = join(root, ".next", "static");

/*
  Assets a browser can execute or read. Source maps are included deliberately:
  a map embeds the original sources, so a secret stripped out of a minified
  chunk can still be sitting in the .map file next to it.
*/
const SCANNED = /\.(js|mjs|css|json|map)$/;

/**
 * Environment variable names that must never appear in client output.
 *
 * The NEXT_PUBLIC_ rule is the inverse of the others: those names are supposed
 * to reach the browser, which is exactly why one holding a secret is
 * dangerous. A variable both prefixed NEXT_PUBLIC_ and named like a credential
 * is the specific mistake the brief calls out.
 */
const FORBIDDEN_NAMES = [
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_DB_URL",
  "SUPABASE_DB_PASSWORD",
  "service_role",
];

/** Secret SHAPES. These fire on the value, whatever the variable is called. */
const SHAPES = [
  {
    name: "a JWT whose payload claims the service_role",
    /*
      A Supabase service key is a JWT: three base64url segments. The middle
      segment decodes to JSON containing a "role" claim. Decoding the payload
      rather than searching for the literal text means the key is caught even
      when nothing in the file spells "service_role" in plain characters —
      which is precisely the case a name search misses.
    */
    test: (text) => {
      const jwt = /\beyJ[A-Za-z0-9_-]{8,}\.([A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}\b/g;
      for (const match of text.matchAll(jwt)) {
        let payload;
        try {
          payload = Buffer.from(match[1], "base64url").toString("utf8");
        } catch {
          continue;
        }
        if (/"role"\s*:\s*"service_role"/.test(payload)) return match[0].slice(0, 24) + "...";
      }
      return null;
    },
  },
  {
    name: "a Postgres connection string carrying a password",
    test: (text) => {
      const m = text.match(/postgres(?:ql)?:\/\/[^\s"'`]*:[^\s"'`@]+@[^\s"'`]+/);
      return m ? m[0].replace(/:[^:@]+@/, ":***@").slice(0, 60) : null;
    },
  },
  {
    name: "a Supabase secret key",
    /*
      Supabase's newer non-JWT keys. `sb_secret_` is server-only by definition.
      `sb_publishable_` is meant to ship and is deliberately not matched.
    */
    test: (text) => {
      const m = text.match(/\bsb_secret_[A-Za-z0-9_-]{10,}/);
      return m ? m[0].slice(0, 20) + "..." : null;
    },
  },
];

/**
 * The VALUES of secrets in the current environment.
 *
 * This catches the leak the name rules cannot: a real key inlined by the
 * bundler because someone assigned it to a NEXT_PUBLIC_ variable. It is only
 * meaningful when the build ran with those variables set, which is reported
 * honestly below — a run on a machine with an empty environment must not look
 * like a clean bill of health it did not earn.
 */
function secretValuesInEnvironment() {
  const looksSecret = /(SERVICE_ROLE|SECRET|PASSWORD|PRIVATE_KEY|DB_URL|_TOKEN)/i;
  return Object.entries(process.env)
    .filter(([name, value]) => {
      if (name.startsWith("NEXT_PUBLIC_")) return false; // its value is meant to ship
      if (!looksSecret.test(name)) return false;
      // Short values collide with minified identifiers and would produce
      // findings that are noise rather than leaks.
      return typeof value === "string" && value.length >= 12;
    })
    .map(([name, value]) => ({ name, value }));
}

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (SCANNED.test(entry)) out.push(full);
  }
  return out;
}

function scan(text, envSecrets) {
  const findings = [];

  for (const name of FORBIDDEN_NAMES) {
    if (text.includes(name)) findings.push(`references ${name}`);
  }
  for (const shape of SHAPES) {
    const hit = shape.test(text);
    if (hit) findings.push(`contains ${shape.name}: ${hit}`);
  }
  for (const { name, value } of envSecrets) {
    if (text.includes(value)) findings.push(`contains the VALUE of $${name}`);
  }

  return findings;
}

if (process.argv.includes("--self-test")) {
  // A check that cannot fail is the thing this file exists to prevent, so
  // every rule is shown firing and shown staying quiet.
  const jwt = (claims) =>
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." +
    Buffer.from(JSON.stringify(claims)).toString("base64url") +
    ".c2lnbmF0dXJlSGVyZQ";

  const serviceKey = jwt({ role: "service_role", iss: "supabase" });
  const anonKey = jwt({ role: "anon", iss: "supabase" });

  const env = [{ name: "SUPABASE_SERVICE_ROLE_KEY", value: "s3cret-value-not-short" }];

  const cases = [
    {
      name: "flags a forbidden variable name",
      text: "process.env.SUPABASE_SERVICE_ROLE_KEY",
      expect: true,
    },
    {
      name: "flags a service_role JWT even when nothing spells it out",
      text: `const k=${JSON.stringify(serviceKey)}`,
      expect: true,
    },
    {
      name: "leaves an anon JWT alone, since that one is meant to ship",
      text: `const k=${JSON.stringify(anonKey)}`,
      expect: false,
    },
    {
      name: "flags a Postgres URL carrying a password",
      text: 'const u="postgresql://postgres:hunter2@db.local:5432/postgres"',
      expect: true,
    },
    {
      name: "flags an sb_secret_ key",
      text: 'const k="sb_secret_AbCdEf012345678"',
      expect: true,
    },
    {
      name: "leaves an sb_publishable_ key alone",
      text: 'const k="sb_publishable_AbCdEf012345678"',
      expect: false,
    },
    {
      name: "flags a secret VALUE inlined under an innocent name",
      text: 'const apiBase="s3cret-value-not-short"',
      expect: true,
    },
    {
      name: "stays quiet on ordinary minified code",
      text: 'const a=1,b="verified";',
      expect: false,
    },
  ];

  let failures = 0;
  for (const c of cases) {
    const got = scan(c.text, env).length > 0;
    const ok = got === c.expect;
    if (!ok) failures += 1;
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${c.name}`);
  }

  console.log(
    failures === 0
      ? "\nEvery rule fires when it should, and stays quiet when it should not."
      : `\n${failures} self-test failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

let files;
try {
  files = walk(BUILD);
} catch {
  console.error(
    `No build output at ${relative(root, BUILD)}.\n` +
      "This scans what the browser is actually served, so it needs a build first:\n" +
      "  pnpm build",
  );
  process.exit(1);
}

const envSecrets = secretValuesInEnvironment();
const problems = [];

for (const file of files) {
  const findings = scan(readFileSync(file, "utf8"), envSecrets);
  for (const finding of findings) problems.push(`${relative(root, file)} ${finding}`);
}

console.log(`Scanned ${files.length} client asset(s) in ${relative(root, BUILD)}.`);
console.log(
  envSecrets.length > 0
    ? `Also matched against the value of ${envSecrets.length} secret variable(s) in this environment.`
    : "No secret-shaped variables in this environment, so VALUE matching proved nothing here. " +
        "The name and shape rules still applied.",
);

if (problems.length > 0) {
  console.error(`\n${problems.length} secret(s) reachable from the browser:\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log("\nNo secret name, secret shape, or known secret value in browser-delivered output.");
