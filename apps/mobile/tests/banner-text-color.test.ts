// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Text, TextColorProvider } from "../src/components/text";

/**
 * Unstyled text in a Banner was drawn in Android's default black, unreadable on
 * the dark-mode banner boxes (found on the A53). Banner now gives its body a
 * colour through TextColorProvider; these check how Text uses it.
 */

vi.mock("react-native", () => {
  const flatten = (style: unknown): Record<string, unknown> =>
    Array.isArray(style)
      ? Object.assign({}, ...style.map(flatten))
      : ((style as Record<string, unknown>) ?? {});
  return {
    StyleSheet: { flatten },
    Text: ({ style, children }: { style?: { color?: string }; children?: React.ReactNode }) =>
      React.createElement("span", { "data-color": style?.color ?? "" }, children),
    TextInput: () => null,
  };
});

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

const colors = () => [...box.querySelectorAll("span")].map((el) => el.getAttribute("data-color"));

describe("Text colour inside a banner", () => {
  it("gives unstyled text the banner's body colour", async () => {
    await React.act(async () =>
      root.render(
        React.createElement(
          TextColorProvider,
          { value: "#cbd5e1" },
          React.createElement(Text, null, "Written and confirmed."),
        ),
      ),
    );
    expect(colors()).toEqual(["#cbd5e1"]);
  });

  it("keeps a colour the text names itself", async () => {
    await React.act(async () =>
      root.render(
        React.createElement(
          TextColorProvider,
          { value: "#cbd5e1" },
          React.createElement(Text, { style: { color: "#f87171" } }, "Refused"),
        ),
      ),
    );
    expect(colors()).toEqual(["#f87171"]);
  });

  it("lets text nested in a Text inherit from its parent", async () => {
    await React.act(async () =>
      root.render(
        React.createElement(
          TextColorProvider,
          { value: "#cbd5e1" },
          React.createElement(
            Text,
            { style: { color: "#f87171" } },
            "Tag ",
            React.createElement(Text, { style: { fontWeight: "700" } }, "CDO-000003"),
          ),
        ),
      ),
    );
    expect(colors()).toEqual(["#f87171", ""]);
  });

  it("uses the banner's colour inside a banner, and the theme's outside it", async () => {
    await React.act(async () =>
      root.render(
        React.createElement(
          TextColorProvider,
          { value: "#f8fafc" },
          React.createElement(Text, null, "CDO-000004"),
          React.createElement(
            TextColorProvider,
            { value: "#cbd5e1" },
            React.createElement(Text, null, "Written and confirmed."),
          ),
        ),
      ),
    );
    expect(colors()).toEqual(["#f8fafc", "#cbd5e1"]);
  });

  it("changes nothing without a provider", async () => {
    await React.act(async () => root.render(React.createElement(Text, null, "Plain")));
    expect(colors()).toEqual([""]);
  });
});
