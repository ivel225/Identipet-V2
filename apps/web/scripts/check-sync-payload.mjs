/**
 * A field the offline path silently drops.
 *
 * `apply_sync_operation` reads a JSON payload key by key, in PL/pgSQL. The
 * payload schemas it consumes — `ownerInputSchema`, `petInputSchema`,
 * `householdLocationSchema` — are the SAME ones the web forms use. So adding a
 * field to a form adds it to the sync contract automatically, and the mobile
 * app will happily queue it, and the function will not read it.
 *
 * Nothing fails. The record syncs, the operation is marked applied, and the
 * new field is simply absent on everything captured in the field — while the
 * identical form on a desk saves it correctly. That is data collected at a
 * doorstep, quietly discarded, with a green tick.
 *
 * The compiler cannot see it: one side is a Zod object and the other is a
 * string of SQL. No test covers it either, because the end-to-end suite runs
 * on fixtures, whose sync path is TypeScript and reads whatever it is given.
 *
 *   node scripts/check-sync-payload.mjs
 *   node scripts/check-sync-payload.mjs --self-test
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const SCHEMAS = join(root, "../../packages/domain/src/schemas.ts");
const CONTRACT = join(root, "../../packages/domain/src/sync-contract.ts");
const MIGRATIONS = join(root, "../../supabase/migrations");

/** The schemas that travel as `payload` in a sync operation. */
const PAYLOAD_SCHEMAS = ["ownerInputSchema", "petInputSchema", "householdLocationSchema"];
const PHASE_TWO_SCHEMAS = [
  "unresolvedOfflineScanPayloadSchema",
  "petUpdatePayloadSchema",
  "ownerUpdatePayloadSchema",
  "archivePayloadSchema",
];

/**
 * Fields the function deliberately does not read from the payload, and why.
 *
 * Each needs a reason. Without that this list is just the place failures go to
 * be silenced, and the check becomes a formality that always passes.
 */
const NOT_FROM_PAYLOAD = new Map([
  [
    "householdLocationSchema.consentGiven",
    "required by per-item API validation as z.literal(true). " +
      "The timestamp stored by the database comes from the operation's capturedAt.",
  ],
  [
    "petInputSchema.ownerId",
    "resolved on the OPERATION instead — offline, a pet's household may have no " +
      "server id yet, so apply_sync_operation takes it from ownerId or " +
      "ownerClientOperationId and never from the payload",
  ],
]);

