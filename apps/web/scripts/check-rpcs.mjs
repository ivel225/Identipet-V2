import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every RPC the application calls must exist, and be called correctly.
 *
 * ## The gap this closes
 *
 * `supabase.rpc("capture_household_location", { p_longitude, p_latitide })` is
 * valid TypeScript. The name is a string, the arguments are an untyped object,
 * and the mistake surfaces as a PostgREST error at runtime — only when
 * `IDENTIPET_DATA_SOURCE=supabase`, which no test in this repository sets.
 *
 * This project leans on RPCs harder than most, and deliberately: the exact
 * household point is revoked at the column level, so `capture_household_location`
 * and `get_household_location` are the ONLY ways in, and `apply_sync_operation`
 * exists so a ledger row and the record it accounts for land in one
 * transaction. A misspelled parameter on any of them is a security-relevant
 * path that fails in the field rather than in a test.
 *
 * ## Both directions
 *
 * A name passed that the function does not declare, and a REQUIRED parameter
 * the caller omits. The second is the quieter one: PostgREST reports it as "no
 * function matches", which reads like the function is missing rather than like
 * an argument is.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(HERE, "../../../supabase/migrations");
const SRC = join(HERE, "../src");

/* -------------------------------------------------------------------------- */

/**
 * Every `public.*` function the migrations declare, with its parameters.
 *
 * A later `create or replace` wins, which is what PostgreSQL does — so a
 * function redefined in a subsequent migration is checked against its newest
 * signature rather than its first.
 */
export function parseFunctions(sql) {
  const functions = new Map();

  for (const m of sql.matchAll(
    /create(?: or replace)? function public\.(\w+)\s*\(([\s\S]*?)\)\s*\n?returns/gi,
  )) {
    const parameters = [];

    for (const raw of splitParameters(m[2])) {
      const p = raw.trim();
      if (!p) continue;

      const name = /^([a-z_][a-z0-9_]*)\s+/.exec(p);
      if (!name) continue;

      parameters.push({
        name: name[1],
        // A parameter with a default may be omitted by the caller.
        required: !/\bdefault\b/i.test(p),
      });
    }

    functions.set(m[1], parameters);
  }

  return functions;
}

/**
 * Split a parameter list on commas that are not inside brackets.
 *
 * A type can carry its own commas — `numeric(10, 2)` — and splitting naively
 * turns one parameter into two, the second of which has no name and is
 * silently dropped. That would make a missing-argument check quietly weaker
 * exactly where the types are most specific.
 */
function splitParameters(list) {
  const parts = [];
  let depth = 0;
  let current = "";

  for (const c of list) {
    if (c === "(" || c === "[") depth += 1;
    else if (c === ")" || c === "]") depth -= 1;

    if (c === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += c;
    }
  }

  parts.push(current);
  return parts;
}

/** The text between a `{` and its matching `}`, or null if unbalanced. */
function braceBody(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return null;
}

/** Keys of an object literal, ignoring nested ones. */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;

  for (const line of body.split("\n")) {
    if (depth === 0) {
      const k = /^([a-z_][a-z0-9_]*)\s*:/.exec(line.trim());
      if (k) keys.push(k[1]);
    }
    for (const c of line) {
      if (c === "{" || c === "[" || c === "(") depth += 1;
      else if (c === "}" || c === "]" || c === ")") depth -= 1;
    }
  }

  return keys;
}

