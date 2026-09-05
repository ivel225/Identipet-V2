/**
 * The TypeScript trigram mirror and `pg_trgm` must score names identically.
 *
 *   node supabase/check-trigram-parity.mjs --self-test
 *   node supabase/check-trigram-parity.mjs
 *
 * `packages/domain/src/similarity.ts` says of itself that it "deliberately
 * reproduces pg_trgm's algorithm rather than inventing a comparable one",
 * because "a mirror that is merely directionally similar would change which
 * households get flagged on the day the query moves into SQL". That claim sat
 * in a docstring, unchecked, for most of this project's life — and the first
 * time it was checked it was false.
 *
 * The old word split was `/[^a-z0-9]+/i`, which makes every letter outside
 * ASCII a word BOUNDARY. pg_trgm asks the database's locale instead, so `ñ` is
 * a letter and `peña` is one word. In Cagayan de Oro that is not an edge case:
 * Peña, Muñoz, Nuñez, Ibañez and Niño are ordinary surnames. Ninety-seven of
 * 2,485 realistic pairs disagreed, `similarity('Nuñez','Nu ez')` among them at
 * 1.0 here and 0.333 in PostgreSQL — opposite sides of the duplicate threshold,
 * so one implementation flags a duplicate and the other does not.
 *
 * ## What this compares, and what it deliberately does not
 *
 * Scores, not trigram sets. pg_trgm stores a HASH rather than the characters
 * for any trigram containing a multibyte character, so `show_trgm('Peña')`
 * prints `0x853e48` where the TypeScript returns `"peñ"`. Comparing the sets
 * would report a difference that does not exist: nothing ever compares a set
 * from one implementation against a set from the other, only set-to-set within
 * one, and the hash preserves the equality relation that similarity depends on.
 * The score is the thing both sides have to agree about, so the score is what
 * is compared.
 *
 * ## Why it lives beside the SQL gates rather than in `pnpm test`
 *
 * It needs the running database — that is the entire point, since half the
 * comparison IS the database. `pnpm verify` must run without Docker, so this
 * runs inside `check:db` with the rest of the gates that cannot.
 */

import { execFileSync, execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "packages", "domain", "src", "similarity.ts");

/*
  Imported and EXECUTED, not parsed out of the source text.

  `check-capability-parity.mjs` reads its constant with a regex because a list
  of strings is all it needs. An algorithm cannot be compared that way — the
  only honest way to know what this function returns is to call it. Node runs
  the TypeScript directly by stripping the types, so this needs no build step
  and no loader; `pathToFileURL` is what makes that work on Windows, where a
  bare `C:\\...` path is rejected as an unknown URL scheme.
*/
const { trigramSimilarity } = await import(pathToFileURL(source).href);

/**
 * The names to score against each other, every pair.
 *
 * Chosen for the ways this has actually gone wrong and the ways it plausibly
 * could, rather than for coverage of the alphabet:
 *
 *   * `ñ` in every position, and beside the same name spelled without it —
 *     the defect that prompted this file;
 *   * the same name with the `ñ` replaced by a SPACE, which is what the old
 *     split effectively did and is where the two disagreed most;
 *   * other diacritics, since the rule is about the locale rather than about
 *     one character;
 *   * apostrophes, hyphens, full stops and doubled spaces, which are
 *     separators in both and would say so if either changed;
 *   * digits and mixed alphanumerics, because pg_trgm keeps those;
 *   * a CJK name, where every trigram is multibyte and hashed;
 *   * one- and two-character strings, which produce short or empty sets.
 */
const NAMES = [
  "Reyes",
  "Reyez",
  "Santos",
  "Santoz",
  "Dela Cruz",
  "Delacruz",
  "de la Cruz",
  "Peña",
  "Pena",
  "Penna",
  "Peñas",
  "Pe a",
  "Pe a Blanca",
  "Peña Blanca",
  "Muñoz",
  "Munoz",
  "Muoz",
  "Nuñez",
  "Nunez",
  "Nu ez",
  "Ibañez",
  "Ibanez",
  "O'Brien",
  "OBrien",
  "Jose-Maria",
  "Jose Maria",
  "JoseMaria",
  "Ana Reyes",
  "Ana Reyez",
  "Ana  Reyes",
  "ana reyes",
  "ANA REYES",
  "Lito Santos",
  "Jonas Uy",
  "Jonas Uyy",
  "Uy",
  "U",
  "Ñ",
  "ñ",
  "Ma. Teresa",
  "Ma Teresa",
  "Maria Teresa",
  "Cruz",
  "Kruz",
  "Bantay",
  "Bantay Jr",
  "Bantay III",
  "Carmela Ilagan",
  "Carmela llagan",
  "Niño",
  "Nino",
  "Santo Niño",
  "Santo Nino",
  "José",
  "Jose",
  "Andrés",
  "Andres",
  "Ångström",
  "Angstrom",
  "Müller",
  "Muller",
  "Renée",
  "Renee",
  "陳",
  "陳大文",
  "Ali-Reza",
  "AliReza",
  "3M",
  "3 M",
  "a1b2",
  "a1 b2",
];

/**
 * The pairs to score. Every unordered pair, once.
 *
 * Ordered pairs would double the work to prove something pg_trgm's definition
 * already guarantees — the measure is symmetric — and the cost here is one
 * query, so the saving buys a bigger corpus instead.
 */
function allPairs(names) {
  const pairs = [];
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) pairs.push([names[i], names[j]]);
  }
  return pairs;
}

