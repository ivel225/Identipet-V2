/**
 * Find negative assertions that can never fail.
 *
 * `expect(x).not.toContain("Mabini Street")` looks like a privacy guarantee.
 * It stops being one the moment nothing in the system says "Mabini Street" any
 * more — the assertion still passes, forever, while proving nothing. That
 * happened here: changing the pilot area's fixture addresses silently turned a
 * check that the map popup does not leak a household's address into a check
 * that a string absent from the entire codebase is absent from one response.
 *
 * Nothing failed. Nothing could have.
 *
 * This script looks for the same shape everywhere else. For each
 * `not.toContain("literal")` it asks whether that literal appears anywhere
 * OTHER than the assertion itself — in application source, in fixtures, or
 * elsewhere in the same spec (which covers a value the test creates at
 * runtime). A literal that appears nowhere else is asserting the absence of
 * something that cannot be present.
 *
 *   node scripts/check-negative-assertions.mjs
 *   node scripts/check-negative-assertions.mjs --self-test
 *
 * It reports what it could NOT check, too. A regex or an interpolated string
 * cannot be resolved statically, and quietly skipping those would make a clean
 * run mean less than it appears to.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Literals that are SUPPOSED to exist nowhere.
 *
 * A guard against a value the system must never produce is legitimately
 * unfindable. Each entry needs a reason, so this cannot quietly become the
 * place failures are sent to be forgotten.
 */
const ALLOWED_ABSENT = new Map([
  [
    "SUPABASE_SERVICE_ROLE_KEY",
    "a regression guard: this name appearing in browser-delivered JavaScript is the leak itself",
  ],
  ["service_role", "same — the substring catches the key's own value as well as the variable name"],
  ["SUPABASE_DB_URL", "same: a direct database URL must never be compiled into the client bundle"],
  [
    "text/html",
    "the MapLibre worker must be served as JavaScript; an HTML body here is the silent 404 that leaves the map blank",
  ],
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if ([".ts", ".tsx", ".json", ".mjs"].includes(extname(entry))) out.push(full);
  }
  return out;
}

/** Every place a literal could legitimately come from. */
function haystack() {
  const files = [
    ...walk(join(root, "src")),
    ...walk(join(root, "..", "..", "packages", "domain", "src")),
  ];
  return files.map((f) => readFileSync(f, "utf8")).join("\n");
}

/**
 * Can the application produce this string?
 *
 * A plain literal has to appear in the source. An attribute assertion does not:
 * `data-registration-status="verified"` is assembled at render time from
 * `data-registration-status={status}` and a status value, so neither half is
 * ever written out together. Grounding it on both halves separately keeps the
 * useful check — a made-up attribute or an impossible value still fails —
 * without rejecting the correct way to write the assertion.
 */
function producible(literal, appSource) {
  if (appSource.includes(literal)) return true;

  const attribute = literal.match(/^([a-zA-Z][\w-]*)="([^"]*)"$/);
  if (attribute) {
    const [, name, value] = attribute;
    return appSource.includes(name) && appSource.includes(value);
  }

  return false;
}

const NEGATIVE = /\.not\.to(Contain|ContainText|Match)\(\s*(.+?)\s*\)/g;

