import { test, expect } from "@playwright/test";
import { ACCOUNTS, PASSWORD, SEEDED_TAG } from "./support/accounts";

/**
 * The development role switcher, proved shut against PostgreSQL.
 *
 * `x-identipet-dev-role` and its cookie let the fixtures build be driven as any
 * role without an auth service, and the whole E2E suite depends on it — which
 * is exactly why it needs a test of its absence. It is GATED, not gone:
 * `DEV_SESSION_ENABLED` is `DATA_SOURCE === "fixtures"`, so in this build
 * `viewerFromDevHeader` returns null and `getViewer` falls through to the
 * Supabase session.
 *
 * Deployment checklist item 6 asks for this to be confirmed by hand once.
 * A check that runs once, before the last change anybody makes, is a check that
 * expires — and the failure it guards against is a header that grants
 * administrator to anyone who sends it. So it is asserted here instead, on
 * every run of this suite, and item 7's deletion can then be verified by these
 * tests continuing to pass.
 *
 * Cookies are cleared to nothing. With a session cookie present every
 * assertion below would pass for the wrong reason: the request would be
 * authorised as the signed-in staff member and the header would be irrelevant.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** Every role name the switcher accepts, so none of them is a way in. */
const ROLES = ["administrator", "veterinary_staff", "field_personnel"] as const;

function refused(status: number): boolean {
  // 401 for the JSON endpoints, or a redirect to sign-in for a page. Both are
  // a refusal; 200 with data is not.
  return status === 401 || status === 403 || (status >= 300 && status < 400);
}

test.describe("the dev role header against a real database", () => {
  for (const role of ROLES) {
    test(`does not authorise a scan as ${role}`, async ({ request }) => {
      /*
        The scan endpoint is the one a device in the field reaches
        continuously, and a successful resolution discloses an animal and its
        household. Sent with NOTHING else — no bearer token, no cookie — so a
        200 here would mean the header alone is a credential.
      */
      const response = await request.post("/api/scan/resolve", {
        headers: { "x-identipet-dev-role": role },
        data: { payload: `identipet:v1:${SEEDED_TAG}` },
      });

      expect(refused(response.status()), await response.text()).toBe(true);
    });

    test(`does not authorise a pet search as ${role}`, async ({ request }) => {
      // The register's front door: this returns owner names.
      const response = await request.get("/api/pets/search?q=ba", {
        headers: { "x-identipet-dev-role": role },
      });

      expect(refused(response.status()), await response.text()).toBe(true);
    });
  }

  test("does not authorise tag issuance", async ({ request }) => {
    // Mints a payload, so an unbounded caller burns the physical stock the
    // office bought — and a written collar cannot be un-issued.
    const response = await request.post("/api/tags/issue", {
      headers: { "x-identipet-dev-role": "administrator" },
      data: { petId: "00000000-0000-4000-8000-000000000001" },
    });

    expect(refused(response.status()), await response.text()).toBe(true);
  });

  test("does not open a protected page", async ({ request }) => {
    /*
      A page rather than an endpoint, because the header is read by
      `getViewer`, which every screen shares. `maxRedirects: 0` so the redirect
      to sign-in is observed rather than followed to a 200.

      Measured, and worth writing down: this answers 307 to /sign-in from
      `(app)/layout.tsx`, and the server ALSO logs `Error: listOwnersPage` on
      the same request. That is not this test failing quietly. A layout and the
      page inside it render in parallel in the App Router, so the page's read
      starts before the layout's redirect wins, and RLS refuses it because
      there is no `auth.uid()`.

      Which means the redirect is not what stops the read on an unauthenticated
      request — the policies are. That is defence in depth working in the right
      order, and it is the reason the log line is noise rather than a leak. It
      is recorded here because the next person to see that error while running
      this suite will otherwise go looking for a bug.
    */
    const response = await request.get("/owners", {
      headers: { "x-identipet-dev-role": "administrator" },
      maxRedirects: 0,
    });

    expect(refused(response.status())).toBe(true);
  });

  test("the cookie is refused too, not only the header", async ({ request }) => {
    /*
      Two ways in, and the checklist names them separately for that reason:
      `identipet_dev_role` is set by the switcher in the header bar and read on
      the server the same way. Deleting one and leaving the other is the
      failure item 7 warns about — "all of them together; any one left is a way
      in."
    */
    const response = await request.post("/api/scan/resolve", {
      headers: {
        Cookie: "identipet_dev_role=administrator",
        "x-identipet-dev-role": "administrator",
      },
      data: { payload: `identipet:v1:${SEEDED_TAG}` },
    });

    expect(refused(response.status()), await response.text()).toBe(true);
  });
});

test.describe("the gate is not passing for the wrong reason", () => {
  /**
   * The counterfactual, in the suite rather than in my head.
   *
   * Every assertion above would also pass if these endpoints were simply
   * broken, or if the seeded tag did not exist, or if this build were somehow
   * still on fixtures. This one proves the scan endpoint answers 200 to a
   * REAL credential in this same build — so the refusals above are the header
   * being ignored, not the register being down.
   */
  test("the same scan succeeds with a real bearer token", async ({ request }) => {
    const signIn = await request.post("/api/auth/token", {
      data: {
        grant: "password",
        email: ACCOUNTS.administrator.email,
        password: PASSWORD,
      },
    });
    expect(signIn.status(), await signIn.text()).toBe(200);
    const { accessToken } = (await signIn.json()) as { accessToken: string };

    const response = await request.post("/api/scan/resolve", {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: { payload: `identipet:v1:${SEEDED_TAG}` },
    });

    expect(response.status(), await response.text()).toBe(200);
  });
});
