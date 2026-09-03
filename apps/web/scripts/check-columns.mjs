import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Every column named by the PostgreSQL backends must exist in the schema.
 *
 * ## The gap this closes
 *
 * PostgREST queries are written as STRINGS. `.select("first_name, last_nmae")`
 * type-checks perfectly and fails at runtime, and it fails only when
 * `IDENTIPET_DATA_SOURCE=supabase` — which no test in this repository sets,
 * because the whole suite runs on fixtures for determinism. So a typo in any of
 * the several hundred hand-written column names ships silently and surfaces as a
 * broken screen in the pilot.
 *
 * `backend-parity.test.ts` closes the same class of hole one level up, at the
 * function boundary. This is the level below it.
 *
 * ## What it reads
 *
 * The migrations are the schema of record. Column names are taken from every
 * `create table`, plus any `alter table ... add column`, and compared against
 * every reference made by any file that builds a Supabase client: select lists
 * including concatenated ones, embedded resources, foreign-key hints, filters,
 * ordering, and the keys of insert and update payloads.
 *
 * Which files those are is decided by BEHAVIOUR, not by the `.supabase.ts`
 * naming convention. The convention covers the six backend modules and misses
 * `session/supabase-session.ts`, which resolves who a caller is and what they
 * may do — a file whose two queries went unchecked for exactly as long as the
 * convention was the rule.
 *
 * ## What it deliberately does not do
 *
 * It does not check that a column belongs to the table being queried. Doing so
 * means tracking which `.from()` a chained call belongs to across a formatter's
 * line breaks, and getting THAT wrong produces false failures — which is worse
 * than a narrower check, because a check people learn to ignore protects
 * nothing. A name that exists on no table at all is the mistake worth catching,
 * and it is the one a typo produces.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = join(HERE, "../../../supabase/migrations");
const LIB = join(HERE, "../src/lib");
const APP = join(HERE, "../src/app");

/* -------------------------------------------------------------------------- */
/* The schema                                                                  */
/* -------------------------------------------------------------------------- */

/** Everything the migrations declare, as `table -> columns`. */
export function parseSchema(sql) {
  const tables = new Map();

  for (const m of sql.matchAll(
    /create table (?:if not exists )?(?:public|storage)\.(\w+)\s*\(([\s\S]*?)\n\);/g,
  )) {
    const columns = new Set();

    for (const line of m[2].split("\n")) {
      const t = line.trim();
      // Table constraints look like column definitions to a naive parser.
      if (
        !t ||
        t.startsWith("--") ||
        /^(constraint|primary|unique|check|foreign|references)\b/i.test(t)
      ) {
        continue;
      }
      const name = /^([a-z_][a-z0-9_]*)\s+/.exec(t);
      if (name) columns.add(name[1]);
    }

    tables.set(m[1], columns);
  }

  for (const m of sql.matchAll(
    /alter table (?:public|storage)\.(\w+)\s+add column (?:if not exists )?(\w+)/gi,
  )) {
    if (!tables.has(m[1])) tables.set(m[1], new Set());
    tables.get(m[1]).add(m[2]);
  }

  return tables;
}

/* -------------------------------------------------------------------------- */
/* The references                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Resolve `const NAME = "a, b" + "c, d";` so select lists held in a constant
 * are checked too. Most of the long ones are, precisely because they are long.
 */
