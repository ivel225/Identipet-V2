/**
 * Probe a RUNNING deployment from the outside, as a stranger would.
 *
 *   node scripts/check-deployment.mjs https://identipet.example.gov.ph
 *   node scripts/check-deployment.mjs --self-test
 *
 * Every other check in this repository reads source, a build, or a database
 * this machine can reach. None of them can answer the question that matters on
 * the morning of a pilot: is the thing now serving the public actually the
 * thing we tested?
 *
 * A deployment can be wrong in ways no local check sees. A proxy strips the
 * security headers. An environment variable is missing and the server is
 * serving fixtures. Somebody sets `IDENTIPET_E2E` to get a build out of the
 * door. The code is identical in all three cases, so only the live origin can
 * be asked.
 *
 * It sends NO credentials, on purpose. Everything below is what an
 * unauthenticated stranger sees, which is the surface that matters most: the
 * register holds household addresses, and the first rule of the brief is that
 * none of it is reachable without an account.
 *
 * Exit code 1 on any failure, so it can gate a release.
 */

const TIMEOUT_MS = 15_000;

/*
  Endpoints that must refuse an anonymous caller.

  Not an exhaustive list of routes — an exhaustive list would rot. These are
  the ones that return REGISTER DATA, which is the category worth probing: the
  summary counts, both register lists, both records, tag storage, and the map.
*/
const MUST_REFUSE = [
  "/api/summary",
  "/api/owners/search",
  "/api/owners/00000000-0000-4000-8000-000000000000",
  // A household's exact point — the most sensitive read a device can make.
  "/api/owners/00000000-0000-4000-8000-000000000000/location",
  "/api/barangays",
  "/api/pets/list",
  "/api/pets/00000000-0000-4000-8000-000000000000",
  "/api/pets/search?q=test",
  "/api/tags/stock",
  "/api/map/households?west=124.4&south=8.1&east=124.9&north=8.6",
  "/api/map/barangays",
  "/api/reports/owners",
  "/api/offline-register",
  "/api/sync-logs",
  "/api/sync/receipts",
];

/** Headers a deployment must still be sending once a proxy has been through. */
const REQUIRED_HEADERS = [
  "content-security-policy",
  "x-content-type-options",
  "referrer-policy",
  "x-frame-options",
];

/** Words that would only appear in a page if the server were serving fixtures. */
const FIXTURE_TELLS = ["Development session", "development role", "Role switcher"];

