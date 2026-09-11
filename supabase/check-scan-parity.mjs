/**
 * `public.resolve_scan` and `resolveScanOutcome` must reach the same answer.
 *
 *   node supabase/check-scan-parity.mjs --self-test
 *   node supabase/check-scan-parity.mjs
 *
 * `packages/domain/src/scan-contract.ts` says of its own rule that "the fixture
 * store and `public.resolve_scan` must reach the same answer, and a rule
 * written once in TypeScript and once in PL/pgSQL is a rule that drifts —
 * silently, because no single test exercises both", and then admits the
 * position that leaves: "the SQL is the version that runs in the pilot; this is
 * the version that is tested."
 *
 * This is the single test that exercises both. It enumerates every state a
 * scan can find — no tag at all, and each of the four tag statuses against a
 * live animal and an archived one — puts each one into a real database, calls
 * the function as a signed-in member of staff, and compares what comes back
 * with what the TypeScript says for the same inputs.
 *
 * ## What is at stake in each branch
 *
 * The branches are not interchangeable and the differences are privacy
 * decisions, not cosmetics:
 *
 *   * `inactive` NAMES the animal, because staff holding a retired collar need
 *     to know whose it was.
 *   * an active tag on an ARCHIVED animal answers `unknown` and names nothing,
 *     because naming it would tell whoever is holding the collar that a
 *     withdrawn record still exists — which is what archiving is for.
 *
 * A drift between the two implementations swaps those, and the symptom is a
 * sentence read aloud at a doorstep.
 *
 * ## What it does NOT compare
 *
 * The `unauthorized` branch. The SQL refuses a caller who is not active staff
 * before it looks at any tag; the TypeScript settles that separately, before
 * calling this rule at all, and `scan-contract.ts` explains why authorisation
 * is deliberately not part of the four-branch rule. Comparing it here would be
 * comparing two functions that were never meant to answer the same question.
 * `check:db`'s policy matrix covers the refusal itself.
 *
 * ## Why it lives beside the SQL gates
 *
 * Half the comparison IS the database. `pnpm verify` must run without Docker,
 * so this runs inside `check:db` with the other gates that cannot.
 */

import { execFileSync, execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "..", "packages", "domain", "src", "scan-contract.ts");

// Imported and executed, not parsed. A rule cannot be compared by reading it.
const { resolveScanOutcome } = await import(pathToFileURL(source).href);

/** From `public.tag_status`. The enum-parity test keeps this list honest. */
const TAG_STATUSES = ["issued", "active", "replaced", "revoked"];

/**
 * Every state a scan can find.
 *
 * `petIsLive: false` in the TypeScript covers both "archived" and "no such
 * pet". Only the first is reachable in PostgreSQL — `nfc_tags.pet_id` is a
 * foreign key, so a tag pointing at an animal that does not exist cannot be
 * stored — and that asymmetry is a property of the schema rather than a gap in
 * the corpus. It is named here so nobody later reads the missing row as an
 * oversight.
 */
function cases() {
  const result = [{ key: "no-tag", tagStatus: null, archived: false }];
  for (const tagStatus of TAG_STATUSES) {
    result.push({ key: `${tagStatus}/live`, tagStatus, archived: false });
    result.push({ key: `${tagStatus}/archived`, tagStatus, archived: true });
    /*
      Stock (migration 036): the same status on a tag linked to no animal. The
      branch both implementations must agree names nobody.
    */
    result.push({ key: `${tagStatus}/stock`, tagStatus, archived: false, stock: true });
  }
  return result;
}

/** A deterministic 64-character digest per case; the value is never hashed back. */
function digestFor(index) {
  return String(index).padStart(2, "0").repeat(32).slice(0, 64);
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
      "No supabase_db_* container is running, so resolve_scan cannot be compared\n" +
        "against the rule it implements.\n" +
        "  npx supabase start\n",
    );
    process.exit(2);
  }
  return name;
}