function scanSpec(path, source, appSource) {
  const findings = [];
  const text = readFileSync(path, "utf8");

  for (const match of text.matchAll(NEGATIVE)) {
    const raw = match[2];
    const line = text.slice(0, match.index).split("\n").length;

    // A regex or an interpolated string cannot be resolved without running it.
    if (raw.startsWith("/") || raw.includes("${") || raw.startsWith("[")) {
      findings.push({ path, line, raw, verdict: "unchecked" });
      continue;
    }

    const literal = raw.match(/^["'`](.*)["'`]$/s)?.[1];
    if (literal === undefined) {
      findings.push({ path, line, raw, verdict: "unchecked" });
      continue;
    }

    if (ALLOWED_ABSENT.has(literal)) {
      findings.push({ path, line, raw: literal, verdict: "allowed" });
      continue;
    }

    // Everywhere except this one occurrence: the app, and the rest of the spec.
    const elsewhereInSpec = text.split(literal).length - 1 > 1;

    findings.push({
      path,
      line,
      raw: literal,
      verdict: producible(literal, appSource) || elsewhereInSpec ? "grounded" : "vacuous",
    });
  }

  return findings;
}

if (process.argv.includes("--self-test")) {
  // Two synthetic specs against a synthetic app, so the rule is shown to fire
  // and shown not to fire. A check that cannot fail is the thing this file is
  // about, and it would be absurd for it to be one.
  const APP =
    'const address = "11 Corrales Avenue"; <Badge data-status={status}>; type S = "verified";';

  const cases = [
    {
      name: "flags a literal that exists nowhere",
      spec: 'expect(body).not.toContain("Mabini Street");',
      expect: "vacuous",
    },
    {
      name: "accepts a literal the app can produce",
      spec: 'expect(body).not.toContain("Corrales Avenue");',
      expect: "grounded",
    },
    {
      name: "accepts a literal the spec itself creates",
      spec: 'const secret = "GPS-1.234";\nexpect(body).not.toContain("GPS-1.234");',
      expect: "grounded",
    },
    {
      name: "grounds an attribute assembled at render time",
      spec: `expect(html).not.toContain('data-status="verified"');`,
      expect: "grounded",
    },
    {
      name: "still flags an attribute whose value nothing produces",
      spec: `expect(html).not.toContain('data-status="teleported"');`,
      expect: "vacuous",
    },
    {
      name: "reports a regex as unchecked rather than passing it",
      spec: "expect(body).not.toMatch(/12[01]\\.\\d{3}/);",
      expect: "unchecked",
    },
    {
      name: "reports an interpolated string as unchecked",
      spec: "expect(body).not.toContain(`${label}Dog`);",
      expect: "unchecked",
    },
  ];

  let failures = 0;
  const tmp = join(root, "scripts", ".negative-selftest.tmp.ts");
  const { writeFileSync, rmSync } = await import("node:fs");

  for (const c of cases) {
    writeFileSync(tmp, c.spec);
    const [finding] = scanSpec(tmp, c.spec, APP);
    const got = finding?.verdict ?? "none";
    const ok = got === c.expect;
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${c.name} (${got})`);
    if (!ok) failures += 1;
  }
  rmSync(tmp, { force: true });

  console.log(
    failures === 0
      ? "\nThe rule fires when it should, and not when it should not."
      : `\n${failures} self-test failure(s).`,
  );
  process.exit(failures === 0 ? 0 : 1);
}

const appSource = haystack();
const specs = readdirSync(join(root, "e2e"))
  .filter((f) => f.endsWith(".spec.ts"))
  .map((f) => join(root, "e2e", f));

const all = specs.flatMap((p) => scanSpec(p, null, appSource));

const vacuous = all.filter((f) => f.verdict === "vacuous");
const unchecked = all.filter((f) => f.verdict === "unchecked");
const grounded = all.filter((f) => f.verdict === "grounded");
const allowed = all.filter((f) => f.verdict === "allowed");

console.log(
  `${all.length} negative assertion(s): ${grounded.length} grounded, ${allowed.length} allowed-absent, ${unchecked.length} not statically checkable, ${vacuous.length} vacuous.\n`,
);

if (unchecked.length > 0) {
  console.log("Not statically checkable — a regex or an interpolated value:");
  for (const f of unchecked) {
    console.log(`  ${f.path.replace(root, ".")}:${f.line}  ${f.raw}`);
  }
  console.log("");
}

if (vacuous.length === 0) {
  console.log(
    "Every checkable negative assertion names something the system can actually produce.",
  );
  process.exit(0);
}

console.error(
  "These assert the absence of a string that appears nowhere else, so they cannot fail:\n",
);
for (const f of vacuous) {
  console.error(
    `  ${f.path.replace(root, ".")}:${f.line}  not.toContain(${JSON.stringify(f.raw)})`,
  );
}
console.error(
  "\nEither point them at a value the system really produces, or add them to ALLOWED_ABSENT with a reason.",
);
process.exit(1);
