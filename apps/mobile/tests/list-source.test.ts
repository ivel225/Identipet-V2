import { describe, expect, it } from "vitest";
import { showSavedList } from "../src/list-source";

describe("which list Pets and Owners show", () => {
  it("shows the server's page while online", () => {
    expect(showSavedList(false, 80, 25)).toBe(false);
  });

  it("switches to the saved register when the signal drops, even with a page already open", () => {
    // The bug: an open page of 25 kept showing instead of the 80 saved records.
    expect(showSavedList(true, 80, 25)).toBe(true);
  });

  it("keeps the open page offline when nothing has been saved on this phone yet", () => {
    expect(showSavedList(true, 0, 25)).toBe(false);
  });

  it("shows the saved (empty) state offline when there is nothing at all", () => {
    expect(showSavedList(true, 0, 0)).toBe(true);
  });
});
