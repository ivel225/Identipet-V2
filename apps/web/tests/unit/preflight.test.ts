import { describe, expect, it } from "vitest";
import { preflightFailures, type PreflightEnvironment } from "@/lib/deploy/preflight";

/**
 * The startup gate that decides whether a deployment is allowed to serve.
 *
 * Every case here is a way this application can be wrong while looking
 * completely healthy — which is why the check exists at all, and why its own
 * behaviour has to be pinned rather than trusted. A guard that silently stops
 * guarding is worse than no guard, because the checklist has a tick against it.
 */

const PRODUCTION: PreflightEnvironment = {
  nodeEnv: "production",
  isE2e: false,
  dataSource: "supabase",
  devSessionEnabled: false,
  supabaseUrl: "https://db.example.ph",
  serviceRoleKey: "service-role-key",
  publicVariables: { NEXT_PUBLIC_SUPABASE_URL: "https://db.example.ph" },
};

/** A service-role JWT's shape: the role is a claim in the payload. */
function serviceRoleJwt(): string {
  const payload = Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url");
  return `eyJhbGciOiJIUzI1NiJ9.${payload}.signature`;
}

describe("a correctly configured production deployment", () => {
  it("starts", () => {
    expect(preflightFailures(PRODUCTION)).toEqual([]);
  });
});

describe("deployments that must not serve", () => {
  it("refuses to serve fixture data as though it were the register", () => {
    const failures = preflightFailures({ ...PRODUCTION, dataSource: "fixtures" });

    /*
      The specific accident this was built for: `IDENTIPET_DATA_SOURCE`
      defaults to fixtures, so a deployment that forgets it boots cleanly and
      presents invented households. Nothing about the running app says loudly
      enough that the names on screen are seeded fakes.
    */
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("IDENTIPET_DATA_SOURCE");
  });

  it("refuses when the development session is somehow enabled", () => {
    const failures = preflightFailures({ ...PRODUCTION, devSessionEnabled: true });

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("development session");
  });

  it("refuses without a database or a service-role key", () => {
    const failures = preflightFailures({
      ...PRODUCTION,
      supabaseUrl: undefined,
      serviceRoleKey: undefined,
    });

    expect(failures).toHaveLength(2);
    expect(failures.join(" ")).toContain("NEXT_PUBLIC_SUPABASE_URL");
    expect(failures.join(" ")).toContain("SUPABASE_SERVICE_ROLE_KEY");
  });

  it("refuses a secret published to every browser, by name", () => {
    const failures = preflightFailures({
      ...PRODUCTION,
      publicVariables: {
        ...PRODUCTION.publicVariables,
        NEXT_PUBLIC_SERVICE_ROLE_KEY: "anything",
      },
    });

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("NEXT_PUBLIC_SERVICE_ROLE_KEY");
  });

  it("refuses a secret published under an innocent name, by its contents", () => {
    /*
      The name check alone is not enough. `NEXT_PUBLIC_SUPABASE_KEY` sounds
      exactly like the anon key it is supposed to be — the difference is a
      claim inside the token, and that is the difference between a public
      identifier and a key that bypasses every row policy in the database.
    */
    const failures = preflightFailures({
      ...PRODUCTION,
      publicVariables: {
        ...PRODUCTION.publicVariables,
        NEXT_PUBLIC_SUPABASE_KEY: serviceRoleJwt(),
      },
    });

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("NEXT_PUBLIC_SUPABASE_KEY");
  });

  it("reports every fault at once, not the first", () => {
    /*
      One restart per mistake is how a deployment at seven in the morning
      takes an hour. The message names all of them.
    */
    const failures = preflightFailures({
      nodeEnv: "production",
      isE2e: false,
      dataSource: "fixtures",
      devSessionEnabled: true,
      supabaseUrl: undefined,
      serviceRoleKey: undefined,
      publicVariables: { NEXT_PUBLIC_SERVICE_ROLE_KEY: "x" },
    });

    expect(failures).toHaveLength(5);
  });
});

describe("what the gate deliberately allows", () => {
  it("lets an anon key through — it is meant to be public", () => {
    const anon = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url")}.sig`;

    const failures = preflightFailures({
      ...PRODUCTION,
      publicVariables: { ...PRODUCTION.publicVariables, NEXT_PUBLIC_SUPABASE_ANON_KEY: anon },
    });

    expect(failures).toEqual([]);
  });

  it("says nothing about development, where fixtures are the point", () => {
    expect(
      preflightFailures({
        ...PRODUCTION,
        nodeEnv: "development",
        dataSource: "fixtures",
        devSessionEnabled: true,
        supabaseUrl: undefined,
        serviceRoleKey: undefined,
      }),
    ).toEqual([]);
  });

  it("lets the production-build test harness run on fixtures", () => {
    /*
      The E2E suite serves the shipping bundle against in-memory fixtures on
      purpose. Without this exception the gate would make the suite that
      protects the deployment impossible to run.
    */
    expect(
      preflightFailures({
        ...PRODUCTION,
        isE2e: true,
        dataSource: "fixtures",
        devSessionEnabled: true,
        supabaseUrl: undefined,
        serviceRoleKey: undefined,
      }),
    ).toEqual([]);
  });

  it("but refuses that same flag against the real database", () => {
    /*
      The exception above must not become a master key. `IDENTIPET_E2E=1` with
      a real database is a production server with the role switcher reopened —
      the worst state this application has — and the first version of this
      function returned early on the flag alone, silently disabling every
      check beneath it.
    */
    const failures = preflightFailures({ ...PRODUCTION, isE2e: true });

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("IDENTIPET_E2E");
  });
});
