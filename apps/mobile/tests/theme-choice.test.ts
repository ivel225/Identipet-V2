import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The appearance preference.
 *
 * `resolveScheme` is the only decision in the feature; everything else is
 * storage and wiring. It is pure and exported precisely so it can be checked
 * here rather than inferred from a screenshot.
 */

const store = new Map<string, string>();

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: (k: string) => Promise.resolve(store.get(k) ?? null),
    setItem: (k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve();
    },
  },
}));

const { resolveScheme, loadThemeChoice, saveThemeChoice, isThemeChoice, THEME_CHOICE_KEY } =
  await import("../src/theme-choice");

beforeEach(() => store.clear());

describe("resolving a choice against what the phone reports", () => {
  it("honours an explicit choice whatever the phone says", () => {
    expect(resolveScheme("light", "dark")).toBe("light");
    expect(resolveScheme("dark", "light")).toBe("dark");
  });

  it("follows the phone when the choice is system", () => {
    expect(resolveScheme("system", "dark")).toBe("dark");
    expect(resolveScheme("system", "light")).toBe("light");
  });

  /*
    `useColorScheme` returns null before the setting is known — on the first
    frame, and on any platform that does not report one. Light is the answer
    then, not dark: this is used outdoors in Cagayan de Oro daylight, where a
    dark screen is the harder one to read.
  */
  it.each([null, undefined])("falls back to light when the phone reports %s", (reported) => {
    expect(resolveScheme("system", reported)).toBe("light");
  });

  it("treats an unrecognised report as light rather than throwing", () => {
    expect(resolveScheme("system", "sepia")).toBe("light");
  });
});

describe("what counts as a stored choice", () => {
  it.each(["light", "dark", "system"])("accepts %s", (value) => {
    expect(isThemeChoice(value)).toBe(true);
  });

  it.each(["Dark", "", "auto", null])("rejects %s", (value) => {
    expect(isThemeChoice(value)).toBe(false);
  });
});

describe("reading and writing the preference", () => {
  it("round-trips a choice", async () => {
    await saveThemeChoice("dark");
    expect(store.get(THEME_CHOICE_KEY)).toBe("dark");
    expect(await loadThemeChoice()).toBe("dark");
  });

  it("reports system when nothing is stored", async () => {
    expect(await loadThemeChoice()).toBe("system");
  });

  /*
    An unrecognised stored value is treated as unset, not as an error. The only
    routes there are a downgrade or a corrupted store, and refusing to render
    because a preference is unfamiliar is worse than following the phone.
  */
  it("reports system for a value it does not recognise", async () => {
    store.set(THEME_CHOICE_KEY, "midnight");
    expect(await loadThemeChoice()).toBe("system");
  });
});