async function probe(url, { headers = {}, method = "GET" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers,
      method,
      redirect: "manual",
      signal: controller.signal,
    });
    return { status: response.status, headers: response.headers, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The checks, as pure functions of what came back, so the self-test can feed
 * them responses without a server.
 */
export const rules = {
  refusesAnonymously(path, status) {
    /*
      401 or 403 is the answer. A 200 is a disclosure; a redirect to sign-in is
      acceptable for a PAGE and not for an API route, which a phone calls and
      which would silently receive HTML.
    */
    if (status === 401 || status === 403) return null;
    if (status === 404) return null; // A record id that does not exist. Still no data.

    return `${path} answered ${status} to a caller with no credential — it must refuse.`;
  },

  leaksNoRegisterData(path, body) {
    /*
      A refusal that still carries rows is the failure this is really looking
      for: /api/map/households once returned 200 with every household's
      coordinates to an anonymous request.
    */
    const tells = ["barangayName", "ownerName", "contactNumber", "coordinates", "hasLiveTag"];
    const found = tells.filter((tell) => body.includes(tell));
    return found.length > 0 ? `${path} refused but its body mentions ${found.join(", ")}.` : null;
  },

  ignoresTheDevRoleHeader(status) {
    /*
      The header that grants a role to whoever sends it. It is gated on the
      data source and on the build mode, and a deployment serving fixtures by
      accident is exactly the case where both gates read the wrong way.
    */
    if (status === 200) {
      return "A request carrying x-identipet-dev-role: administrator was answered. That header must be ignored.";
    }
    return null;
  },

  carriesSecurityHeaders(headers) {
    const missing = REQUIRED_HEADERS.filter((name) => !headers.get(name));
    return missing.length > 0
      ? `Missing security header(s): ${missing.join(", ")}. A proxy or CDN may be stripping them.`
      : null;
  },

  isNotServingFixtures(body) {
    const found = FIXTURE_TELLS.filter((tell) => body.includes(tell));
    return found.length > 0
      ? `The sign-in page mentions ${found.join(", ")} — this deployment looks like it is serving fixture data.`
      : null;
  },
};

function selfTest() {
  const cases = [
    ["a 200 to an anonymous API call is caught", rules.refusesAnonymously("/x", 200), true],
    ["a 401 is accepted", rules.refusesAnonymously("/x", 401), false],
    [
      "a refusal carrying rows is caught",
      rules.leaksNoRegisterData("/x", '{"ownerName":"Aquino"}'),
      true,
    ],
    ["an ordinary refusal is accepted", rules.leaksNoRegisterData("/x", '{"error":"x"}'), false],
    ["an answered dev-role header is caught", rules.ignoresTheDevRoleHeader(200), true],
    ["a refused dev-role header is accepted", rules.ignoresTheDevRoleHeader(401), false],
    [
      "stripped headers are caught",
      rules.carriesSecurityHeaders(new Headers({ "x-frame-options": "DENY" })),
      true,
    ],
    ["a fixtures tell is caught", rules.isNotServingFixtures("Development session"), true],
  ];

  for (const [name, result, shouldFail] of cases) {
    const failed = result !== null;
    if (failed !== shouldFail) {
      console.error(`self-test: ${name} — expected ${shouldFail ? "a failure" : "a pass"}`);
      process.exit(1);
    }
  }

  console.log(
    "Self-test passed: every rule fires when it should and stays quiet when it should.\n",
  );
}

if (process.argv.includes("--self-test")) selfTest();

const origin = process.argv.find((arg) => arg.startsWith("http"));

if (!origin) {
  if (process.argv.includes("--self-test")) process.exit(0);
  console.error("Usage: node scripts/check-deployment.mjs https://your-deployment\n");
  process.exit(1);
}

const base = origin.replace(/\/$/, "");
const failures = [];

console.log(`Probing ${base} with no credentials.\n`);

for (const path of MUST_REFUSE) {
  try {
    const { status, body } = await probe(`${base}${path}`, {
      method: path === "/api/sync/receipts" ? "POST" : "GET",
    });
    const refusal = rules.refusesAnonymously(path, status);
    const leak = rules.leaksNoRegisterData(path, body);

    if (refusal) failures.push(refusal);
    if (leak) failures.push(leak);
    if (!refusal && !leak) console.log(`  ok   ${path} → ${status}`);
  } catch (error) {
    failures.push(`${path} could not be reached: ${error.message}`);
  }
}

try {
  const { status, headers, body } = await probe(`${base}/sign-in`);

  const stripped = rules.carriesSecurityHeaders(headers);
  const fixtures = rules.isNotServingFixtures(body);

  if (stripped) failures.push(stripped);
  if (fixtures) failures.push(fixtures);
  if (!stripped && !fixtures) console.log(`  ok   /sign-in → ${status}, headers intact`);
} catch (error) {
  failures.push(`/sign-in could not be reached: ${error.message}`);
}

try {
  const { status } = await probe(`${base}/api/summary`, {
    headers: { "x-identipet-dev-role": "administrator" },
  });

  const forged = rules.ignoresTheDevRoleHeader(status);
  if (forged) failures.push(forged);
  else console.log(`  ok   forged dev-role header → ${status}`);
} catch (error) {
  failures.push(`the dev-role probe could not be reached: ${error.message}`);
}

console.log("");

if (failures.length > 0) {
  console.error("This deployment is not safe to hand to staff:\n");
  for (const failure of failures) console.error(`  ✖ ${failure}`);
  console.error("\nSee DEPLOYMENT.md. Do not announce the URL until these are clear.");
  process.exit(1);
}

console.log("Nothing in the register is reachable without an account, and the headers survived.");
console.log(
  "\nThis proves what a STRANGER sees. It says nothing about whether a signed-in\n" +
    "field officer sees the right subset — that is `pnpm check:db`, against the database.",
);
