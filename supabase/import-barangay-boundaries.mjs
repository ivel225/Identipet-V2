/**
 * Loading real barangay boundaries into `public.barangays.boundary`.
 *
 *   node supabase/import-barangay-boundaries.mjs --self-test
 *   node supabase/import-barangay-boundaries.mjs path/to/barangays.geojson
 *   node supabase/import-barangay-boundaries.mjs path/to/barangays.geojson --apply
 *
 * ## What this is for NOW
 *
 * Geometry is loaded. Migration 022 carries the NAMRIA/PSA COD-AB admin-4
 * outlines for all eighty barangays, generated from
 * `supabase/reference/psgc-cdo-barangay-boundaries.geojson`, and the map draws
 * them. So this script is no longer the path to a table with nothing in it; it
 * is the path to REPLACING what is there, and the reason to run it is precise.
 *
 * The loaded outlines are simplified. Measured over their 1,858 edges: median
 * 230 m, 95th percentile 1.17 km, longest a 7.83 km straight line, where a real
 * boundary follows a river or a ridge. They tile the city with no gaps and no
 * overlaps — that was checked in PostGIS, not assumed — which makes them fine
 * for drawing districts and NOT fine for deciding whether a particular
 * household is inside one. `is_within_pilot_area()` is therefore still called
 * by nothing.
 *
 * Feed this survey-precision boundaries from the city government's own GIS
 * office and that changes. Until then, **this file does not and will not
 * invent geometry**, and neither should anybody feeding it: these lines decide
 * whether a real household's registration counts as inside the pilot, and a
 * plausible-looking polygon drawn from nothing would refuse people who live on
 * the wrong side of a line that exists in no gazetteer. The 230 m figure above
 * is exactly why the loaded set is described as indicative rather than
 * authoritative.
 *
 * ## What it does
 *
 * Reads a GeoJSON FeatureCollection, matches each feature to a seeded barangay
 * by code or name, validates the geometry hard, and reports what WOULD be
 * written. Nothing is written without `--apply`.
 *
 * ## Why a partial import is refused by default
 *
 * The moment one active barangay has geometry, `is_within_pilot_area()` stops
 * failing closed and starts answering — and it answers FALSE for every point in
 * the barangays that still have none. So a half-loaded table is worse than an
 * empty one: it silently turns "validation is off" into "validation refuses
 * three quarters of the pilot". `--allow-partial` exists for somebody who knows
 * that and wants it anyway; it is not the default because the failure is quiet.
 *
 * ## Enabling the check is a separate decision
 *
 * Loading geometry does not switch validation on: nothing in the application
 * calls `is_within_pilot_area()` yet, deliberately. Whether an out-of-area
 * capture is refused, flagged for review, or merely recorded is a question for
 * the office running the pilot — a household near a boundary, or one whose GPS
 * fix is fifty metres out, must not be turned away by arithmetic. See
 * HANDOFF §10.11.
 */