/** Every `.rpc("name", { ... })` in a file, with the argument names passed. */
export function parseCalls(source) {
  const calls = [];

  for (const m of source.matchAll(/\.rpc\(\s*"(\w+)"\s*(,?)/g)) {
    const name = m[1];

    if (m[2] !== ",") {
      // Called with no arguments at all.
      calls.push({ name, args: [] });
      continue;
    }

    const open = source.indexOf("{", m.index + m[0].length);
    const close = source.indexOf(")", m.index + m[0].length);

    /*
      An argument object, or something else entirely — a variable, a spread.
      Only a literal can be checked, and guessing at the rest would invent
      failures. `{` appearing after the closing paren means this call passed
      no literal.
    */
    if (open === -1 || (close !== -1 && close < open)) {
      calls.push({ name, args: null });
      continue;
    }

    const body = braceBody(source, open);
    calls.push({ name, args: body === null ? null : topLevelKeys(body) });
  }

  return calls;
}

/* -------------------------------------------------------------------------- */

function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

if (process.argv.includes("--self-test")) {
  const declared = parseFunctions(
    "create or replace function public.f(\n  p_a uuid,\n  p_b text default null\n)\nreturns void",
  );

  const cases = [
    ["a function is parsed", declared.has("f")],
    [
      "CREATE FUNCTION without OR REPLACE is parsed",
      parseFunctions("create function public.g() returns jsonb").has("g"),
    ],
    [
      "its parameters are named",
      declared
        .get("f")
        ?.map((p) => p.name)
        .join(",") === "p_a,p_b",
    ],
    ["a defaulted parameter is optional", declared.get("f")?.[1].required === false],
    ["an undefaulted parameter is required", declared.get("f")?.[0].required === true],
    [
      "a single-line signature is parsed",
      parseFunctions("create or replace function public.g(p_id uuid)\nreturns boolean").get("g")
        ?.length === 1,
    ],
    /*
      A type carrying its own comma must not split into two parameters. It
      would silently drop the second, weakening the missing-argument check
      exactly where types are most specific.
    */
    [
      "a type containing a comma does not split the list",
      parseFunctions(
        "create or replace function public.h(\n  p_a numeric(10, 2),\n  p_b uuid\n)\nreturns void",
      ).get("h")?.length === 2,
    ],
    [
      "a call is found with its arguments",
      parseCalls('await s.rpc("f", { p_a: 1 });')[0].args?.join(",") === "p_a",
    ],
    ["a call with no arguments is found", parseCalls('await s.rpc("g");')[0].args?.length === 0],
    [
      "a call passing a variable is not guessed at",
      parseCalls('await s.rpc("f", payload);')[0].args === null,
    ],
    /*
      The one that proves this can fail.
    */
    [
      "a misspelled parameter is not among the declared ones",
      !declared.get("f").some((p) => p.name === "p_bb"),
    ],
  ];

  let bad = 0;
  for (const [name, ok] of cases) {
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${name}`);
    if (!ok) bad += 1;
  }

  if (bad) {
    console.error(`\n${bad} self-test failure(s).`);
    process.exit(1);
  }
  console.log("\nThe parser is right.");
  process.exit(0);
}

const sql = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join(MIGRATIONS, f), "utf8"))
  .join("\n");

const functions = parseFunctions(sql);
// These RPCs are optional until their proposals are applied. Each caller
// explicitly falls back on PGRST202 / 42883; parsing the proposed signature
// here checks the call shape, but does not assert it exists in any database.
const OPTIONAL_PROPOSALS = [
  ["read_offline_register_source_dated", "20261204000066_offline_register_source_dates.sql"],
  ["read_mobile_sync_logs", "20261204000067_mobile_sync_log_browsing.sql"],
];
for (const [optionalName, file] of OPTIONAL_PROPOSALS) {
  const optionalProposal = join(HERE, "../../../supabase/proposals", file);
  if (functions.has(optionalName) || !existsSync(optionalProposal)) continue;
  const optional = parseFunctions(readFileSync(optionalProposal, "utf8")).get(optionalName);
  if (optional) {
    functions.set(optionalName, optional);
    console.log(
      `Checking optional proposal signature: ${optionalName} (not necessarily deployed).`,
    );
  }
}

if (functions.size < 10) {
  console.error(
    `Only ${functions.size} functions parsed from the migrations. The parser is wrong.`,
  );
  process.exit(1);
}

const problems = [];
let calls = 0;

for (const file of sourceFiles(SRC)) {
  const source = readFileSync(file, "utf8");

  for (const call of parseCalls(source)) {
    calls += 1;
    const where = basename(file);

    const declared = functions.get(call.name);
    if (!declared) {
      problems.push(`${where}: no function public.${call.name}()`);
      continue;
    }

    // A call whose arguments are not a literal cannot be checked further.
    if (call.args === null) continue;

    const names = new Set(declared.map((p) => p.name));

    for (const arg of call.args) {
      if (!names.has(arg)) {
        problems.push(`${where}: public.${call.name}() has no parameter "${arg}"`);
      }
    }

    for (const parameter of declared) {
      if (parameter.required && !call.args.includes(parameter.name)) {
        problems.push(
          `${where}: public.${call.name}() requires "${parameter.name}", which is not passed`,
        );
      }
    }
  }
}

if (calls < 5) {
  console.error(`Only ${calls} RPC calls found. The path is wrong and this check proves nothing.`);
  process.exit(1);
}

console.log(`Checked ${calls} RPC calls against ${functions.size} declared functions.`);

if (problems.length) {
  console.error("\nCalls that do not match a declared function:\n");
  for (const p of [...new Set(problems)].sort()) console.error(`  ${p}`);
  console.error(
    "\nThese are untyped strings and objects, so the compiler cannot see them and\n" +
      "no test reaches them — every suite here runs on fixtures. A missing required\n" +
      'argument is reported by PostgREST as "no function matches", which reads as\n' +
      "the function being absent rather than the call being wrong.\n",
  );
  process.exit(1);
}

console.log(
  "\nEvery RPC call matches a migration or explicitly optional proposal signature; deployment is not checked.",
);
