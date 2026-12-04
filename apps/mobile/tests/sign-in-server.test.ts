// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInScreen } from "../src/screens/SignInScreen";

/**
 * A phone switched in Settings to a mistyped or dead server is signed out, and
 * a signed-out phone shows only this screen. It had no way back but
 * restarting the app (found on the A53). It now offers the built-in address
 * whenever it is not already using it.
 */

const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);
vi.mock("react-native", () => ({
  KeyboardAvoidingView: passChildren,
  ScrollView: passChildren,
  View: passChildren,
  Platform: { OS: "android" },
  StyleSheet: { create: <T>(styles: T) => styles },
}));
vi.mock("../src/components/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => React.createElement("span", {}, children),
}));
vi.mock("../src/components/ui", () => ({
  Banner: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement("section", {}, title, children),
  Button: ({ label, onPress }: { label: string; onPress: () => void }) =>
    React.createElement("button", { onClick: onPress }, label),
  Field: () => null,
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/components/icons", () => ({ BrandMark: () => null }));
vi.mock("../src/use-session", () => ({ useSession: () => ({ signIn: vi.fn() }) }));
vi.mock("../src/use-theme", () => ({
  useTheme: () => ({
    scheme: "light",
    space: (n: number) => n * 4,
    radius: { lg: 12 },
    color: new Proxy({}, { get: () => "#000" }),
  }),
}));

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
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

const button = (label: string) =>
  [...box.querySelectorAll("button")].find((el) => el.textContent === label) ?? null;

describe("Sign-in screen server address", () => {
  it("offers the built-in address when signing in to another one", async () => {
    const onUseBuiltIn = vi.fn();
    await React.act(async () =>
      root.render(
        React.createElement(SignInScreen, {
          baseUrl: "http://localhost:3999",
          onSkip: () => undefined,
          onUseBuiltIn,
        }),
      ),
    );

    expect(box.textContent).toContain("Signing in to http://localhost:3999");
    const back = button("Use the built-in address");
    expect(back).not.toBeNull();
    await React.act(async () => back!.click());
    expect(onUseBuiltIn).toHaveBeenCalledTimes(1);
  });

  it("shows no such button on the built-in address", async () => {
    await React.act(async () =>
      root.render(
        React.createElement(SignInScreen, {
          baseUrl: "https://identipet.example",
          onSkip: () => undefined,
        }),
      ),
    );

    expect(button("Use the built-in address")).toBeNull();
  });
});
