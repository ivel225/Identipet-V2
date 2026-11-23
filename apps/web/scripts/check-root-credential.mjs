/**
 * Keep the service-role client to explicitly approved operations.
 *
 * `createAdminClient()` returns a client that bypasses every policy in
 * migration 004. That is what it is for — Supabase Auth owns `auth.users` and
 * no application role may write it, so creating a staff member's credential
 * has no version that Row Level Security could carry.
 *
 * The danger is not that call. It is the next one. A client that ignores RLS
 * is the shortest route past any refusal, so "just read it with the admin
 * client" fixes a policy problem in a way that leaves no failing test and no
 * visible symptom — the screen works, and the layer the pilot's privacy rests
 * on has quietly stopped applying to that path.
 *
 * That is not hypothetical here. `createStaffAccount` needs BOTH clients in
 * one function: the admin client for the `auth.users` row, and the caller's
 * own client for the `public.profiles` row, so `profiles_admin_insert` decides
 * whether this person may create staff. Swapping the second for the first is a
 * one-word edit, it makes the feature work identically for an administrator,
 * and every test still passes — the end-to-end suite runs on fixtures, which
 * has no policies at all, and the policy matrix would go on proving that the
 * policy works while the application no longer consulted it.
 *
 * So two rules:
 *
 *   1. Every call site is listed below, with a reason. A new one fails until
 *      somebody writes down why it needs a root credential.
 *   2. An admin client may only use Auth administration or publish sanitized
 *      bytes to the fixed pet photo bucket. All other table, RPC and storage
 *      access through it is the RLS bypass this exists to catch.
 *
 *   node scripts/check-root-credential.mjs
 *   node scripts/check-root-credential.mjs --self-test
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(root, "src");

/** The module that mints the credential. Not itself a call site. */
const FACTORY = "src/lib/supabase/admin.ts";
const PHOTO_PUBLISHER = "src/lib/photos/store.supabase.ts";
const PHOTO_UPLOAD = /^\.storage\s*\.from\s*\(\s*["']pet-photos["']\s*\)\s*\.upload\s*\(/;

/**
 * Where a root credential is permitted, and why.
 *
 * Each entry is a promise that somebody looked at this and decided RLS could
 * not do the job. "It needed to see all the rows" is not one of those reasons:
 * if a signed-in user cannot read something they should be able to read, the
 * fix is a policy.
 */
const ALLOWED_CALL_SITES = new Map([
  [
    "src/lib/data/writes.supabase.ts",
    "creates and updates auth.users rows for staff accounts — the auth schema " +
      "belongs to Supabase Auth and the policy matrix proves no application " +
      "role may write it",
  ],
  [PHOTO_PUBLISHER, "only the server can publish bytes after photo sanitization"],
]);

/**
 * Uses that mean the client is reaching past RLS rather than into Auth.
 *
 * `.auth.admin.` is the legitimate surface. Everything below is table, RPC or
 * object access, which has policies precisely so that it is refused sometimes.
 */
const FORBIDDEN_USES = [
  { source: "\\.from\\s*\\(", what: "table access (.from)" },
  { source: "\\.rpc\\s*\\(", what: "an RPC call (.rpc)" },
  { source: "\\.storage\\b", what: "object storage (.storage)" },
];

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Find what each `createAdminClient()` result was named, then look for a
 * forbidden use of that name.
 *
 * Scans the SOURCE TEXT rather than line by line, and that is not a style
 * choice. The first version of this matched an identifier and a member access
 * on one line, so the regression it exists for —
 *
 *     const { data } = await admin
 *       .from("profiles")
 *
 * — sailed straight past it, because Prettier had put the `.from(` on the next
 * line. The check reported success on code that bypassed every policy. It is
 * the exact failure this codebase keeps finding: a guard that cannot fail
 * looks identical to one that never had to.
 *
 * Deliberately still a scan rather than a parse. The rule is "this identifier
 * must not be used this way", which does not need a syntax tree, and a check
 * nobody can read is a check nobody maintains — but it must at least see
 * across the line break that formatting will inevitably introduce.
 */
function inspect(source, path) {
  const calls = [];
  const misuses = [];

  const assignment = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*createAdminClient\s*\(/g;

  const sites = [];
  for (const m of source.matchAll(assignment)) {
    sites.push({ index: m.index, name: m[1] });
  }

  const lineOf = (index) => source.slice(0, index).split("\n").length;

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    calls.push({ line: lineOf(site.index), name: site.name });

    // Up to the next call site, so two functions in one file do not bleed.
    const end = i + 1 < sites.length ? sites[i + 1].index : source.length;
    const scope = source.slice(site.index, end);

    for (const use of FORBIDDEN_USES) {
      /*
        `\s*` spans newlines, which is the whole point. The identifier is
        escaped into the pattern because it comes from the source, not from
        this file.
      */
      const forbidden = new RegExp(`\\b${site.name}\\s*${use.source}`, "g");

      for (const hit of scope.matchAll(forbidden)) {
        if (
          path === PHOTO_PUBLISHER &&
          use.what === "object storage (.storage)" &&
          PHOTO_UPLOAD.test(scope.slice(hit.index + site.name.length).trimStart())
        ) {
          continue;
        }
        misuses.push({
          line: lineOf(site.index + hit.index),
          name: site.name,
          what: use.what,
        });
      }
    }
  }

  return { calls, misuses };
}

if (process.argv.includes("--self-test")) {
  const cases = [
    {
      name: "flags table access through an admin client",
      source: `const admin = createAdminClient();\nawait admin.from("profiles").insert({});`,
      expect: (r) => r.misuses.length === 1,
    },
    {
      /*
        The shape that defeated the first version of this check. Prettier puts
        a chained call on its own line as soon as the statement is long enough,
        which is always, so a same-line-only rule is a rule that never fires on
        real formatted code.
      */
      name: "flags table access when the formatter split it across lines",
      source: `const admin = createAdminClient();\nconst { data } = await admin\n  .from("profiles")\n  .insert({});`,
      expect: (r) => r.misuses.length === 1,
    },
    {
      name: "flags an RPC call through an admin client",
      source: `const admin = createAdminClient();\nawait admin.rpc("resolve_scan", {});`,
      expect: (r) => r.misuses.length === 1,
    },
    {
      name: "flags storage access through an admin client",
      path: PHOTO_PUBLISHER,
      source: `const admin = createAdminClient();\nawait admin.storage.from("pet-photos").remove([]);`,
      expect: (r) => r.misuses.length === 1,
    },
    {
      name: "permits the publisher's single fixed-bucket upload",
      path: PHOTO_PUBLISHER,
      source:
        'const admin = createAdminClient(); await admin.storage.from("pet-photos").upload(id, bytes);',
      expect: (r) => r.misuses.length === 0,
    },
    {
      name: "flags the photo publisher using another bucket",
      path: PHOTO_PUBLISHER,
      source:
        'const admin = createAdminClient(); await admin.storage.from("other").upload(id, bytes);',
      expect: (r) => r.misuses.length === 1,
    },
    {
      name: "flags another module publishing pet photos",
      source:
        'const admin = createAdminClient(); await admin.storage.from("pet-photos").upload(id, bytes);',
      expect: (r) => r.misuses.length === 1,
    },
    {
      name: "leaves auth.admin alone, which is what the client is for",
      source: `const admin = createAdminClient();\nawait admin.auth.admin.createUser({});`,
      expect: (r) => r.calls.length === 1 && r.misuses.length === 0,
    },
    {
      name: "does not blame the admin client for another client's table access",
      source: `const admin = createAdminClient();\nconst supabase = await createClient();\nawait supabase.from("profiles").insert({});`,
      expect: (r) => r.misuses.length === 0,
    },
    {
      name: "sees a call site at all",
      source: `const admin = createAdminClient();`,
      expect: (r) => r.calls.length === 1,
    },
  ];

  let bad = 0;
  for (const c of cases) {
    const ok = c.expect(inspect(c.source, c.path));
    if (!ok) bad++;
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${c.name}`);
  }

  if (bad) {
    console.error(`\n${bad} self-test failure(s).`);
    process.exit(1);
  }

  console.log("\nEvery rule fires when it should, and stays quiet when it should not.");
  process.exit(0);
}

const problems = [];
let callSites = 0;

for (const file of sourceFiles(SRC)) {
  const rel = relative(root, file).replace(/\\/g, "/");
  if (rel === FACTORY) continue;

  const source = readFileSync(file, "utf8");
  if (!source.includes("createAdminClient")) continue;

  const { calls, misuses } = inspect(source, rel);
  callSites += calls.length;

  if (calls.length > 0 && !ALLOWED_CALL_SITES.has(rel)) {
    problems.push(
      `${rel}: calls createAdminClient() and is not in ALLOWED_CALL_SITES.\n` +
        `    A root credential defeats every policy. Add an entry saying why RLS\n` +
        `    cannot do this job — and if the answer is "it needs to see all the\n` +
        `    rows", the fix is a policy, not this client.`,
    );
  }

  for (const m of misuses) {
    problems.push(
      `${rel}:${m.line}: "${m.name}" is an admin client used for ${m.what}.\n` +
        `    That bypasses Row Level Security. Use the request's own client\n` +
        `    (createClient) so the policies decide, and let it be refused.`,
    );
  }
}

/*
  A check that finds nothing because it is looking in the wrong place reads
  exactly like a check that passed. The factory exists, so at least one call
  site must.
*/
if (callSites === 0) {
  console.error(
    "No createAdminClient() call sites found at all. Either the path is wrong\n" +
      "and this check proves nothing, or the factory is now unused and should be\n" +
      "deleted rather than left as a loaded gun.",
  );
  process.exit(1);
}

console.log(
  `Checked ${callSites} root-credential call site(s) across ${ALLOWED_CALL_SITES.size} allowed module(s).`,
);

if (problems.length) {
  console.error("\nRoot-credential problems:\n");
  for (const p of problems) console.error(`  ${p}\n`);
  process.exit(1);
}

console.log(
  "\nThe service-role client is limited to Auth administration and sanitized photo publication.",
);
