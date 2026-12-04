// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const children = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children,
);
vi.mock("react-native", () => ({ View: children }));
vi.mock("../src/components/text", () => ({ Text: children }));
vi.mock("../src/components/select", () => ({ Select: () => null }));
vi.mock("../src/barangay-list", () => ({ useBarangayList: () => ({ data: { rows: [] } }) }));
vi.mock("../src/components/ui", () => ({
  useStyles: () => ({ hint: {} }),
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    selected?: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) =>
    React.createElement(
      "button",
      {
        "aria-label": props.accessibilityLabel ?? props.label,
        "aria-pressed": props.selected,
        "data-selected": props.selected ? "true" : "false",
        disabled: Boolean(props.disabled || props.selected),
        onClick: props.onPress,
      },
      props.label,
    ),
}));

import { Pager } from "../src/components/list-filters";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("highlights and announces the current page without allowing it to be pressed", async () => {
  const onPage = vi.fn();
  await React.act(async () =>
    root.render(React.createElement(Pager, { page: 3, pageCount: 8, onPage })),
  );

  const current = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Page 3, current page"]',
  );
  expect(current).not.toBeNull();
  expect(current?.getAttribute("aria-pressed")).toBe("true");
  expect(current?.getAttribute("data-selected")).toBe("true");
  expect(current?.disabled).toBe(true);
  await React.act(async () => current?.click());
  expect(onPage).not.toHaveBeenCalled();
});