import { execFileSync, execSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * The barangays a file is matched against, for the SELF-TEST only.
 *
 * A real run reads the list from the database — see `activeCodes` — because
 * that is the list the geometry has to cover, and it has already changed once:
 * migration 006 seeded four pilot barangays and migration 020 added the other
 * seventy-six. A hardcoded four would report "4 of 4 found" against a file
 * holding the whole city and call a partial import complete, which is the one
 * mistake the partial-import guard exists to prevent.
 *
 * The self-test runs inside `pnpm verify`, which must work without Docker, so
 * it cannot ask the database — and the shapes it checks (a Point where a
 * polygon belongs, a transposed coordinate, a duplicate) do not depend on how
 * many barangays exist.
 */
const SELF_TEST_EXPECTED = ["CDO-CARMEN", "CDO-LAPASAN", "CDO-MACASANDIG", "CDO-KAUSWAGAN"];

/** Active barangay codes, from the running database. */
function activeCodes(containerName) {
  const out = execFileSync(
    "docker",
    [
      "exec",
      containerName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-tAc",
      "select code from public.barangays where active order by code;",
    ],
    { encoding: "utf8" },
  );

  const codes = out
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (codes.length === 0) {
    console.error("The barangays table holds no active rows.\n  npx supabase db reset\n");
    process.exit(2);
  }
  return codes;
}

/**
 * Cagayan de Oro's rough envelope, as a sanity bound.
 *
 * Not a boundary check — it is a "did somebody hand us the wrong country's
 * file" check. A GeoJSON with latitude and longitude transposed, or a national
 * dataset that was never filtered, lands far outside this and is worth
 * refusing loudly rather than loading.
 *
 * The southern edge was 8.2°N, guessed, and the first real file refused two
 * coordinates because of it: the NAMRIA/PSA outline reaches 8.1944°N in the
 * upland barangays. A sanity bound that rejects the authoritative source is
 * not a sanity bound. It now matches CITY_BOUNDS in
 * `apps/web/src/components/map/config.ts`, which is the envelope the maps
 * already refuse to pan outside — one description of how big the city is,
 * rather than two that disagree by a barangay. Both were tightened to the real
 * city outline when migration 034 loaded the v03 release, whose southernmost
 * vertex is at 8.1601°N; `tests/unit/city-envelope.test.ts` holds them equal.
 */
const CITY_BOUNDS = { west: 124.43, east: 124.83, south: 8.13, north: 8.55 };

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Every coordinate pair in a Polygon or MultiPolygon, flattened. */
function coordinatesOf(geometry) {
  if (geometry.type === "Polygon") return geometry.coordinates.flat();
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat(2);
  return null;
}

/**
 * What is wrong with one feature, or nothing.
 *
 * Returns a list rather than throwing on the first problem, so somebody fixing
 * an export sees everything wrong with it in one run instead of one item per
 * attempt.
 */
export function problemsWithFeature(feature, index) {
  const problems = [];
  const where = `feature ${index}`;

  const properties = feature?.properties ?? {};
  const key = properties.code ?? properties.PSGC ?? properties.psgc ?? properties.name;
  if (!key) {
    problems.push(`${where}: has no \`code\`, \`PSGC\` or \`name\` to match a barangay by`);
  }

  const geometry = feature?.geometry;
  if (!geometry) {
    problems.push(`${where}: has no geometry`);
    return problems;
  }

  /*
    MultiPolygon or Polygon only. The column is `geography(MultiPolygon, 4326)`,
    and a Point or LineString would be silently rejected by PostGIS later with a
    message about a type mismatch rather than about the file.
  */
  if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") {
    problems.push(`${where}: geometry is ${geometry.type}; only Polygon and MultiPolygon fit`);
    return problems;
  }

  const coordinates = coordinatesOf(geometry);
  if (!coordinates || coordinates.length === 0) {
    problems.push(`${where}: geometry has no coordinates`);
    return problems;
  }

  for (const pair of coordinates) {
    if (!Array.isArray(pair) || pair.length < 2) {
      problems.push(`${where}: a coordinate is not a [longitude, latitude] pair`);
      break;
    }
    const [longitude, latitude] = pair;
    if (typeof longitude !== "number" || typeof latitude !== "number") {
      problems.push(`${where}: a coordinate is not numeric`);
      break;
    }
    /*
      Longitude first. This is the mistake the schema has a whole function to
      prevent for household points — `make_household_point`, longitude FIRST —
      and a transposed boundary file would put Cagayan de Oro in the Pacific
      without any individual number looking wrong.
    */
    if (
      longitude < CITY_BOUNDS.west ||
      longitude > CITY_BOUNDS.east ||
      latitude < CITY_BOUNDS.south ||
      latitude > CITY_BOUNDS.north
    ) {
      problems.push(
        `${where}: coordinate [${longitude}, ${latitude}] is outside Cagayan de Oro's envelope ` +
          `(${CITY_BOUNDS.west}–${CITY_BOUNDS.east}E, ${CITY_BOUNDS.south}–${CITY_BOUNDS.north}N). ` +
          "Either this is not the right city's file, or longitude and latitude are transposed.",
      );
      break;
    }
  }

  return problems;
}

