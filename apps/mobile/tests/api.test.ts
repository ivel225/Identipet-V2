import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * How the device classifies what came back from a scan.
 *
 * The distinction under test is not cosmetic. Each outcome sends the person
 * holding the phone somewhere different: `offline` to their signal, `signed_out`
 * to the Settings tab, `server_error` to whoever runs the server, `resolved` to
 * the animal. Collapsing any two of them is how a field officer ends up
 * reporting an outage that never happened.
 *
 * `resolveTag` is exercised against a mocked `fetch` rather than a live server
 * because what is being checked is this app's reading of a status code, not
 * the server's choice of one — the server side is covered by the web app's own
 * suites and by `pnpm check:db`.
 */

const { resolveTag, searchPets, issueTagForPet, fetchSummary, fetchOwners, fetchOfflineRegister } =
  await import("../src/api");

const BASE = "http://localhost:3000";
const VALID = "identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90";

function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        ok: status >= 200 && status < 300,
        status,
        json: () => Promise.resolve(body),
      }),
    ),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("reading while the server wakes up", () => {
  /** A fetch that never answers until the app gives up on it. */
  const hangs = (_: unknown, init?: { signal?: AbortSignal }) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const ok = () =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ owners: 8 }) });

  it("tries once more when the first request timed out, and shows the answer", async () => {
    const fetchMock = vi.fn().mockImplementationOnce(hangs).mockImplementationOnce(ok);
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchSummary({ baseUrl: BASE, role: "field_personnel", timeoutMs: 20 });

    expect(result).toEqual({ kind: "ok", data: { owners: 8 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not try again when there is no signal at all", async () => {
    const fetchMock = vi.fn(() => Promise.reject(new TypeError("Network request failed")));
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchSummary({ baseUrl: BASE, role: "field_personnel", timeoutMs: 20 });

    expect(result.kind).toBe("offline");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up after the second timeout", async () => {
    const fetchMock = vi.fn(hangs);
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchSummary({ baseUrl: BASE, role: "field_personnel", timeoutMs: 20 });

    expect(result.kind).toBe("offline");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("resolving a tag", () => {
  it("sends a printed tag ID to the server rather than refusing it as a code", async () => {
    respondWith(200, { result: "unknown" });

    const outcome = await resolveTag("CDO-000001", { baseUrl: BASE, role: "field_personnel" });

    expect(outcome).toEqual({ kind: "resolved", resolution: { result: "unknown" } });
    const sent = JSON.parse((vi.mocked(fetch).mock.calls[0]![1] as { body: string }).body) as {
      payload: string;
    };
    expect(sent.payload).toBe("CDO-000001");
  });

  it("still refuses a garbled code without a round trip", async () => {
    respondWith(200, { result: "unknown" });

    const outcome = await resolveTag("identipet:v1:zz", { baseUrl: BASE, role: "field_personnel" });

    expect(outcome.kind === "resolved" && outcome.resolution.result).toBe("malformed");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns the resolution the server sent", async () => {
    respondWith(200, { result: "unknown" });

    const outcome = await resolveTag(VALID, { baseUrl: BASE, role: "field_personnel" });

    expect(outcome).toEqual({ kind: "resolved", resolution: { result: "unknown" } });
  });

  /*
    The defect this file was created for.

    A revoked session, a refused refresh, or an account deactivated mid-shift
    all arrive as 401 carrying the server's own words — "No session." — which
    the scan screen rendered under a "Server error" heading. That tells
    somebody at a doorstep the register is down. It is neither an error nor the
    server's fault: they need to sign in again, and the message has to say so.
  */
  it("reports a 401 as being signed out, not as a server error", async () => {
    respondWith(401, { error: "unauthorized", message: "No session." });

    const outcome = await resolveTag(VALID, { baseUrl: BASE, role: "field_personnel" });

    expect(outcome.kind).toBe("signed_out");
    expect(outcome.kind === "signed_out" && outcome.message).toContain("Settings");
    // The server's internal phrasing must not reach the person scanning.
    expect(JSON.stringify(outcome)).not.toContain("No session.");
  });

  /*
    403 is not the same as 401 and must not be swept into it. It carries a real
    resolution body saying the caller is not entitled to this scan, which the
    screen renders as a refusal rather than as a session problem — signing out
    and back in would change nothing.
  */
  it("still parses a 403 as a resolution, not as being signed out", async () => {
    respondWith(403, { result: "unauthorized" });

    const outcome = await resolveTag(VALID, { baseUrl: BASE, role: "field_personnel" });

    expect(outcome).toEqual({ kind: "resolved", resolution: { result: "unauthorized" } });
  });

  it("parses a 429 as the rate-limited resolution the screen can render", async () => {
    /*
      `ScanScreen` carries a purpose-built `case "rate_limited"` rendering
      "Wait N seconds and try again". Nothing could reach it: the 429 fell into
      the server-error branch and arrived as "Server error — The server
      responded with 429", which tells somebody at a doorstep the register is
      down. It is self-inflicted, it resolves itself, and it comes with a
      `Retry-After` saying exactly when.

      HANDOFF records `rate_limited` having been "modelled in five places and
      producible by nothing". This was the mirror image — produced by the
      server, unreachable in the client.
    */
    respondWith(429, { result: "rate_limited", retryAfterSeconds: 37 });

    const outcome = await resolveTag(VALID, { baseUrl: BASE, role: "field_personnel" });

    expect(outcome).toEqual({
      kind: "resolved",
      resolution: { result: "rate_limited", retryAfterSeconds: 37 },
    });
  });

  it("reports other failing statuses as a server error, with the status kept", async () => {
    respondWith(500, { message: "Something broke." });

    const outcome = await resolveTag(VALID, { baseUrl: BASE, role: "field_personnel" });

    expect(outcome.kind).toBe("server_error");
    expect(outcome.kind === "server_error" && outcome.status).toBe(500);
  });

  it("reports an unreachable server as offline rather than as an error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );

    const outcome = await resolveTag(VALID, { baseUrl: BASE, role: "field_personnel" });

    expect(outcome.kind).toBe("offline");
  });

  /*
    A malformed code never leaves the phone. The server re-validates regardless,
    so this is a courtesy rather than a control — but it means a mistyped code
    reports instantly, which at a doorstep is the difference between correcting
    a typo and waiting on a round trip to be told about it.
  */
  it("answers a malformed code locally, without a request", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);

    const outcome = await resolveTag("not-a-tag", { baseUrl: BASE, role: "field_personnel" });

    expect(outcome.kind === "resolved" && outcome.resolution.result).toBe("malformed");
    expect(spy).not.toHaveBeenCalled();
  });
});

/*
  The tag-assignment endpoints surface whatever the server said, so they leaked
  the same "No session." on a lapsed session — under "That search was refused",
  which is no more use to the person than "Server error" was. One sentence
  covers every endpoint, because it is one event with one remedy.
*/
describe("a lapsed session, on the tag-assignment endpoints", () => {
  it("tells the searcher to sign in again, not that the search was refused", async () => {
    respondWith(401, { error: "unauthorized", message: "No session." });

    const outcome = await searchPets("bantay", { baseUrl: BASE, role: "veterinary_staff" });

    expect(outcome.kind).toBe("refused");
    expect(outcome.kind === "refused" && outcome.message).toContain("Settings");
    expect(JSON.stringify(outcome)).not.toContain("No session.");
  });

  it("says the same thing when issuing a tag", async () => {
    respondWith(401, { error: "unauthorized", message: "No session." });

    const outcome = await issueTagForPet("d0000000-0000-4000-8000-000000000001", {
      baseUrl: BASE,
      role: "veterinary_staff",
    });

    expect(outcome.kind).toBe("refused");
    expect(outcome.kind === "refused" && outcome.message).toContain("Settings");
    expect(JSON.stringify(outcome)).not.toContain("No session.");
  });

  /*
    A refusal that is NOT about the session keeps the server's own words. The
    server is the only thing that knows why a particular tag could not be
    issued, and replacing that with a generic sentence would lose it.
  */
  it("leaves a genuine refusal's own message alone", async () => {
    respondWith(403, { error: "forbidden", message: "That pet already has an active tag." });

    const outcome = await issueTagForPet("d0000000-0000-4000-8000-000000000001", {
      baseUrl: BASE,
      role: "veterinary_staff",
    });

    expect(outcome.kind === "refused" && outcome.message).toBe(
      "That pet already has an active tag.",
    );
  });
});

describe("suggestion query parameters", () => {
  it("requests registration dates in the initial offline snapshot and its continuation", async () => {
    respondWith(200, {});
    const identity = { baseUrl: BASE, role: "field_personnel" as const };
    const snapshotId = "10000000-0000-4000-8000-000000000001";
    await fetchOfflineRegister(identity);
    await fetchOfflineRegister(identity, 2, snapshotId);

    const urls = vi.mocked(fetch).mock.calls.map(([url]) => new URL(String(url)));
    expect(urls.map(({ searchParams }) => searchParams.get("includeCreatedAt"))).toEqual([
      "1",
      "1",
    ]);
    expect(urls.map(({ searchParams }) => searchParams.get("part"))).toEqual(["1", "2"]);
    expect(urls[1]?.searchParams.get("snapshotId")).toBe(snapshotId);
  });

  it("omits q on searchPets when empty or undefined so the server returns recent pets", async () => {
    respondWith(200, { results: [] });

    await searchPets("", { baseUrl: BASE, role: "veterinary_staff" });
    await searchPets(undefined as unknown as string, { baseUrl: BASE, role: "veterinary_staff" });
    await searchPets("j", { baseUrl: BASE, role: "veterinary_staff" });

    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(`${BASE}/api/pets/search`);
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(`${BASE}/api/pets/search`);
    expect(vi.mocked(fetch).mock.calls[2]?.[0]).toBe(`${BASE}/api/pets/search?q=j`);
  });

  it("sends suggest=1 on fetchOwners when requested and omits it for paged search", async () => {
    respondWith(200, { rows: [], total: 0, page: 1, pageCount: 1 });

    await fetchOwners({ suggest: true } as never, { baseUrl: BASE, role: "veterinary_staff" });
    await fetchOwners({ q: "j", page: 2 }, { baseUrl: BASE, role: "veterinary_staff" });

    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(`${BASE}/api/owners/search?suggest=1`);
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(`${BASE}/api/owners/search?q=j&page=2`);
  });
});
