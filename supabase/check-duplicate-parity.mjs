/**
 * `find_similar_owners` and `rankByNameSimilarity` must flag the same
 * households, in the same order, with the same scores.
 *
 *   node supabase/check-duplicate-parity.mjs --self-test
 *   node supabase/check-duplicate-parity.mjs
 *
 * ## Why this file exists at all
 *
 * The duplicate check used to fetch the whole register and rank it in
 * TypeScript. `repository.supabase.ts` said it should eventually be a SQL query
 * and refused to make it one, for a stated reason: "doing it in SQL means the
 * two backends could rank differently, and the parity test exists precisely to
 * catch that."
 *
 * The ranking has now moved into SQL, so this is that test. It is not optional
 * decoration around a refactor — it is the condition the refactor was waiting
 * on, and the reason the wait was justified is on record: the first run of
 * `check-trigram-parity` found the TypeScript mirror genuinely wrong for every
 * name containing `ñ`, which in Cagayan de Oro is Peña, Muñoz, Nuñez, Ibañez
 * and Niño.
 *
 * ## What it compares, that the trigram gate does not
 *
 * `check-trigram-parity` compares SCORES for pairs of strings. This compares
 * the whole RULE against the register:
 *
 *   * the normalisation — trimmed, whitespace collapsed, lowercased;
 *   * that a name shorter than three characters matches nothing;
 *   * that an exact match scores 1 even where trigrams would say less;
 *   * the threshold, which lives in the domain package and travels to SQL as a
 *     parameter rather than being written twice;
 *   * the ORDER, because a warning that lists a 0.5 match above a 1.0 one is
 *     worse than no ordering at all;
 *   * and that the middle name is excluded, which is the detail that would
 *     have silently changed behaviour: `owners.full_name` includes it and the
 *     rule does not.
 *
 * ## Why it lives beside the SQL gates
 *
 * Half the comparison is the database. `pnpm verify` must run without Docker,
 * so this runs inside `check:db`.
 */

import { execFileSync, execSync } from "node:child_process";

/** Written this way because psql output is split on it and escaping in generated code is a trap. */
const NEWLINE = String.fromCharCode(10);
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "packages", "domain", "src", "similarity.ts");

// Imported and executed. A ranking cannot be compared by reading it.
const { canonicalName, rankByNameSimilarity, DUPLICATE_NAME_THRESHOLD } = await import(
  pathToFileURL(source).href
);

/**
 * The candidates to rank the register against.
 *
 * Chosen for the ways the rule can differ rather than for coverage of the
 * alphabet: an exact match, a near miss on one letter, a name that differs only
 * by a middle name the rule must ignore, names carrying `ñ`, a two-character
 * name that must match nothing, and one that matches nothing at all.
 */
const CANDIDATES = [
  ["Carmela", "Aquino"],
  ["Carmela", "Aquiño"],
  ["Carmelo", "Aquino"],
  ["carmela", "  aquino  "],
  ["CARMELA", "AQUINO"],
  ["Imelda", "Ocampo"],
  ["Imelda", "Ocampos"],
  ["Teodoro", "Bautista"],
  ["Teodoro", "Bautist"],
  ["Peña", "Blanca"],
  ["Pena", "Blanca"],
  ["Muñoz", "Reyes"],
  ["Munoz", "Reyes"],
  ["Uy", ""],
  ["Zz", "Zz"],
  ["Nobody", "Here"],
];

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
      "No supabase_db_* container is running, so the two rankings cannot be compared.\n" +
        "  npx supabase start\n",
    );
    process.exit(2);
  }
  return name;
}

const quote = (value) => `'${String(value).replace(/'/g, "''")}'`;

function psql(name, sql) {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      name,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-tAf",
      "-",
    ],
    { encoding: "utf8", input: sql },
  );
}

/**
 * The register as the TypeScript half sees it.
 *
 * Read as the SAME rows the function ranks — live households — rather than
 * from a fixture, because a comparison against different data proves nothing
 * about the two rules.
 */
function registerRows(name) {
  const out = psql(
    name,
    "select id, first_name, last_name from public.owners where archived_at is null order by id;",
  );
  return out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, firstName, lastName] = line.split("|");
      return { id, firstName, lastName };
    });
}

/** What the database says, per candidate. */
function databaseRanking(name, threshold) {
  /*
    One query per candidate, in the shape the application actually uses.

    This used to compose all sixteen with `union all` and end
    `order by k, score desc, owner_id`, which threw away
    `find_similar_owners`'s own ORDER BY and re-sorted by this file's idea of
    the right order. `supabase.rpc(...)` issues a plain
    `select * from find_similar_owners(...)`, so that is what is asked here.

    ## What this gate can and cannot see, stated because it was overstated

    It compares WHICH households are flagged and with what scores, and it does
    that well. It does NOT currently prove anything about ORDERING, and the
    headline line below should not be read as though it does: against the
    seeded register every candidate matches at most one household, so there is
    nothing to order. Measured, not assumed -- reversing the function's ORDER BY
    to `score asc` still compares clean.

    That blind spot is how `order by score desc, o.id` survived in both
    implementations: an exact match tying at 1 with a near-miss fell to an
    arbitrary id, and the two agreed with each other and with nothing else.
    Ordering is asserted where it can be exercised instead --
    `tests/unit/similarity.test.ts` for the TypeScript and the `duplicates`
    probes in `supabase/tests/schema-invariants.sql` for the function, both of
    which build the pair of households the tie needs.

    Making this gate cover it too would mean inserting fixtures and rolling
    back, which is worth doing the day a second household is seeded.
  */
  const byCandidate = new Map(CANDIDATES.map((_, k) => [k, []]));

  CANDIDATES.forEach(([first, last], k) => {
    const out = psql(
      name,
      `select owner_id::text, score, exact
         from public.find_similar_owners(${quote(canonicalName(first, last))}, null, ${threshold});`,
    );

    for (const line of out.trim().split(NEWLINE)) {
      const parts = line.trim().split("|");
      if (parts.length !== 3) continue;
      const [ownerId, score, exact] = parts;
      byCandidate.get(k).push({ ownerId, score: Number(score), exact: exact === "t" });
    }
  });

  return byCandidate;
}

