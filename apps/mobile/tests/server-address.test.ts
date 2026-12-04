// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffScope } from "../src/scope";
import { ServerAddressCard, useServerAddress } from "../src/server-address";

/**
 * Settings → Server. Typing an address changes nothing; choosing it does, and
 * a phone signed in to one server is signed out before it works against
 * another, so nothing of one office's session is sent to a different server.
 */

const m = vi.hoisted(() => ({
  field: null as null | { value: string; onChangeText: (text: string) => void },
  alert: vi.fn(),
}));

const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);
vi.mock("react-native", () => ({ View: passChildren, Alert: { alert: m.alert } }));
vi.mock("../src/api", () => ({ DEFAULT_API_URL: "https://identipet.example" }));
vi.mock("../src/components/ui", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) =>
    React.createElement("button", { onClick: onPress }, label),
  Card: passChildren,
  CardTitle: passChildren,
  Field: (props: { value: string; onChangeText: (text: string) => void }) => {
    m.field = props;
    return React.createElement("input", { readOnly: true, value: props.value });
  },
  Hint: ({ children }: { children?: React.ReactNode }) => React.createElement("p", {}, children),
}));

const BUILT_IN = "https://identipet.example";
const OTHER = "https://pilot.identipet.example";

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  m.field = null;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

/** The Settings card wired to the hook the app shell uses. */
function Settings({
  scope,
  signOut,
  seen,
}: {
  scope: StaffScope | null;
  signOut: () => Promise<void>;
  seen: (baseUrl: string) => void;
}) {
  const server = useServerAddress(scope, signOut);
  seen(server.baseUrl);
  return React.createElement(ServerAddressCard, {
    baseUrl: server.baseUrl,
    signedIn: scope !== null,
    onChange: server.change,
  });
}

async function show(scope: StaffScope | null, signOut: () => Promise<void>) {
  const seen: string[] = [];
  await React.act(async () =>
    root.render(
      React.createElement(Settings, { scope, signOut, seen: (url: string) => seen.push(url) }),
    ),
  );
  return seen;
}
async function type(text: string) {
  await React.act(async () => m.field!.onChangeText(text));
}
async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}
/** Accept the confirmation the card asks for. */
function acceptAlert() {
  m.alert.mockImplementation(
    (_title: string, _message: string, buttons: { text: string; onPress?: () => void }[]) =>
      buttons.find((b) => b.text === "Sign out and change")?.onPress?.(),
  );
}

describe("Server address in Settings", () => {
  it("does not sign out or switch servers while the address is being typed", async () => {
    const signOut = vi.fn(async () => undefined);
    const seen = await show({ profileId: "staff", deployment: BUILT_IN }, signOut);

    await type("https://pil");
    await type(OTHER);

    expect(signOut).not.toHaveBeenCalled();
    expect(seen.at(-1)).toBe(BUILT_IN);
  });

  it("signs a signed-in phone out, then works against the new server, once the change is confirmed", async () => {
    acceptAlert();
    const signOut = vi.fn(async () => undefined);
    const seen = await show({ profileId: "staff", deployment: BUILT_IN }, signOut);

    await type(OTHER);
    await press("Use this address");

    expect(m.alert).toHaveBeenCalledTimes(1);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)).toBe(OTHER);
  });

  it("keeps the session when the confirmation is cancelled", async () => {
    m.alert.mockImplementation(() => undefined);
    const signOut = vi.fn(async () => undefined);
    const seen = await show({ profileId: "staff", deployment: BUILT_IN }, signOut);

    await type(OTHER);
    await press("Use this address");

    expect(signOut).not.toHaveBeenCalled();
    expect(seen.at(-1)).toBe(BUILT_IN);
  });

  it("changes a signed-out phone's server without asking", async () => {
    const signOut = vi.fn(async () => undefined);
    const seen = await show(null, signOut);

    await type(OTHER);
    await press("Use this address");

    expect(m.alert).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(seen.at(-1)).toBe(OTHER);
  });

  it("does not sign out for another spelling of the same server", async () => {
    const signOut = vi.fn(async () => undefined);
    await show({ profileId: "staff", deployment: BUILT_IN }, signOut);

    await type("https://IdentiPet.example:443/");

    expect(box.textContent).not.toContain("Use this address");
    expect(signOut).not.toHaveBeenCalled();
  });

  it("refuses an address that is not a web address", async () => {
    const signOut = vi.fn(async () => undefined);
    await show({ profileId: "staff", deployment: BUILT_IN }, signOut);

    await type("identipet");

    expect(box.textContent).not.toContain("Use this address");
    expect(box.textContent).toContain("https://");
  });

  it("goes back to the built-in address through the same sign-out", async () => {
    acceptAlert();
    const signOut = vi.fn(async () => undefined);
    const seen = await show({ profileId: "staff", deployment: OTHER }, signOut);
    expect(seen.at(-1)).toBe(OTHER);

    await press("Use the built-in address");

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)).toBe(BUILT_IN);
  });

  it("lets a signed-out phone on another address go back to the built-in one", async () => {
    const signOut = vi.fn(async () => undefined);
    let server!: ReturnType<typeof useServerAddress>;
    function Probe() {
      server = useServerAddress(null, signOut);
      return null;
    }
    await React.act(async () => root.render(React.createElement(Probe)));
    expect(server.builtIn).toBe(true);

    await React.act(async () => server.change("http://localhost:3999"));
    expect(server.baseUrl).toBe("http://localhost:3999");
    expect(server.builtIn).toBe(false);

    await React.act(async () => server.resetToBuiltIn());
    expect(server.baseUrl).toBe(BUILT_IN);
    expect(server.builtIn).toBe(true);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("reopens on the server the stored session belongs to, instead of signing it out", async () => {
    const signOut = vi.fn(async () => undefined);
    const seen = await show({ profileId: "staff", deployment: OTHER }, signOut);

    expect(seen[0]).toBe(OTHER);
    expect(signOut).not.toHaveBeenCalled();
  });
});
