import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ComboField } from "@/components/forms/combo-field";

describe("ComboField async owner suggestions", () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => vi.useRealTimers());

  it("debounces server filtering, keeps the selected id while results change, and restores recent options on clear", async () => {
    vi.useFakeTimers();
    const searchOptions = vi.fn(async (query: string) => [
      { value: `result-${query}`, label: `Result ${query}` },
    ]);
    render(
      <ComboField
        id="ownerId"
        name="ownerId"
        label="Owner"
        defaultValue="selected-owner"
        options={[
          { value: "recent-owner", label: "Recent owner" },
          { value: "selected-owner", label: "Selected owner" },
        ]}
        searchOptions={searchOptions}
      />,
    );

    const input = screen.getByRole("combobox", { name: /Owner/ });
    expect(screen.getByRole("status")).toHaveTextContent("most recent");
    fireEvent.change(input, { target: { value: "j" } });
    expect(searchOptions).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(searchOptions).toHaveBeenCalledWith("j");
    expect(screen.getByRole("option", { name: "Result j" })).toBeInTheDocument();
    expect(document.querySelector('input[name="ownerId"]')).toHaveValue("selected-owner");

    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByRole("option", { name: "Recent owner" })).toBeInTheDocument();
    expect(searchOptions).toHaveBeenCalledTimes(1);
  });

  it("ignores stale results when a later query resolves first", async () => {
    vi.useFakeTimers();
    let resolveFirst!: (rows: { value: string; label: string }[]) => void;
    const searchOptions = vi.fn((query: string) =>
      query === "a"
        ? new Promise<{ value: string; label: string }[]>((resolve) => (resolveFirst = resolve))
        : Promise.resolve([{ value: "new", label: "New result" }]),
    );
    render(
      <ComboField
        id="ownerId"
        name="ownerId"
        label="Owner"
        options={[]}
        searchOptions={searchOptions}
      />,
    );
    const input = screen.getByRole("combobox", { name: /Owner/ });
    fireEvent.change(input, { target: { value: "a" } });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    fireEvent.change(input, { target: { value: "ab" } });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole("option", { name: "New result" })).toBeInTheDocument();
    await act(async () => resolveFirst([{ value: "old", label: "Old result" }]));
    expect(screen.queryByRole("option", { name: "Old result" })).not.toBeInTheDocument();
  });

  it("commits the active option on the current local page", () => {
    render(
      <ComboField
        id="barangayId"
        name="barangayId"
        label="Barangay"
        options={Array.from({ length: 26 }, (_, index) => ({
          value: `barangay-${index + 1}`,
          label: `Barangay ${index + 1}`,
        }))}
      />,
    );

    const input = screen.getByRole("combobox", { name: /Barangay/ });
    fireEvent.focus(input);
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.keyDown(input, { key: "Enter" });

    expect(document.querySelector('input[name="barangayId"]')).toHaveValue("barangay-21");
  });
});