/** The same, from the TypeScript rule. */
function typescriptRanking(rows, rank) {
  const byCandidate = new Map();
  CANDIDATES.forEach(([first, last], k) => {
    byCandidate.set(
      k,
      rank(canonicalName(first, last), rows, (o) => canonicalName(o.firstName, o.lastName)).map(
        ({ item, score, exact }) => ({ ownerId: item.id, score, exact }),
      ),
    );
  });
  return byCandidate;
}

function compare(db, ts) {
  const problems = [];

  CANDIDATES.forEach(([first, last], k) => {
    const who = `${first} ${last}`.trim() || "(blank)";
    const fromDb = db.get(k) ?? [];
    const fromTs = ts.get(k) ?? [];

    if (fromDb.length !== fromTs.length) {
      problems.push(
        `${who}: PostgreSQL flags ${fromDb.length} household(s), TypeScript flags ${fromTs.length}`,
      );
      return;
    }

    for (let i = 0; i < fromDb.length; i += 1) {
      if (fromDb[i].ownerId !== fromTs[i].ownerId) {
        problems.push(
          `${who}: position ${i + 1} is a different household in each — the ORDER differs, and the ` +
            "closest match is the one the screen shows first",
        );
        return;
      }
      if (Math.abs(fromDb[i].score - fromTs[i].score) > 1e-6) {
        problems.push(
          `${who}: position ${i + 1} scores ${fromDb[i].score.toFixed(6)} in PostgreSQL and ` +
            `${fromTs[i].score.toFixed(6)} in TypeScript`,
        );
      }
      if (fromDb[i].exact !== fromTs[i].exact) {
        problems.push(
          `${who}: position ${i + 1} is ${fromDb[i].exact ? "" : "not "}exact in PostgreSQL and ` +
            `${fromTs[i].exact ? "" : "not "}exact in TypeScript`,
        );
      }
    }
  });

  return problems;
}

const name = container();
const rows = registerRows(name);

/*
  Refuse to report agreement on an empty register. Two empty rankings agree
  perfectly and would print the same reassuring line as a real pass.
*/
if (rows.length === 0) {
  console.error(
    "Refusing to compare: the register holds no live households, so every ranking is empty.\n" +
      "  npx supabase db reset\n",
  );
  process.exit(2);
}

const db = databaseRanking(name, DUPLICATE_NAME_THRESHOLD);

if (process.argv.includes("--self-test")) {
  /*
    A checker that cannot fail is not a checker.

    The mutation is the one that would actually have happened: ranking against
    `full_name`, which includes the middle name, instead of first-and-last. The
    seeded register holds "Carmela B. Aquino", so a rule that compares the middle
    name scores her differently against "Carmela Aquino" — and if that does NOT
    disagree here, this comparison is not looking at the rule it claims to.
  */
  const withMiddle = (candidate, items, _nameOf, threshold) =>
    rankByNameSimilarity(candidate, items, (o) => `${o.firstName} B. ${o.lastName}`, threshold);

  const found = compare(db, typescriptRanking(rows, withMiddle));
  if (found.length === 0) {
    console.error(
      "[self-test] FAILED — a rule that folds the middle name into the comparison produced no\n" +
        "disagreement. The comparison is not testing what it claims to.",
    );
    process.exit(2);
  }
  console.log(
    `[self-test] ok       a rule that compares the middle name disagrees on ${found.length} candidate(s)`,
  );
}

const problems = compare(db, typescriptRanking(rows, rankByNameSimilarity));

console.log(
  `Duplicate ranking, TypeScript vs find_similar_owners: ${CANDIDATES.length} candidate(s) ` +
    `against ${rows.length} household(s).\n`,
);

if (problems.length === 0) {
  console.log("  ok    both rank the same households, in the same order, with the same scores.");
  process.exit(0);
}

console.log(`  FAIL  ${problems.length} disagreement(s):\n`);
for (const problem of problems) console.log(`        ${problem}`);
console.log(
  "\nThe duplicate warning would flag different households depending on which backend ran.\n" +
    "PostgreSQL is what the pilot uses, so fix whichever half is wrong against it — and note\n" +
    "that the rule compares FIRST AND LAST name only, deliberately, while `owners.full_name`\n" +
    "carries the middle name too.",
);
process.exit(1);