function container() {
  let name;
  try {
    name = execSync('docker ps --format "{{.Names}}"', { encoding: "utf8" })
      .split("\n")
      .find((n) => n.trim().startsWith("supabase_db_"))
      ?.trim();
  } catch {
    name = undefined;
  }

  if (!name) {
    console.error(
      "No supabase_db_* container is running, so the mirror cannot be compared\n" +
        "against the thing it mirrors.\n" +
        "  npx supabase start\n",
    );
    process.exit(2);
  }
  return name;
}

const quote = (value) => `'${value.replace(/'/g, "''")}'`;

/**
 * Score every pair in PostgreSQL, in one query.
 *
 * Through stdin rather than `-c`, because the argument list for a few thousand
 * pairs is long enough that Windows refuses to spawn the process at all —
 * `ENAMETOOLONG`, which is a confusing way to be told the corpus grew.
 */
function databaseScores(pairs, name) {
  const sql =
    "select k, similarity(a, b) from (values " +
    pairs.map(([a, b], k) => `(${k}, ${quote(a)}, ${quote(b)})`).join(",") +
    ") as t(k, a, b) order by k;";

  const out = execFileSync(
    "docker",
    ["exec", "-i", name, "psql", "-U", "postgres", "-d", "postgres", "-tAf", "-"],
    { encoding: "utf8", input: sql },
  );

  const scores = new Map();
  for (const line of out.trim().split("\n")) {
    const [k, score] = line.trim().split("|");
    if (k === undefined || score === undefined) continue;
    scores.set(Number(k), Number(score));
  }
  return scores;
}

/**
 * Compare one corpus. Returns the disagreements.
 *
 * `score` is passed in so the self-test can run a deliberately wrong
 * implementation through the same comparison, rather than trusting that a
 * checker which reports nothing is a checker that looked.
 */
function compare(pairs, dbScores, score) {
  const problems = [];
  for (let k = 0; k < pairs.length; k += 1) {
    const [a, b] = pairs[k];
    const pg = dbScores.get(k);
    if (pg === undefined) {
      problems.push(
        `the database returned no score for ${JSON.stringify(a)} vs ${JSON.stringify(b)}`,
      );
      continue;
    }
    const ts = score(a, b);
    // Both are single-precision floats on the PostgreSQL side; compare with a
    // tolerance rather than by equality, or every rounding difference is a
    // failure and the real ones are lost among them.
    if (Math.abs(ts - pg) > 1e-6) {
      problems.push(
        `${JSON.stringify(a)} vs ${JSON.stringify(b)}: TypeScript ${ts.toFixed(6)}, ` +
          `PostgreSQL ${pg.toFixed(6)}`,
      );
    }
  }
  return problems;
}

const name = container();
const pairs = allPairs(NAMES);
const dbScores = databaseScores(pairs, name);

/*
  Refuse to report agreement on nothing. Two empty score sets agree perfectly,
  which is exactly the shape a query that silently returned no rows would take
  — and it would print the same reassuring line as a real pass.
*/
if (dbScores.size !== pairs.length) {
  console.error(
    `Refusing to compare: ${pairs.length} pairs were sent and ${dbScores.size} scores came back.`,
  );
  process.exit(2);
}

if (process.argv.includes("--self-test")) {
  /*
    A checker that cannot fail is not a checker.

    The old word split is the defect this file was written to catch, so it is
    what the self-test runs: if scoring the corpus with an ASCII-only split does
    NOT produce disagreements, the comparison above is not looking at anything.
  */
  const asciiOnlyTrigrams = (value) => {
    const result = new Set();
    for (const word of value.toLowerCase().split(/[^a-z0-9]+/i)) {
      if (!word) continue;
      const padded = `  ${word} `;
      for (let i = 0; i + 3 <= padded.length; i += 1) result.add(padded.slice(i, i + 3));
    }
    return result;
  };
  const asciiOnlyScore = (a, b) => {
    const left = asciiOnlyTrigrams(a);
    const right = asciiOnlyTrigrams(b);
    if (left.size === 0 || right.size === 0) return 0;
    let shared = 0;
    for (const gram of left) if (right.has(gram)) shared += 1;
    return shared / (left.size + right.size - shared);
  };

  const found = compare(pairs, dbScores, asciiOnlyScore);
  if (found.length === 0) {
    console.error(
      "[self-test] FAILED — the historical ASCII-only split produced no disagreement.\n" +
        "The comparison is not testing what it claims to.",
    );
    process.exit(2);
  }
  console.log(
    `[self-test] ok       the historical ASCII-only split disagrees on ${found.length} of ` +
      `${pairs.length} pairs`,
  );
}

const problems = compare(pairs, dbScores, trigramSimilarity);

console.log(`Trigram similarity, TypeScript vs pg_trgm: ${pairs.length} pair(s) compared.\n`);

if (problems.length === 0) {
  console.log("  ok    every pair scores identically in both implementations.");
  process.exit(0);
}

console.log(`  FAIL  ${problems.length} pair(s) score differently:\n`);
for (const problem of problems.slice(0, 20)) console.log(`        ${problem}`);
if (problems.length > 20) console.log(`        ... and ${problems.length - 20} more`);
console.log(
  "\nThe duplicate warning would flag different households depending on which\n" +
    "implementation ran. Fix packages/domain/src/similarity.ts to match pg_trgm,\n" +
    "not the other way round — PostgreSQL is what runs in the pilot.",
);
process.exit(1);