/** Which seeded barangay a feature is for, by code then by name. */
export function matchBarangay(feature, expected) {
  const properties = feature?.properties ?? {};
  const code = String(properties.code ?? properties.PSGC ?? properties.psgc ?? "").toUpperCase();
  if (expected.includes(code)) return code;

  const name = String(properties.name ?? "")
    .toUpperCase()
    .replace(/^BARANGAY\s+/, "")
    .trim();
  const byName = expected.find((c) => c.replace(/^CDO-/, "") === name);
  return byName ?? null;
}

/** Everything wrong with a whole file, plus what it would load. */
export function inspect(collection, expected) {
  const problems = [];
  const matched = new Map();

  if (collection?.type !== "FeatureCollection" || !Array.isArray(collection.features)) {
    return { problems: ["not a GeoJSON FeatureCollection"], matched };
  }
  if (collection.features.length === 0) {
    return { problems: ["the FeatureCollection is empty"], matched };
  }

  collection.features.forEach((feature, index) => {
    problems.push(...problemsWithFeature(feature, index));

    const code = matchBarangay(feature, expected);
    if (!code) {
      /*
        Not an error. A national or city-wide file will hold barangays outside
        the pilot, and skipping them is the correct behaviour — but it is
        reported, because "loaded 0 of 4" with no explanation is the shape of a
        file whose property names do not match.
      */
      return;
    }
    if (matched.has(code)) {
      problems.push(`${code}: appears more than once in the file`);
      return;
    }
    matched.set(code, feature.geometry);
  });

  return { problems, matched };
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
    console.error("No supabase_db_* container is running.\n  npx supabase start\n");
    process.exit(2);
  }
  return name;
}

function apply(matched, name) {
  const statements = ["begin;"];

  for (const [code, geometry] of matched) {
    const json = JSON.stringify(geometry).replace(/'/g, "''");
    /*
      Forced to MultiPolygon. The column is typed MultiPolygon and a source
      file may legitimately carry a single Polygon for a barangay that is one
      piece; `ST_Multi` makes that fit without the caller having to know.
    */
    statements.push(
      `update public.barangays
          set boundary = extensions.ST_Multi(
                extensions.ST_GeomFromGeoJSON('${json}')
              )::extensions.geography(MultiPolygon, 4326)
        where code = '${code}';`,
    );
  }

  statements.push(
    "select code, name, boundary is not null as has_boundary from public.barangays order by code;",
    "commit;",
  );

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
  return out;
}

// ---------------------------------------------------------------------------

if (process.argv.includes("--self-test")) {
  /*
    A loader that cannot refuse a bad file is a loader that will one day put a
    Point, a duplicate, or another country's polygon into the column that
    decides whether households are inside the pilot.
  */
  const square = (west, south, east, north) => ({
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ],
  });

  const good = {
    type: "FeatureCollection",
    features: [{ properties: { code: "CDO-CARMEN" }, geometry: square(124.6, 8.47, 124.62, 8.49) }],
  };
  const goodResult = inspect(good, SELF_TEST_EXPECTED);
  if (goodResult.problems.length !== 0 || goodResult.matched.size !== 1) {
    fail(`[self-test] FAILED — a valid feature was rejected: ${goodResult.problems.join("; ")}`);
  }

  const cases = [
    ["not a collection", { type: "Feature" }],
    ["an empty collection", { type: "FeatureCollection", features: [] }],
    [
      "a Point where a polygon belongs",
      {
        type: "FeatureCollection",
        features: [
          {
            properties: { code: "CDO-CARMEN" },
            geometry: { type: "Point", coordinates: [124.6, 8.48] },
          },
        ],
      },
    ],
    [
      "transposed longitude and latitude",
      {
        type: "FeatureCollection",
        features: [
          { properties: { code: "CDO-CARMEN" }, geometry: square(8.47, 124.6, 8.49, 124.62) },
        ],
      },
    ],
    [
      "another city's polygons",
      {
        type: "FeatureCollection",
        features: [
          { properties: { code: "CDO-CARMEN" }, geometry: square(120.9, 14.5, 121.0, 14.6) },
        ],
      },
    ],
    [
      "a feature with nothing to match on",
      {
        type: "FeatureCollection",
        features: [{ properties: {}, geometry: square(124.6, 8.47, 124.62, 8.49) }],
      },
    ],
    [
      "the same barangay twice",
      {
        type: "FeatureCollection",
        features: [
          { properties: { code: "CDO-CARMEN" }, geometry: square(124.6, 8.47, 124.62, 8.49) },
          { properties: { code: "CDO-CARMEN" }, geometry: square(124.63, 8.47, 124.64, 8.49) },
        ],
      },
    ],
  ];

  for (const [what, collection] of cases) {
    if (inspect(collection, SELF_TEST_EXPECTED).problems.length === 0) {
      fail(`[self-test] FAILED — ${what} was accepted.`);
    }
  }

  // And a name, rather than a code, still matches.
  const byName = {
    type: "FeatureCollection",
    features: [
      { properties: { name: "Barangay Lapasan" }, geometry: square(124.66, 8.48, 124.67, 8.49) },
    ],
  };
  if (!inspect(byName, SELF_TEST_EXPECTED).matched.has("CDO-LAPASAN")) {
    fail("[self-test] FAILED — a feature named 'Barangay Lapasan' did not match CDO-LAPASAN.");
  }

  console.log(`[self-test] ok       ${cases.length} bad files refused, and both match paths work`);
  if (process.argv.length === 3) process.exit(0);
}

