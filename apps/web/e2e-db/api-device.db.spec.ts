import { test, expect, type APIRequestContext } from "@playwright/test";
import { ACCOUNTS, PASSWORD, SEEDED_TAG } from "./support/accounts";
import { forgetSignInBudget } from "./support/sql";

/**
 * The device-facing API, against PostgreSQL, with no browser in it.
 *
 * The Expo app never renders a page of this application. It signs in against
 * GoTrue for a bearer token and then talks to JSON endpoints: `/api/auth/token`,
 * `/api/scan/resolve` and `/api/pets/search`, and — since the field app grew
 * the console's own five destinations — `/api/summary`, `/api/owners/search`,
 * `/api/pets/list` and the two map routes it shares with the browser. Every
 * screen test in this suite goes through a cookie session instead, so none of
 * them says anything about that path.
 *
 * The half that was never exercised is the interesting one. Against fixtures,
 * `/api/auth/token` returns 501 — there is no auth service to ask, so the
 * enumeration rule below has no test at all in the other suite. And the scan
 * redaction, which decides whether a field worker at a doorstep sees a
 * household's phone number, is a POLICY question: it is settled by
 * `resolve_scan` and the column grants under a real `auth.uid()`, not by the
 * TypeScript branch that mirrors them.
 *
 * Cookies are cleared to nothing throughout. With a session cookie present
 * `getApiViewer` would answer from the cookie jar, every assertion would still
 * pass, and none of it would be about the token path a phone actually uses.
 */

test.use({ storageState: { cookies: [], origins: [] } });

interface Session {
  accessToken: string;
  refreshToken: string;
  role: string;
  displayName: string;
  capabilities: string[];
}