/**
 * Build every case, ask the function, and roll the lot back.
 *
 * One transaction, like the SQL suites: the rows exist for the length of the
 * comparison and no longer, so this can run against a working database without
 * leaving a register full of animals called `Parity 3`.
 *
 * The caller is Dr Lito Santos from the seed — active veterinary staff — set
 * through `request.jwt.claims` the way `rls-matrix.sql` does it, because
 * `resolve_scan` asks `is_active_staff()` before it looks at anything.
 */
function databaseAnswers(list, name) {
  const statements = [
    "begin;",
    "set local client_min_messages = warning;",
    "create temporary table parity (key text primary key, result text, pet_id uuid) on commit drop;",
    /*
      One household to hang the animals off. Its id is fixed and local to this
      transaction, so it cannot collide with a seeded one.
    */
    `insert into public.owners (id, first_name, last_name, registration_status)
       values ('e0000000-0000-4000-8000-0000000000aa', 'Parity', 'Subject', 'draft');`,
  ];

  list.forEach((testCase, index) => {
    const petId = `e0000000-0000-4000-8000-0000000${String(index).padStart(5, "0")}`;
    const digest = digestFor(index);

    statements.push(
      `insert into public.pets (id, owner_id, name, species, sex, registration_status,
                                archived_at, archive_reason)
         values ('${petId}', 'e0000000-0000-4000-8000-0000000000aa',
                 'Parity ${index}', 'dog', 'unknown', 'draft',
                 ${testCase.archived ? "now()" : "null"},
                 ${testCase.archived ? "'Archived for the parity comparison.'" : "null"});`,
    );

    if (testCase.tagStatus) {
      /*
        The columns the CHECK constraints require for each status, rather than
        a bare status. `nfc_tags_active_is_verified` refuses an active tag with
        no `verified_at`, and `revoked_at` must be present for exactly
        `replaced` and `revoked` and absent otherwise — a tag row is not free to
        say one thing in its status and another in its dates. Writing them here
        is not decoration: a case that cannot be inserted is a branch that never
        gets compared.
      */
      const verified = testCase.tagStatus === "active" ? "now()" : "null";
      const retired = ["replaced", "revoked"].includes(testCase.tagStatus);

      statements.push(
        `insert into public.nfc_tags (pet_id, token_hash, status, verified_at,
                                      revoked_at, revoked_reason, label)
           values (${testCase.stock ? "null" : `'${petId}'`}, '${digest}',
                   '${testCase.tagStatus}', ${verified},
                   ${retired ? "now()" : "null"},
                   ${retired ? "'Retired for the parity comparison.'" : "null"},
                   ${testCase.stock ? `'PARITY-${index}'` : "null"});`,
      );
    }

    /*
      Asked as the staff member, with the claim set for this statement only.
      `resolve_scan` is SECURITY DEFINER, so the role does not gate it — but
      `auth.uid()` reads from the claim and `is_active_staff()` refuses without
      one, which would turn every case into `unauthorized` and report perfect
      agreement about nothing.
    */
    statements.push(
      `select set_config('request.jwt.claims',
         json_build_object('sub', 'a0000000-0000-4000-8000-000000000002',
                           'role', 'authenticated')::text, true);`,
      `insert into parity (key, result, pet_id)
         select '${testCase.key}', r.result::text, r.pet_id
           from public.resolve_scan('${testCase.tagStatus ? digest : digestFor(99)}') r;`,
    );
  });

  statements.push("select key, result, coalesce(pet_id::text, '') from parity order by key;");
  statements.push("rollback;");

  const out = execFileSync(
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
    { encoding: "utf8", input: statements.join("\n") },
  );

  const answers = new Map();
  for (const line of out.trim().split("\n")) {
    const parts = line.trim().split("|");
    if (parts.length !== 3) continue;
    const [key, result, petId] = parts;
    answers.set(key, { result, petId: petId === "" ? null : petId });
  }
  return answers;
}

/**
 * What the TypeScript says for the same case.
 *
 * `petId` is compared by IDENTITY rather than by value — the two
 * implementations are looking at different rows, so what has to match is
 * whether an animal is named at all, and whether it is the one the tag belongs
 * to. Comparing the uuids would only ever be comparing this script's own
 * bookkeeping.
 */