const path = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (!path) {
  console.log(
    "Usage: node supabase/import-barangay-boundaries.mjs <barangays.geojson> [--apply] [--allow-partial]\n\n" +
      "Reports what would be loaded. Writes nothing without --apply.\n" +
      "The geometry must come from an authoritative source — see the header of this file.\n",
  );
  process.exit(0);
}

let collection;
try {
  collection = JSON.parse(readFileSync(path, "utf8"));
} catch (error) {
  fail(`Could not read ${path} as JSON: ${error.message}`);
}

const containerName = container();
const expected = activeCodes(containerName);
const { problems, matched } = inspect(collection, expected);

console.log(`${path}\n`);

/*
  Only the misses are listed now that the whole city is in the table. Eighty
  "ok" lines is a wall somebody scrolls past; the barangays WITHOUT geometry are
  what the next action depends on.
*/
const missing = expected.filter((code) => !matched.has(code));
for (const code of missing) console.log(`  MISS  ${code}`);
console.log(
  `\n  ${matched.size} of ${expected.length} active barangays found` +
    `${missing.length > 0 ? `, ${missing.length} without geometry` : ""}.`,
);

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

if (matched.size < expected.length && !process.argv.includes("--allow-partial")) {
  console.error(
    "\nRefusing to load a partial set.\n\n" +
      "`is_within_pilot_area()` fails closed only while NO active barangay has geometry. Give one\n" +
      "of them a boundary and it starts answering — and it answers FALSE for every point in the\n" +
      "barangays that still have none, which turns 'validation is off' into 'validation refuses\n" +
      "most of the pilot' with nothing announcing the change.\n\n" +
      "Load every active barangay, deactivate the ones you have no geometry for, or pass\n" +
      "--allow-partial if you know that and want it anyway.",
  );
  process.exit(1);
}

if (!process.argv.includes("--apply")) {
  console.log("\nNothing written. Re-run with --apply to load these boundaries.");
  process.exit(0);
}

console.log(`
${apply(matched, containerName)}`);
console.log(
  "Loaded. Note that this does NOT switch pilot-area validation on: nothing in the\n" +
    "application calls is_within_pilot_area() yet, and whether an out-of-area capture is\n" +
    "refused, flagged, or merely recorded is a decision for the office. See HANDOFF §10.11.",
);