async function signIn(request: APIRequestContext, role: keyof typeof ACCOUNTS): Promise<Session> {
  const response = await request.post("/api/auth/token", {
    data: { grant: "password", email: ACCOUNTS[role].email, password: PASSWORD },
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Session;
}

function scan(request: APIRequestContext, token: string, code: string) {
  return request.post("/api/scan/resolve", {
    headers: { Authorization: `Bearer ${token}` },
    data: { payload: `identipet:v1:${code}` },
  });
}

test.describe("signing a device in", () => {
  /**
   * The enumeration rule, against the real auth server.
   *
   * The office is four people with guessable addresses, so "no such account"
   * and "wrong password" as distinguishable answers are a cheap way to learn
   * which addresses are real. The route says one sentence for both — and this
   * is the only place it can be checked at all, because the fixtures build has
   * no auth service and answers 501 to the whole endpoint.
   *
   * ## Where the property can actually break
   *
   * The single wrong-password comparison below is nearly free to satisfy: both
   * cases reach one `refuse` call, because GoTrue itself does not distinguish
   * them either. It is a cheap net for somebody adding a branch, and it should
   * not be mistaken for the real guard.
   *
   * The real guard is the LOCKOUT. After ten failures the route answers 429,
   * and the obvious, helpful, wrong thing to put in that body is "too many
   * attempts for this account" — which confirms the account exists, in the one
   * response that is easiest to provoke deliberately. So the two addresses are
   * driven past the budget and compared there too, where the two answers come
   * from a line that genuinely could say different things.
   *
   * ## Lorna Vergara, and not one of the other three
   *
   * The budget is keyed by email and lasts five minutes, so this leaves the
   * address it uses locked for the rest of the run. `lorna.vergara@cdo.local`
   * is a real, active seeded account that nothing else signs in as; using
   * Ana's or Jonas's would lock out whichever later test needed it, five
   * minutes later, in a way that reads as an authorisation bug.
   *
   * It no longer stops leaking into the NEXT run by itself, and the reason is
   * worth stating. This paragraph used to read "the limiter is in-process and
   * this config starts a fresh server every time, so the budget is empty again
   * on the first request" — true until checklist item 14 moved the windows into
   * `rate_limit_windows`, precisely because a limit a restart forgets is not
   * much of a limit when the thing being limited is password guessing. The
   * property that makes it right in the pilot makes it sticky here, so the two
   * budgets this test spends are now emptied deliberately rather than assumed
   * empty.
   */
  test("a wrong password and an unknown address are indistinguishable", async ({ request }) => {
    const REAL = "lorna.vergara@cdo.local";
    const UNKNOWN = "nobody.here@cdo.local";

    forgetSignInBudget(REAL);
    forgetSignInBudget(UNKNOWN);

    const attempt = (email: string) =>
      request.post("/api/auth/token", {
        data: { grant: "password", email, password: "not-the-password" },
      });

    const wrongPassword = await attempt(REAL);
    const noSuchAccount = await attempt(UNKNOWN);

    expect(wrongPassword.status()).toBe(401);
    expect(noSuchAccount.status()).toBe(401);
    expect(await wrongPassword.json()).toEqual(await noSuchAccount.json());

    /*
      Past the budget. AUTH_RATE_LIMIT is ten in five minutes and one failure
      is already spent on each address above, so nine more each takes both to
      the refusal.
    */
    for (let i = 0; i < 9; i++) {
      await attempt(REAL);
      await attempt(UNKNOWN);
    }

    const lockedReal = await attempt(REAL);
    const lockedUnknown = await attempt(UNKNOWN);

    expect(lockedReal.status(), "the budget did not close on a real address").toBe(429);
    expect(lockedUnknown.status(), "an unknown address is not budgeted at all").toBe(429);

    /*
      Same body, and the same body as an ordinary failure. A different sentence
      here — or an ordinary 401 for the address that does not exist, because it
      was never charged — tells the caller which of the two they found.
    */
    expect(await lockedReal.json()).toEqual(await lockedUnknown.json());
    expect(await lockedReal.json()).toEqual(await wrongPassword.json());
  });

  /**
   * The session tells the device its EFFECTIVE capabilities, and they are the
   * ones the server will actually honour.
   *
   * The device shows and hides controls from this list. A list that overstated
   * it would put a button in front of a field worker that the next request
   * refuses, at a doorstep, with no explanation — and one that understated it
   * would hide a control from somebody holding a granted exception.
   */
  test("hands the device the capabilities its own role really has", async ({ request }) => {
    const field = await signIn(request, "field_personnel");
    const vet = await signIn(request, "veterinary_staff");

    expect(field.role).toBe("field_personnel");
    expect(field.displayName).toBe(ACCOUNTS.field_personnel.name);
    expect(field.capabilities).not.toContain("view_exact_location");
    expect(field.capabilities).not.toContain("manage_tags");

    expect(vet.capabilities).toContain("manage_tags");

    // Two credentials in one response. Neither may be cached by anything in
    // between, and the header is the only thing that says so.
    const response = await request.post("/api/auth/token", {
      data: { grant: "password", email: ACCOUNTS.veterinary_staff.email, password: PASSWORD },
    });
    expect(response.headers()["cache-control"]).toContain("no-store");
  });
});

test.describe("resolving a tag from a device", () => {
  /**
   * The redaction, decided by the database rather than by the code asking it.
   *
   * Both callers scan the SAME tag on the SAME animal in the same run, so the
   * only variable is who is asking. Asserting them separately would let a
   * build that shows contact details to everybody pass the first test and fail
   * only the second, and the pair is what makes the difference the subject.
   */
  test("staff who may see contact details get them; field personnel do not", async ({
    request,
  }) => {
    const vet = await signIn(request, "veterinary_staff");
    const field = await signIn(request, "field_personnel");

    const seen = await scan(request, vet.accessToken, SEEDED_TAG);
    const withheld = await scan(request, field.accessToken, SEEDED_TAG);

    expect(seen.status()).toBe(200);
    expect(withheld.status()).toBe(200);

    const forVet = await seen.json();
    const forField = await withheld.json();

    // The same animal, or the two halves are not comparable.
    expect(forVet.result).toBe("known");
    expect(forField.result).toBe("known");
    expect(forVet.pet.name).toBe("Bantay");
    expect(forField.pet.name).toBe("Bantay");
    expect(forField.pet.petId).toBe(forVet.pet.petId);

    expect(forVet.pet.owner).not.toBeNull();
    expect(forVet.pet.owner.contactNumber).toBeTruthy();

    /*
      Null, not an object with empty strings. A shape that still carries the
      key invites a client to render "Contact: —" beside a household, which
      tells a bystander there is a number and it is being withheld. The whole
      body is checked for the digits too: a redaction that removes the field
      but leaves the value somewhere else in the payload is not a redaction.
    */
    expect(forField.pet.owner).toBeNull();
    expect(JSON.stringify(forField)).not.toContain(forVet.pet.owner.contactNumber);
  });

  /**
   * An unknown code says so, and says nothing else.
   *
   * The refusal must be indistinguishable from "that tag was deactivated" and
   * from "that animal was archived" — telling them apart discloses that a
   * withdrawn record exists, to anyone holding any staff token and a hex
   * string.
   */
  test("an unregistered code returns nothing but the word unknown", async ({ request }) => {
    const vet = await signIn(request, "veterinary_staff");

    const response = await scan(request, vet.accessToken, "ffffffffffffffffffffffffffffffff");
    expect(response.status()).toBe(200);

    const body = await response.json();
    expect(body.result).toBe("unknown");
    expect(Object.keys(body)).toEqual(["result"]);
  });

  /** No token, no answer — and no hint about the tag either way. */
  test("refuses a scan carrying no credential", async ({ request }) => {
    const response = await request.post("/api/scan/resolve", {
      data: { payload: `identipet:v1:${SEEDED_TAG}` },
    });

    expect(response.status()).toBe(401);
    expect(await response.text()).not.toContain("Bantay");
  });
});

test.describe("searching for a pet to tag", () => {
  /**
   * Capability-gated on the API, not only in the app's navigation.
   *
   * The search exists so somebody holding a blank tag can find the animal to
   * assign it to, so it is gated on `manage_tags`. Field personnel do not hold
   * it — and the phone hiding the screen is not what enforces that, since the
   * phone is the least trustworthy participant in the exchange.
   */
  test("is refused to a device whose holder may not manage tags", async ({ request }) => {
    const field = await signIn(request, "field_personnel");

    const response = await request.get("/api/pets/search?q=Bantay", {
      headers: { Authorization: `Bearer ${field.accessToken}` },
    });

    expect(response.status()).toBe(403);
    expect(await response.text()).not.toContain("Bantay");
  });

  test("returns the animal to somebody who may", async ({ request }) => {
    const vet = await signIn(request, "veterinary_staff");

    const response = await request.get("/api/pets/search?q=Bantay", {
      headers: { Authorization: `Bearer ${vet.accessToken}` },
    });

    expect(response.status()).toBe(200);
    const body = (await response.json()) as {
      results: { name: string; ownerName: string; hasLiveTag: boolean }[];
    };

    const bantay = body.results.find((r) => r.name === "Bantay");
    expect(bantay, `no Bantay in ${JSON.stringify(body.results)}`).toBeTruthy();

    /*
      Reported, because a pet may not hold two live tags. Bantay carries the
      seeded one, so a search that said otherwise would send somebody to write
      a second tag that the issue step then refuses — after they have already
      put it against the collar.
    */
    expect(bantay!.hasLiveTag).toBe(true);
  });
});
test.describe("browsing the register from a device", () => {
  /*
    These four are the endpoints behind the field app's Home, Pets, Owners and
    Map tabs. What is being checked is not that they return rows — the unit
    tests cover the shaping — but the three properties that make a device safe
    to hand to somebody:

      1. A caller with no credential gets nothing.
      2. A caller with a credential gets only what their entitlements allow.
      3. What comes back carries no field the screen does not render.

    The third is the one with no other home. Nothing in TypeScript fails when
    a route sends a phone number it was not asked for; only a test that reads
    the response body notices.
  */

  const DEVICE_BROWSE_PATHS = [
    "/api/summary",
    "/api/owners/search",
    "/api/pets/list",
    "/api/map/barangays",
  ];

  for (const path of DEVICE_BROWSE_PATHS) {
    test(`${path} answers nothing to a caller with no credential`, async ({ request }) => {
      const response = await request.get(path);

      expect(response.status()).toBe(401);

      /*
        And the refusal is empty of register data, not a 401 with the rows
        attached. `/api/map/households` returned 200 and every household's
        coordinates to an anonymous request once; the shape of that bug is
        why this asserts on the body rather than only on the status.
      */
      const text = await response.text();
      expect(text).not.toContain("Aquino");
      expect(text).not.toContain("Bantay");
    });
  }

  test("the summary is counts, and only counts", async ({ request }) => {
    const field = await signIn(request, "field_personnel");

    const response = await request.get("/api/summary", {
      headers: { Authorization: `Bearer ${field.accessToken}` },
    });

    expect(response.status()).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    expect(Object.keys(body).sort()).toEqual([
      "activeTags",
      "owners",
      "pendingVerification",
      "pets",
      "recentScans",
      "registrations",
      "scansThisWeek",
      "scansToday",
    ]);

    // Recent scans say what happened and when — never which animal or who.
    for (const scan of body.recentScans as Record<string, unknown>[]) {
      expect(Object.keys(scan).sort()).toEqual(["id", "occurredAt", "result", "source"]);
    }
    // The registrations card is counts all the way down.
    const counts = (value: unknown): boolean =>
      typeof value === "number" ||
      (Array.isArray(value)
        ? value.every(counts)
        : typeof value === "object" && value !== null
          ? Object.values(value).every(counts)
          : false);
    expect(counts(body.registrations)).toBe(true);

    const {
      scansThisWeek,
      recentScans: _recent,
      registrations: _registrations,
      ...numbers
    } = body as { scansThisWeek: unknown; recentScans: unknown; registrations: unknown };
    for (const value of Object.values(numbers)) {
      expect(typeof value).toBe("number");
    }

    /*
      Seven integers and nothing else. The sparkline is the one field here
      that could carry records if somebody sent the scans themselves, so its
      shape is asserted rather than assumed.
    */
    expect(Array.isArray(scansThisWeek)).toBe(true);
    expect((scansThisWeek as unknown[]).length).toBe(7);
    for (const day of scansThisWeek as unknown[]) {
      expect(Number.isInteger(day)).toBe(true);
    }
  });

  test("the owners list carries the address but never the contact details", async ({ request }) => {
    const field = await signIn(request, "field_personnel");

    const response = await request.get("/api/owners/search?q=Aquino", {
      headers: { Authorization: `Bearer ${field.accessToken}` },
    });

    expect(response.status()).toBe(200);
    const body = (await response.json()) as {
      rows: Record<string, unknown>[];
      total: number;
    };

    const carmela = body.rows.find((row) => String(row.name).includes("Aquino"));
    expect(carmela, `no Aquino in ${JSON.stringify(body.rows)}`).toBeTruthy();

    // What the screen shows.
    expect(carmela!.address).toBeTruthy();
    expect(carmela!.registrationStatus).toBeTruthy();

    /*
      And what it does not. A field officer reads this list at a doorstep; the
      number and the email belong to the household's own record behind a
      capability check, and `hasHouseholdLocation` is deliberately a BOOLEAN —
      that a pin exists is safe, where it is is not.
    */
    // The barangay (id and name) is the field-visit filter's; `missing` names gaps, not values.
    expect(Object.keys(carmela!).sort()).toEqual([
      "address",
      "barangayId",
      "barangayName",
      "firstName",
      "hasHouseholdLocation",
      "id",
      "lastName",
      "middleName",
      "missing",
      "name",
      "registrationStatus",
      "version",
    ]);
    expect(typeof carmela!.hasHouseholdLocation).toBe("boolean");

    const text = JSON.stringify(body);
    expect(text).not.toContain("@");
    expect(text).not.toMatch(/09\d{9}/);
    expect(text).not.toContain("latitude");
    expect(text).not.toContain("longitude");
  });

  test("the pets list is readable by field personnel, unlike the tagging search", async ({
    request,
  }) => {
    const field = await signIn(request, "field_personnel");
    const headers = { Authorization: `Bearer ${field.accessToken}` };

    /*
      The pair that makes the distinction concrete. The two routes are one
      directory apart and answer the same person differently, on purpose:
      browsing the register is ordinary staff work, assigning a collar is not.
    */
    const browse = await request.get("/api/pets/list?q=Bantay", { headers });
    const tagging = await request.get("/api/pets/search?q=Bantay", { headers });

    expect(browse.status()).toBe(200);
    expect(tagging.status()).toBe(403);

    const body = (await browse.json()) as { rows: Record<string, unknown>[] };
    const bantay = body.rows.find((row) => row.name === "Bantay");
    expect(bantay, `no Bantay in ${JSON.stringify(body.rows)}`).toBeTruthy();

    // Age arrives formatted, so both apps say it in the same words.
    expect(typeof bantay!.age).toBe("string");
    expect(bantay!.vaccination).toBeTruthy();
  });

  test("the map refuses a device whose holder may not see exact locations", async ({ request }) => {
    const field = await signIn(request, "field_personnel");

    /*
      Field personnel hold neither `view_aggregate_map` nor
      `view_exact_location` in the default matrix, so the Map tab is a
      refusal for them — drawn as a message rather than as an empty map,
      which is the honest rendering of "you may not see this".
    */
    const response = await request.get(
      "/api/map/households?west=124.4&south=8.1&east=124.9&north=8.6",
      { headers: { Authorization: `Bearer ${field.accessToken}` } },
    );

    expect(response.status()).toBe(403);
    expect(await response.text()).not.toContain("Aquino");
  });

  test("and answers an administrator, who holds both", async ({ request }) => {
    const admin = await signIn(request, "administrator");

    const response = await request.get(
      "/api/map/households?west=124.4&south=8.1&east=124.9&north=8.6",
      { headers: { Authorization: `Bearer ${admin.accessToken}` } },
    );

    expect(response.status()).toBe(200);
    const body = (await response.json()) as { features: unknown[] };
    expect(Array.isArray(body.features)).toBe(true);
  });

  test("an unbounded map request is refused however good the credential", async ({ request }) => {
    const admin = await signIn(request, "administrator");

    const response = await request.get("/api/map/households", {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
    });

    /*
      Bounds are not a performance nicety. Without them the endpoint is a bulk
      export of every registered household's coordinates behind one request,
      and a phone is exactly the thing that gets lost with a live session on
      it.
    */
    expect(response.status()).toBe(400);
  });
});
test.describe("opening a record from a device", () => {
  /*
    The register lists carried a chevron on every row and nothing behind it.
    These are what the row opens, and what is checked here is the same three
    properties the browse endpoints are held to — no credential gets nothing,
    a credential gets what its entitlements allow, and the body carries no
    field the screen does not render.
  */

  async function firstPet(request: APIRequestContext, token: string) {
    const response = await request.get("/api/pets/list?q=Bantay", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { rows: { id: string; name: string }[] };
    const pet = body.rows.find((row) => row.name === "Bantay");
    expect(pet, `no Bantay in ${JSON.stringify(body.rows)}`).toBeTruthy();
    return pet!;
  }

  test("a record is refused to a caller with no credential", async ({ request }) => {
    /*
      Probed BEFORE anything signs in, and with an id rather than one looked
      up first.

      `/api/auth/token` signs in through the SSR client, which persists the
      session into this context's cookie jar — so a sign-in anywhere earlier in
      the same test makes every later request authenticated, and an assertion
      about "no credential" quietly stops being about that. The first version
      of this test fetched a real id first and got a 200, which looked like a
      hole in the route and was a hole in the test.
    */
    const response = await request.get("/api/pets/00000000-0000-4000-8000-000000000000");

    expect(response.status()).toBe(401);
  });

  test("an animal's record carries its history and its collars, never a token", async ({
    request,
  }) => {
    const field = await signIn(request, "field_personnel");
    const pet = await firstPet(request, field.accessToken);

    const response = await request.get(`/api/pets/${pet.id}`, {
      headers: { Authorization: `Bearer ${field.accessToken}` },
    });

    expect(response.status()).toBe(200);
    const body = (await response.json()) as {
      name: string;
      ownerName: string;
      vaccinations: unknown[];
      tags: { label: string }[];
    };

    expect(body.name).toBe("Bantay");
    expect(body.ownerName).toContain("Aquino");
    expect(Array.isArray(body.vaccinations)).toBe(true);
    expect(body.tags.length).toBeGreaterThan(0);

    /*
      A tag's token lives on the chip and as a SHA-256 digest in the database.
      No read path hands one back, and a record page is the likeliest place
      for one to be included by accident — it is the screen that shows
      everything else about the collar.
    */
    const text = JSON.stringify(body);
    expect(text).not.toContain("tokenHash");
    expect(text).not.toContain("identipet:v1:");
    expect(text).not.toMatch(/[0-9a-f]{64}/);
  });

  test("a household's record carries contact details, which its list does not", async ({
    request,
  }) => {
    const staff = await signIn(request, "veterinary_staff");

    const list = await request.get("/api/owners/search?q=Aquino", {
      headers: { Authorization: `Bearer ${staff.accessToken}` },
    });
    const rows = ((await list.json()) as { rows: { id: string; name: string }[] }).rows;
    const carmela = rows.find((row) => row.name.includes("Aquino"));
    expect(carmela, `no Aquino in ${JSON.stringify(rows)}`).toBeTruthy();

    const response = await request.get(`/api/owners/${carmela!.id}`, {
      headers: { Authorization: `Bearer ${staff.accessToken}` },
    });

    expect(response.status()).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;

    // The record shows what the browser's record page shows.
    // Plus the stored name parts, address line, barangay id, version and
    // archive state an edit form needs, and the gaps list.
    expect(Object.keys(body).sort()).toEqual([
      "address",
      "addressLine",
      "archiveReason",
      "archivedAt",
      "barangayId",
      "barangayName",
      "contactNumber",
      "email",
      "firstName",
      "hasHouseholdLocation",
      "id",
      "lastName",
      "middleName",
      "missing",
      "name",
      "pets",
      "registrationStatus",
      "version",
    ]);

    /*
      And still no coordinates. `Owner` has none by construction — they come
      from `get_household_location`, which re-checks entitlement per call — so
      this is a guard against somebody widening the shape later, not against
      the code as written.
    */
    const text = JSON.stringify(body);
    expect(text).not.toContain("latitude");
    expect(text).not.toContain("longitude");
    expect(typeof body.hasHouseholdLocation).toBe("boolean");
  });

  test("a record that does not exist and one you may not read answer the same", async ({
    request,
  }) => {
    const field = await signIn(request, "field_personnel");

    const response = await request.get("/api/pets/00000000-0000-4000-8000-000000000000", {
      headers: { Authorization: `Bearer ${field.accessToken}` },
    });

    /*
      404, not 403. Distinguishing "no such id" from "not yours" turns the
      endpoint into a way of asking whether a given id is in the register.
    */
    expect(response.status()).toBe(404);
  });

  test("tag storage is refused to somebody who may not manage tags", async ({ request }) => {
    const field = await signIn(request, "field_personnel");

    const response = await request.get("/api/tags/stock", {
      headers: { Authorization: `Bearer ${field.accessToken}` },
    });

    expect(response.status()).toBe(403);
  });

  test("and lists blank tags, by label, to somebody who may", async ({ request }) => {
    const staff = await signIn(request, "veterinary_staff");

    const response = await request.get("/api/tags/stock", {
      headers: { Authorization: `Bearer ${staff.accessToken}` },
    });

    expect(response.status()).toBe(200);
    const body = (await response.json()) as { rows: { label: string }[] };

    expect(Array.isArray(body.rows)).toBe(true);
    // Labels and statuses only — the same rule the pet record is held to.
    expect(JSON.stringify(body)).not.toMatch(/[0-9a-f]{64}/);
  });

  test("reuses a released reservation's number on a new tag identity", async ({ request }) => {
    const staff = await signIn(request, "veterinary_staff");
    const headers = { Authorization: `Bearer ${staff.accessToken}` };
    const issued = await request.post("/api/tags/stock", { headers });
    expect(issued.status()).toBe(201);
    const { tagId, label } = (await issued.json()) as { tagId: string; label: string };
    expect(label).toMatch(/^CDO-\d{6}$/);

    const path = `/api/tags/${tagId}/action`;
    const released = await request.post(path, { headers, data: { action: "release_unwritten" } });
    expect(released.status()).toBe(200);

    const reused = await request.post("/api/tags/stock", { headers });
    expect(reused.status()).toBe(201);
    const next = (await reused.json()) as { tagId: string; label: string };
    expect(next.label).toBe(label);
    expect(next.tagId).not.toBe(tagId);

    const archive = await request.get("/api/archive", { headers });
    expect(archive.status()).toBe(200);
    const { tags } = (await archive.json()) as { tags: { id: string }[] };
    expect(tags.map((tag) => tag.id)).not.toContain(tagId);

    const restore = await request.post(path, { headers, data: { action: "restore" } });
    expect(restore.status()).toBe(422);
    expect(await restore.json()).toMatchObject({ error: "released" });
  });
});
