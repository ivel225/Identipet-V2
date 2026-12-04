// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bundledBarangayRows } from "@identipet/domain";
import { readBarangayList, refreshBarangayList, useBarangayList } from "../src/barangay-list";
import { setQueueOwner } from "../src/queue-owner";
import { advanceGeneration, noteAuthorized, OFFLINE_ACCESS_MS, scopeFor } from "../src/scope";
import { setCipher } from "../src/vault";
import { testCipher } from "./helpers/offline";

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    removeItem: async (key: string) => void storage.delete(key),
  },
}));
const useSessionMock = vi.hoisted(() => vi.fn());
vi.mock("../src/use-session", () => ({ useSession: useSessionMock }));

const deployment = "https://identipet.example";
const scope = scopeFor("officer", deployment);
const identity = async () => ({ baseUrl: deployment, role: "administrator" as const });
const request = vi.fn<typeof fetch>();
const authorizedAt = Date.now();
const cachedRows = [{ id: "b1000000-0000-4000-8000-000000000001", name: "Updated Carmen" }];

beforeEach(async () => {
  storage.clear();
  setCipher(testCipher());
  request.mockReset();
  vi.stubGlobal("fetch", request);
  await noteAuthorized(scope, authorizedAt);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCipher(null);
});

it("lists all 80 barangays offline on a fresh phone", async () => {
  const result = await readBarangayList(scope);

  expect(result.data.rows).toHaveLength(80);
  expect(result.data.rows).toEqual(bundledBarangayRows());
  expect(request).not.toHaveBeenCalled();
});

it("prefers a server copy saved on the device over the built-in list", async () => {
  request.mockResolvedValueOnce(Response.json({ rows: cachedRows }));

  expect(await refreshBarangayList(scope, identity)).toEqual({
    kind: "ok",
    data: { rows: cachedRows },
  });
  expect(await readBarangayList(scope)).toEqual({ kind: "ok", data: { rows: cachedRows } });
  const otherDeployment = scopeFor("officer", "https://other.example");
  const otherOfficer = scopeFor("other-officer", deployment);
  await noteAuthorized(otherDeployment, authorizedAt);
  await noteAuthorized(otherOfficer, authorizedAt);

  expect((await readBarangayList(otherDeployment)).data.rows).toHaveLength(80);
  expect((await readBarangayList(otherOfficer)).data.rows).toHaveLength(80);
});

it("keeps showing the saved copy if fetching fails, without a connection error", async () => {
  request
    .mockResolvedValueOnce(Response.json({ rows: cachedRows }))
    .mockRejectedValueOnce(new TypeError("Network request failed"));

  await refreshBarangayList(scope, identity);

  expect(await refreshBarangayList(scope, identity)).toBeNull();
  expect(await readBarangayList(scope)).toEqual({ kind: "ok", data: { rows: cachedRows } });
});

it("keeps the built-in list if fetching fails before any successful fetch", async () => {
  request.mockRejectedValueOnce(new TypeError("Network request failed"));

  expect(await refreshBarangayList(scope, identity)).toBeNull();
  expect(await readBarangayList(scope)).toEqual({
    kind: "ok",
    data: { rows: bundledBarangayRows() },
  });
});

it("replaces the saved copy after each successful fetch", async () => {
  const changedRows = [{ ...cachedRows[0]!, name: "Barangay Carmen" }];
  request
    .mockResolvedValueOnce(Response.json({ rows: cachedRows }))
    .mockResolvedValueOnce(Response.json({ rows: changedRows }));

  await refreshBarangayList(scope, identity);
  await refreshBarangayList(scope, identity);

  expect((await readBarangayList(scope)).data.rows).toEqual(changedRows);
});

it("ignores malformed server lists and keeps the last usable copy", async () => {
  request
    .mockResolvedValueOnce(Response.json({ rows: cachedRows }))
    .mockResolvedValueOnce(Response.json({ rows: [{ id: null, name: "Broken" }] }));

  await refreshBarangayList(scope, identity);

  expect(await refreshBarangayList(scope, identity)).toBeNull();
  expect((await readBarangayList(scope)).data.rows).toEqual(cachedRows);
});

it("discards a server reply that arrives after the staff session changes", async () => {
  request.mockImplementationOnce(async () => {
    advanceGeneration();
    return Response.json({ rows: cachedRows });
  });

  expect(await refreshBarangayList(scope, identity)).toBeNull();
  expect((await readBarangayList(scope)).data.rows).toHaveLength(80);
});

it("keeps the picker usable when the server refuses the credential", async () => {
  request.mockResolvedValueOnce(Response.json({}, { status: 401 }));

  expect(await refreshBarangayList(scope, identity)).toBeNull();
  expect((await readBarangayList(scope)).data.rows).toHaveLength(80);
});

it("uses the built-in list after offline authorization expires", async () => {
  request.mockResolvedValueOnce(Response.json({ rows: cachedRows }));
  await refreshBarangayList(scope, identity);

  const now = vi.spyOn(Date, "now").mockReturnValue(authorizedAt + OFFLINE_ACCESS_MS - 1);
  expect((await readBarangayList(scope)).data.rows).toEqual(cachedRows);

  now.mockReturnValue(authorizedAt + OFFLINE_ACCESS_MS);
  expect((await readBarangayList(scope)).data.rows).toHaveLength(80);
});

it("refuses a different deployment in refreshBarangayList before calling identity", async () => {
  const checkedIdentity = vi.fn(identity);
  expect(await refreshBarangayList(scope, checkedIdentity, "https://other.example")).toBeNull();
  expect(checkedIdentity).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("ignores cached barangays in readBarangayList when target baseUrl belongs to another deployment", async () => {
  request.mockResolvedValueOnce(Response.json({ rows: cachedRows }));
  await refreshBarangayList(scope, identity);

  const result = await (
    readBarangayList as (s: typeof scope, b?: string) => ReturnType<typeof readBarangayList>
  )(scope, "https://other.example");
  expect(result.data.rows).toHaveLength(80);
  expect(result.data.rows).toEqual(bundledBarangayRows());
});

it("useBarangayList skips identity, returns bundled rows, and signs out when server address changes away from signed-in deployment", async () => {
  request.mockResolvedValueOnce(Response.json({ rows: cachedRows }));
  await refreshBarangayList(scope, identity);
  request.mockClear();

  const signOut = vi.fn(async () => undefined);
  useSessionMock.mockReturnValue({ scope, signOut });
  setQueueOwner({ profileId: "officer", baseUrl: "https://other.example", displayName: "Officer" });
  const checkedIdentity = vi.fn(async () => ({
    baseUrl: "https://other.example",
    role: "administrator" as const,
  }));

  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const observed: { data: { rows: { id: string; name: string }[] } | null } = { data: null };
  function Probe() {
    observed.data = useBarangayList(checkedIdentity).data;
    return null;
  }

  const root = createRoot(document.createElement("div"));
  try {
    await React.act(async () => root.render(React.createElement(Probe)));
    expect(checkedIdentity).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(observed.data?.rows).toHaveLength(80);
    expect(observed.data?.rows).toEqual(bundledBarangayRows());
  } finally {
    await React.act(async () => root.unmount());
    setQueueOwner(null);
  }
});