function typescriptAnswer(testCase, petId, score) {
  const outcome = score({
    tag: testCase.tagStatus
      ? { status: testCase.tagStatus, petId: testCase.stock ? null : petId }
      : null,
    petIsLive: !testCase.archived,
  });
  return { result: outcome.result, petId: outcome.petId };
}

function compare(list, answers, score) {
  const problems = [];

  list.forEach((testCase, index) => {
    const petId = `e0000000-0000-4000-8000-0000000${String(index).padStart(5, "0")}`;
    const db = answers.get(testCase.key);
    if (!db) {
      problems.push(`${testCase.key}: the database returned no row`);
      return;
    }

    const ts = typescriptAnswer(testCase, petId, score);

    if (ts.result !== db.result) {
      problems.push(
        `${testCase.key}: TypeScript says \`${ts.result}\`, PostgreSQL says \`${db.result}\``,
      );
    }

    const tsNames = ts.petId !== null;
    const dbNames = db.petId !== null;
    if (tsNames !== dbNames) {
      problems.push(
        `${testCase.key}: TypeScript ${tsNames ? "names" : "does not name"} the animal and ` +
          `PostgreSQL ${dbNames ? "does" : "does not"} — this is the privacy half of the rule`,
      );
    } else if (dbNames && db.petId !== petId) {
      problems.push(`${testCase.key}: PostgreSQL named a different animal than the tag belongs to`);
    }
  });

  return problems;
}

const name = container();
const list = cases();
const answers = databaseAnswers(list, name);

/*
  Refuse to report agreement on nothing. An empty result set agrees with
  anything, and would print the same reassuring line as a real pass.
*/
if (answers.size !== list.length) {
  console.error(
    `Refusing to compare: ${list.length} cases were sent and ${answers.size} answers came back.`,
  );
  process.exit(2);
}

if (process.argv.includes("--self-test")) {
  /*
    A checker that cannot fail is not a checker.

    The mutation is the one that matters: swapping the archived-animal branch
    so an active tag on an archived record NAMES it. That is the disclosure the
    branch exists to prevent, and it is the drift a future edit is most likely
    to introduce, since `inactive` and `unknown` differ by exactly this.
  */
  const discloses = ({ tag, petIsLive }) => {
    if (!tag) return { result: "unknown", petId: null };
    if (tag.status !== "active") return { result: "inactive", petId: tag.petId };
    if (!petIsLive) return { result: "inactive", petId: tag.petId };
    return { result: "known", petId: tag.petId };
  };

  const found = compare(list, answers, discloses);
  if (found.length === 0) {
    console.error(
      "[self-test] FAILED — a rule that names archived animals produced no disagreement.\n" +
        "The comparison is not testing what it claims to.",
    );
    process.exit(2);
  }
  console.log(
    `[self-test] ok       a rule that names archived animals disagrees on ${found.length} case(s)`,
  );
}

const problems = compare(list, answers, resolveScanOutcome);

console.log(`Scan resolution, TypeScript vs resolve_scan: ${list.length} case(s) compared.\n`);

if (problems.length === 0) {
  for (const testCase of list) {
    const db = answers.get(testCase.key);
    console.log(
      `  ok    ${testCase.key.padEnd(18)} ${db.result}${db.petId ? " (names the animal)" : ""}`,
    );
  }
  console.log("\n  Both implementations answer every case the same way.");
  process.exit(0);
}

console.log(`  FAIL  ${problems.length} case(s) differ:\n`);
for (const problem of problems) console.log(`        ${problem}`);
console.log(
  "\nThe rule is written twice, once in TypeScript and once in PL/pgSQL. The SQL is\n" +
    "what runs in the pilot, so fix packages/domain/src/scan-contract.ts to match it —\n" +
    "unless the SQL is the half that is wrong, in which case fix the migration and say\n" +
    "so in its comment.",
);
process.exit(1);