/** Field names declared in a Zod object literal, in declaration order. */
function schemaFields(source, name) {
  const start = source.indexOf(`export const ${name}`);
  if (start === -1) return null;

  const declaration = /^export const \w+ = z\s*\.(?:object|strictObject)\(\{/.exec(
    source.slice(start),
  );
  const open = declaration ? start + declaration[0].length - 1 : -1;
  if (open === -1) return null;

  // Walk braces from the object literal's `{` so a nested object cannot end it.
  let depth = 0;
  let end = -1;
  for (let i = source.indexOf("{", open); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;

  const body = source.slice(open, end);

  /*
    Top-level keys only: a `message:` inside a nested z.enum({...}) is not a
    field. Depth is tracked so anything inside a nested brace is skipped.
  */
  const fields = [];
  let nest = 0;
  for (const line of body.split("\n")) {
    const before = nest;
    for (const ch of line) {
      if (ch === "{") nest++;
      else if (ch === "}") nest--;
    }
    if (before !== 1) continue;

    const m = /^\s+(\w+):/.exec(line);
    if (m) fields.push(m[1]);
  }

  return fields;
}

/** Payload keys the PL/pgSQL function reads. */
function payloadKeysRead(sql) {
  const keys = new Set();
  for (const m of sql.matchAll(/(?:p_payload|v_after|v_patch)\s*->>?\s*'(\w+)'/g)) keys.add(m[1]);
  return keys;
}

if (process.argv.includes("--self-test")) {
  const schemaSource = `
export const petInputSchema = z.object({
  ownerId: z.uuid("Select the owner"),
  name: requiredText("Pet name", 80),
  species: z.enum(["dog", "cat"], { message: "Select a species" }),
  breed: optionalText(80),
});
`;

  const cases = [
    {
      name: "reads the declared fields of a schema",
      run: () => {
        const f = schemaFields(schemaSource, "petInputSchema");
        return (
          f?.length === 4 && f.includes("ownerId") && f.includes("species") && f.includes("breed")
        );
      },
    },
    {
      name: "does not mistake a nested option for a field",
      run: () => !schemaFields(schemaSource, "petInputSchema")?.includes("message"),
    },
    {
      name: "reads payload keys out of PL/pgSQL",
      run: () => {
        const k = payloadKeysRead("(p_payload ->> 'name'), nullif(p_payload ->> 'breed', '')");
        return k.has("name") && k.has("breed") && k.size === 2;
      },
    },
    {
      name: "notices a field the function never reads",
      run: () => {
        const declared = schemaFields(schemaSource, "petInputSchema");
        const read = payloadKeysRead("p_payload ->> 'name'");
        return declared.filter((f) => !read.has(f)).includes("breed");
      },
    },
    {
      name: "an unknown schema name is a failure, not an empty pass",
      run: () => schemaFields(schemaSource, "noSuchSchema") === null,
    },
  ];

  let bad = 0;
  for (const c of cases) {
    let ok = false;
    try {
      ok = c.run() === true;
    } catch {
      ok = false;
    }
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

const sql = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith(".sql"))
  .map((f) => readFileSync(join(MIGRATIONS, f), "utf8"))
  .join("\n");

const source = [SCHEMAS, CONTRACT].map((file) => readFileSync(file, "utf8")).join("\n");
const apply =
  /create or replace function public\.apply_sync_operation_with_receipt\([\s\S]*?\$fn\$([\s\S]*?)\$fn\$/.exec(
    sql,
  );
const read = payloadKeysRead(apply?.[1] ?? "");
const phaseTwo =
  /create or replace function public\.apply_sync_operation_v2\([\s\S]*?\$fn\$([\s\S]*?)\$fn\$/.exec(
    sql,
  );
const readPhaseTwo = payloadKeysRead(phaseTwo?.[1] ?? "");

if (read.size === 0 || readPhaseTwo.size === 0) {
  console.error(
    "No payload key reads found in one of the sync apply functions. The function has\n" +
      "moved or been renamed, and this check is looking at nothing.",
  );
  process.exit(1);
}

const problems = [];
let checked = 0;

for (const name of [...PAYLOAD_SCHEMAS, ...PHASE_TWO_SCHEMAS]) {
  const declared = schemaFields(source, name);

  if (declared === null || declared.length === 0) {
    problems.push(
      `${name}: could not be parsed out of the shared schemas or sync contract.\n` +
        "    Renamed, or its declaration style changed. Either way this check\n" +
        "    is no longer reading it, which is not the same as it being fine.",
    );
    continue;
  }

  for (const field of declared) {
    const key = `${name}.${field}`;
    if (NOT_FROM_PAYLOAD.has(key)) continue;

    checked++;

    if (!(PHASE_TWO_SCHEMAS.includes(name) ? readPhaseTwo : read).has(field)) {
      problems.push(
        `${key} is never read by apply_sync_operation.\n` +
          "    Anything captured offline loses this field silently — the operation\n" +
          "    still reports applied. Read it in the function, or add it to\n" +
          "    NOT_FROM_PAYLOAD with the reason it does not belong in the payload.",
      );
    }
  }
}

console.log(
  `Checked ${checked} payload field(s) across ${PAYLOAD_SCHEMAS.length + PHASE_TWO_SCHEMAS.length} schema(s) ` +
    `against ${read.size} original and ${readPhaseTwo.size} phase 2 keys.`,
);

if (problems.length) {
  console.error("\nFields the offline path would drop:\n");
  for (const p of problems) console.error(`  ${p}\n`);
  process.exit(1);
}

console.log("\nEvery sync payload field is read by the function that applies it.");