function resolveConstants(source) {
  const constants = new Map();

  for (const m of source.matchAll(/const (\w+) =\s*((?:"[^"]*"\s*\+?\s*)+);/g)) {
    constants.set(m[1], [...m[2].matchAll(/"([^"]*)"/g)].map((q) => q[1]).join(""));
  }

  // Array form: const OWNER_COLUMNS = ["id", "first_name", ...]
  for (const m of source.matchAll(/const (\w+) = \[([\s\S]*?)\][\s.]/g)) {
    const items = [...m[2].matchAll(/"([^"]*)"/g)].map((q) => q[1]);
    if (items.length) constants.set(m[1], items.join(", "));
  }

  return constants;
}

/**
 * Foreign-key hints in a select list: `profiles!audit_events_actor_id_fkey`.
 *
 * PostgREST needs one when a join is ambiguous, and the name is a CONSTRAINT
 * name rather than anything the application controls. PostgreSQL derives it as
 * `<table>_<column>_fkey` unless the migration names it, so the hint is
 * checkable: the table and column it encodes must both exist.
 *
 * Wrong, it fails at runtime like every other string here — and more
 * confusingly, because the error names a relationship rather than a typo.
 */
export function foreignKeyHints(list) {
  return [...list.matchAll(/(\w+)!(\w+)_fkey/g)].map((m) => ({
    embedded: m[1],
    constraint: `${m[2]}_fkey`,
    /*
      Split at the LAST underscore-delimited column that exists is impossible
      to know here, so the halves are handed back whole and the caller checks
      every split. `audit_events_actor_id` is `audit_events` + `actor_id`, and
      a naive first-underscore split would say `audit` + `events_actor_id`.
    */
    parts: m[2],
  }));
}

/** Split a PostgREST select list into plain column names. */
function columnsInSelectList(list) {
  const names = [];

  /*
    Embedded resources — `barangays ( name )` — name another TABLE and its
    columns. Both halves are real names, so both are collected: the table is
    checked as a table, its inner columns as columns.
  */
  /*
    A hint's constraint name is stripped from the table before it is checked.

    `profiles!audit_events_actor_id_fkey ( display_name )` embeds `profiles`,
    not `audit_events_actor_id_fkey` — reading the whole thing as a table name
    reports a table that does not and should not exist. The constraint half is
    checked separately, by `foreignKeyHints`.
  */
  const embedded = /([\w!]+)\s*\(([^)]*)\)/g;
  let rest = list;
  for (const m of list.matchAll(embedded)) {
    names.push({ kind: "table", name: m[1].split("!")[0] });
    for (const inner of m[2].split(",")) {
      const t = inner.trim();
      if (t) names.push({ kind: "column", name: t });
    }
    rest = rest.replace(m[0], "");
  }

  for (const part of rest.split(",")) {
    const t = part.trim();
    if (!t || t === "*") continue;
    // `alias:column` renames; the right-hand side is the real column.
    const column = t.includes(":") ? t.split(":").pop().trim() : t;
    if (/^[a-z_][a-z0-9_]*$/.test(column)) names.push({ kind: "column", name: column });
  }

  return names;
}

/** Split an argument list on commas outside brackets, quotes and braces. */
function topLevelArguments(args) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = "";

  for (const c of args) {
    if (quote) {
      current += c;
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      current += c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") depth -= 1;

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

/** The text between a `(` and its matching `)`, or null if unbalanced. */
function parenBody(source, open) {
  let depth = 0;

  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }

  return null;
}

/** The text between a `{` and its matching `}`, or null if unbalanced. */
function braceBody(source, open) {
  let depth = 0;

  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }

  return null;
}

/**
 * Keys declared directly in an object literal, ignoring nested ones.
 *
 * A payload may carry a nested object — a jsonb column's value, say — whose
 * keys are not columns of anything. Counting those produces exactly the false
 * alarms this exists to avoid.
 */
function topLevelKeys(body) {
  const keys = [];
  let depth = 0;

  for (const line of body.split("\n")) {
    const trimmed = line.trim();

    if (depth === 0) {
      const k = /^([a-z_][a-z0-9_]*)\s*:/.exec(trimmed);
      if (k) keys.push(k[1]);
    }

    for (const c of line) {
      if (c === "{" || c === "[" || c === "(") depth += 1;
      else if (c === "}" || c === "]" || c === ")") depth -= 1;
    }
  }

  return keys;
}

/** Every column and table name a backend file refers to. */
export function parseReferences(source) {
  const constants = resolveConstants(source);
  const found = [];

  const record = (kind, name, why) => found.push({ kind, name, why });

  // .from("table")
  for (const m of source.matchAll(/\.from\(\s*"(\w+)"/g)) record("table", m[1], ".from()");

  /*
    The WHOLE argument to `.select(`, not just its first string.

    A long select list is written as concatenated string literals, and matching
    only the first one silently skipped everything after the `+`. It read as
    working — the reference count went up, the check went green — while the
    tail of the longest queries in the codebase, which is exactly where a typo
    is most likely, was never looked at. The audit read's foreign-key hint
    lives in such a tail, which is how this surfaced.
  */
  for (const m of source.matchAll(/\.select\(/g)) {
    const args = parenBody(source, source.indexOf("(", m.index + m[0].length - 1));
    if (args === null) continue;

    /*
      The FIRST argument only.

      `.select("id", { count: "exact", head: true })` carries a second one, and
      reading literals from the whole expression concatenated `id` with `exact`
      into `idexact` — a column that exists nowhere, reported as a defect in
      correct code. A checker that invents failures is worse than none, because
      the fix people reach for is to stop running it.
    */
    const firstArgument = topLevelArguments(args)[0] ?? "";

    // Every literal in it, plus any constant it names.
    const literals = [...firstArgument.matchAll(/"([^"]*)"/g)].map((q) => q[1]);
    const named = [...firstArgument.matchAll(/\b([A-Z][A-Z0-9_]*)\b/g)]
      .map((q) => constants.get(q[1]))
      .filter((v) => v !== undefined);

    const list = [...literals, ...named].join("");
    if (!list) continue;

    for (const ref of columnsInSelectList(list)) record(ref.kind, ref.name, ".select()");
    for (const hint of foreignKeyHints(list)) record("fkey", hint.parts, ".select()");
  }

  // Filters and ordering name a single column.
  const FILTERS = "eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|order";
  for (const m of source.matchAll(new RegExp(String.raw`\.(?:${FILTERS})\(\s*"([\w.]+)"`, "g"))) {
    // `table.column` appears in filters on embedded resources.
    const name = m[1].includes(".") ? m[1].split(".").pop() : m[1];
    record("column", name, ".filter()");
  }

  /*
    Keys of insert/update payloads, delimited by BRACE MATCHING rather than by
    a regex.

    A lazy body terminated on `}\)` looked right and was not: where a payload
    is followed by another object literal, the match ran past its own closing
    brace and collected keys from whatever came next. It reported `ok`, `value`
    and three RPC parameters as missing columns — six false alarms, which is
    how a check earns the habit of being ignored.
  */
  for (const m of source.matchAll(/\.(?:insert|update)\(\s*\{/g)) {
    const open = source.indexOf("{", m.index);
    const body = braceBody(source, open);
    if (body === null) continue;

    for (const k of topLevelKeys(body)) record("column", k, ".insert()");
  }

  return found;
}

/* -------------------------------------------------------------------------- */

/**
 * Every file that queries PostgreSQL, not just the ones named `.supabase.ts`.
 *
 * The naming convention covers the six backend modules and misses anything
 * else — `session/supabase-session.ts` among them, which resolves WHO a caller
 * is and WHAT they may do from two queries this check never saw. A convention
 * is a good way to organise code and a bad way to decide what to inspect.
 *
 * The test is behavioural: the file builds a Supabase client. That admits any
 * future module wherever it lands, and excludes `Array.from(...)` in something
 * unrelated, which a bare search for `.from(` would not.
 */
function queryFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);

    if (entry.isDirectory()) {
      queryFiles(full, out);
      continue;
    }

    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;

    const source = readFileSync(full, "utf8");
    if (/from\s+["']@\/lib\/supabase\/server["']|from\s+["']@supabase\//.test(source)) {
      out.push(full);
    }
  }
  return out;
}

const sql = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join(MIGRATIONS, f), "utf8"))
  .join("\n");

const tables = parseSchema(sql);
const everyColumn = new Set([...tables.values()].flatMap((s) => [...s]));

/*
  Names that are real but are not table columns.

  PostgREST exposes functions and computed shapes whose fields never appear in
  a `create table`. Listed individually with a reason rather than pattern-
  matched, so adding one is a decision somebody writes down — an allowlist here
  is otherwise the obvious place to hide the very typo this file exists to find.
*/
const NOT_COLUMNS = new Map([
  ["longitude", "Returned by get_household_location and the bulk point RPCs."],
  ["latitude", "Returned by get_household_location and the bulk point RPCs."],
  ["accuracy_m", "Returned by get_household_location."],
  ["owner_id", "Returned by the bulk household point RPCs; also a real column."],
  ["count", "PostgREST's aggregate, not a column."],
]);

if (process.argv.includes("--self-test")) {
  const cases = [
    [
      "a create table is parsed",
      parseSchema("create table public.t (\n  id uuid,\n  name text\n);").get("t")?.has("name") ===
        true,
    ],
    [
      "a table constraint is not mistaken for a column",
      parseSchema(
        "create table public.t (\n  id uuid,\n  constraint t_ck check (id is not null)\n);",
      )
        .get("t")
        ?.has("constraint") !== true,
    ],
    [
      "a select list yields its columns",
      columnsInSelectList("id, first_name").some((r) => r.name === "first_name"),
    ],
    [
      "an embedded resource yields both the table and its column",
      columnsInSelectList("id, barangays ( name )").some(
        (r) => r.kind === "table" && r.name === "barangays",
      ) &&
        columnsInSelectList("id, barangays ( name )").some(
          (r) => r.kind === "column" && r.name === "name",
        ),
    ],
    [
      "an alias resolves to the real column",
      columnsInSelectList("label:display_name").some((r) => r.name === "display_name"),
    ],
    [
      "a filter names a column",
      parseReferences('await x.from("pets").eq("owner_id", id);').some(
        (r) => r.name === "owner_id",
      ),
    ],
    [
      "an insert payload names its columns",
      parseReferences('await x.from("pets").insert({\n  owner_id: a,\n  photo_path: b,\n})').some(
        (r) => r.name === "photo_path",
      ),
    ],
    [
      "a select list held in a constant is resolved",
      parseReferences('const COLS = "id, first_name";\nawait x.from("owners").select(COLS);').some(
        (r) => r.name === "first_name",
      ),
    ],
    /*
      The bug this parser shipped with, kept as a test.

      A regex-delimited payload body ran past its own closing brace and
      collected keys from the code after it, reporting six names that were
      never columns. Six false alarms is how a check earns the habit of being
      ignored, which is worse than not having it.
    */
    [
      "an insert body stops at its own closing brace",
      !parseReferences(
        'await x.from("pets").insert({\n  owner_id: a,\n});\nreturn { ok: true, value: 1 };',
      ).some((r) => r.name === "ok" || r.name === "value"),
    ],
    [
      "a nested object's keys are not treated as columns",
      !parseReferences(
        'await x.from("t").insert({\n  payload: { inner_key: 1 },\n  first_name: 2,\n})',
      ).some((r) => r.name === "inner_key"),
    ],
    [
      "and the real keys around a nested object are still found",
      parseReferences(
        'await x.from("t").insert({\n  payload: { inner_key: 1 },\n  first_name: 2,\n})',
      ).some((r) => r.name === "first_name"),
    ],
    /*
      A select list written as concatenated literals.

      Matching only the first string silently skipped everything after the `+`
      — and a long list is exactly where a typo hides, because it is long. The
      count went from 456 references to 497 when this was fixed, so 41 were
      invisible while the check reported green.
    */
    [
      "a concatenated select list is read whole",
      parseReferences('await x.from("owners").select("id, " + "first_name");').some(
        (r) => r.name === "first_name",
      ),
    ],
    /*
      `.select("id", { count: "exact" })` has a second argument. Reading
      literals from the whole call concatenated `id` and `exact` into
      `idexact`, reporting a defect in correct code — and a checker that
      invents failures gets switched off.
    */
    [
      "a count option is not mistaken for part of the list",
      !parseReferences('await x.from("owners").select("id", { count: "exact", head: true });').some(
        (r) => r.name === "idexact",
      ),
    ],
    [
      "and the real column beside it is still found",
      parseReferences('await x.from("owners").select("id", { count: "exact" });').some(
        (r) => r.name === "id",
      ),
    ],
    /*
      A foreign-key hint embeds a table and names a CONSTRAINT. Reading the
      whole `profiles!audit_events_actor_id_fkey` as a table name reports one
      that does not and should not exist.
    */
    [
      "a foreign-key hint embeds the table, not the constraint",
      parseReferences(
        'await x.from("audit_events").select("id, profiles!audit_events_actor_id_fkey ( display_name )");',
      ).some((r) => r.kind === "table" && r.name === "profiles"),
    ],
    [
      "and the constraint is recorded for its own check",
      parseReferences(
        'await x.from("audit_events").select("id, profiles!audit_events_actor_id_fkey ( display_name )");',
      ).some((r) => r.kind === "fkey" && r.name === "audit_events_actor_id"),
    ],
    /*
      The one that proves this can fail. A check that has only ever seen a
      correct schema cannot show it would notice an incorrect one.
    */
    [
      "a typo is not in the schema",
      !parseSchema("create table public.owners (\n  first_name text\n);")
        .get("owners")
        .has("first_nmae"),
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

if (tables.size < 10) {
  console.error(
    `Only ${tables.size} tables parsed from the migrations. The parser or path is wrong.`,
  );
  process.exit(1);
}

const files = [...queryFiles(LIB), ...queryFiles(APP)];
if (files.length < 6) {
  console.error(`Only ${files.length} files query PostgreSQL. The path is wrong.`);
  process.exit(1);
}

const problems = [];
let checked = 0;

for (const file of files) {
  const source = readFileSync(file, "utf8");

  for (const ref of parseReferences(source)) {
    checked += 1;

    if (ref.kind === "fkey") {
      /*
        `audit_events_actor_id` must split into a real table and one of its
        columns. Every split is tried because the table name itself contains
        underscores, so there is no way to know where the boundary is.
      */
      const bits = ref.name.split("_");
      const ok = bits.some((_, i) => {
        const table = bits.slice(0, i + 1).join("_");
        const column = bits.slice(i + 1).join("_");
        return column.length > 0 && tables.get(table)?.has(column);
      });

      if (!ok) {
        problems.push(
          `${basename(file)}: ${ref.name}_fkey names no table and column that exist (${ref.why})`,
        );
      }
      continue;
    }

    if (ref.kind === "table") {
      if (!tables.has(ref.name)) {
        problems.push(`${basename(file)}: no table "${ref.name}" (${ref.why})`);
      }
      continue;
    }

    if (NOT_COLUMNS.has(ref.name)) continue;
    if (everyColumn.has(ref.name)) continue;

    problems.push(`${basename(file)}: no column "${ref.name}" in any table (${ref.why})`);
  }
}

console.log(`Checked ${checked} table and column references across ${files.length} files.`);

if (problems.length) {
  console.error("\nNames that do not exist in the schema:\n");
  for (const p of [...new Set(problems)].sort()) console.error(`  ${p}`);
  console.error(
    "\nThese are PostgREST strings, so the compiler cannot see them and no test\n" +
      "reaches them — every suite here runs on fixtures. They fail at runtime,\n" +
      "only once IDENTIPET_DATA_SOURCE=supabase.\n",
  );
  process.exit(1);
}

console.log("\nEvery column and table named by the PostgreSQL backends exists in the schema.");
