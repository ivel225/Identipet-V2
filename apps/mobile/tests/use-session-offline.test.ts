// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { sessionCan } from "../src/auth";
import { setActiveScope } from "../src/scope";
import { SessionProvider, useSession } from "../src/use-session";

const baseUrl = "https://identipet.example";
const storedSession = {
  accessToken: "expired-access",
  refreshToken: "test-refresh",
  expiresAt: 1,
  profileId: "test-staff",
  displayName: "Test staff",
  role: "veterinary_staff",
  capabilities: ["manage_tags", "register_records"],
};
const secureGet = vi.hoisted(() => vi.fn<(key: string) => Promise<string | null>>());
const secureSet = vi.hoisted(() =>
  vi.fn<(key: string, value: string) => Promise<void>>(async () => undefined),
);
const secureDel = vi.hoisted(() => vi.fn<(key: string) => Promise<void>>(async () => undefined));
const wipeReadCopies = vi.hoisted(() => vi.fn(async () => undefined));
const forgetStock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("expo-secure-store", () => ({
  getItemAsync: (key: string) => secureGet(key),
  setItemAsync: (key: string, value: string) => secureSet(key, value),
  deleteItemAsync: (key: string) => secureDel(key),
}));
vi.mock("../src/api", () => ({ DEFAULT_API_URL: "https://identipet.example" }));
vi.mock("../src/record-cache", () => ({
  wipeOtherScopesReadCopies: async () => undefined,
  wipeReadCopies,
}));
vi.mock("../src/stock-cache", () => ({ forgetStock }));

it("keeps the signed-in staff account and tag permissions when an expired token cannot refresh offline", async () => {
  secureGet.mockImplementation(async (key: string) =>
    key === "identipet.session" ? JSON.stringify(storedSession) : baseUrl,
  );
  const fetchOffline = vi.fn().mockRejectedValue(new TypeError("Network request failed"));
  vi.stubGlobal("fetch", fetchOffline);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  let latest: ReturnType<typeof useSession> | undefined;
  function Probe() {
    latest = useSession();
    return null;
  }

  const root = createRoot(document.createElement("div"));
  try {
    await React.act(async () =>
      root.render(React.createElement(SessionProvider, { children: React.createElement(Probe) })),
    );
    expect(latest?.loading).toBe(false);
    expect(latest?.scope?.profileId).toBe(storedSession.profileId);

    await React.act(async () => {
      expect(await latest?.token(baseUrl)).toBeNull();
    });

    expect(fetchOffline).toHaveBeenCalledTimes(1);
    expect(latest?.session?.profileId).toBe(storedSession.profileId);
    expect(latest?.scope?.profileId).toBe(storedSession.profileId);
    expect(sessionCan(latest?.session ?? null, "manage_tags")).toBe(true);
    expect(sessionCan(latest?.session ?? null, "register_records")).toBe(true);
  } finally {
    await React.act(async () => root.unmount());
    setActiveScope(null);
    vi.unstubAllGlobals();
  }
});

it("drops the prior deployment session and returns null instead of sending a fresh token to a different server", async () => {
  secureGet.mockReset();
  secureDel.mockClear();
  wipeReadCopies.mockClear();
  forgetStock.mockClear();
  const freshSession = {
    ...storedSession,
    expiresAt: Date.now() + 3_600_000,
    accessToken: "fresh-access",
  };
  secureGet.mockImplementation(async (key: string) =>
    key === "identipet.session" ? JSON.stringify(freshSession) : baseUrl,
  );
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  let latest: ReturnType<typeof useSession> | undefined;
  function Probe() {
    latest = useSession();
    return null;
  }

  const root = createRoot(document.createElement("div"));
  try {
    await React.act(async () =>
      root.render(React.createElement(SessionProvider, { children: React.createElement(Probe) })),
    );
    expect(latest?.session?.accessToken).toBe("fresh-access");

    let returned: string | null = "not-checked";
    await React.act(async () => {
      returned = (await latest?.token("https://other.example")) ?? null;
    });

    expect(returned).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(latest?.session).toBeNull();
    expect(latest?.scope).toBeNull();
    expect(secureDel).toHaveBeenCalledWith("identipet.session");
    expect(secureDel).toHaveBeenCalledWith("identipet.session.deployment");
    expect(wipeReadCopies).toHaveBeenCalledTimes(1);
    expect(forgetStock).toHaveBeenCalled();
  } finally {
    await React.act(async () => root.unmount());
    setActiveScope(null);
    vi.unstubAllGlobals();
  }
});

it("drops the prior deployment session and never sends a refresh token to a different server when stale", async () => {
  secureGet.mockReset();
  secureDel.mockClear();
  secureGet.mockImplementation(async (key: string) =>
    key === "identipet.session" ? JSON.stringify(storedSession) : baseUrl,
  );
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  let latest: ReturnType<typeof useSession> | undefined;
  function Probe() {
    latest = useSession();
    return null;
  }

  const root = createRoot(document.createElement("div"));
  try {
    await React.act(async () =>
      root.render(React.createElement(SessionProvider, { children: React.createElement(Probe) })),
    );

    let returned: string | null = "not-checked";
    await React.act(async () => {
      returned = (await latest?.token("https://other.example")) ?? null;
    });

    expect(returned).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(latest?.session).toBeNull();
    expect(latest?.scope).toBeNull();
    expect(secureDel).toHaveBeenCalled();
  } finally {
    await React.act(async () => root.unmount());
    setActiveScope(null);
    vi.unstubAllGlobals();
  }
});

it("treats equivalent URL spellings of the same deployment as the same session", async () => {
  secureGet.mockReset();
  const freshSession = {
    ...storedSession,
    expiresAt: Date.now() + 3_600_000,
    accessToken: "fresh-access",
  };
  secureGet.mockImplementation(async (key: string) =>
    key === "identipet.session" ? JSON.stringify(freshSession) : baseUrl,
  );
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  let latest: ReturnType<typeof useSession> | undefined;
  function Probe() {
    latest = useSession();
    return null;
  }

  const root = createRoot(document.createElement("div"));
  try {
    await React.act(async () =>
      root.render(React.createElement(SessionProvider, { children: React.createElement(Probe) })),
    );

    let returned: string | null = null;
    await React.act(async () => {
      returned = (await latest?.token("https://IdentiPet.example:443/")) ?? null;
    });

    expect(returned).toBe("fresh-access");
    expect(latest?.session?.profileId).toBe(storedSession.profileId);
  } finally {
    await React.act(async () => root.unmount());
    setActiveScope(null);
    vi.unstubAllGlobals();
  }
});
