import { describe, expect, it } from "vitest";
import { palettes, type Palette, type Scheme } from "../src/palette";

/**
 * The mobile palette's own accessibility floor.
 *
 * The web app computes every declared token pair from its stylesheet and fails
 * the build under 4.5:1. Mobile had no equivalent — the colours were hand-typed
 * hex, in one theme, and nothing checked them. These are the same assertions,
 * against the same standard, for the half of the system that is used outdoors.
 *
 * Contrast is implemented here rather than imported because the whole point is
 * to check the values as they are actually written down. A helper shared with
 * the source it validates can be wrong in the same direction as the thing it
 * is validating.
 */

/** WCAG 2.1 relative luminance, from an sRGB hex triple. */
function luminance(hex: string): number {
  const parsed = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!parsed) throw new Error(`Not a six-digit hex colour: ${hex}`);

  const channels = [0, 2, 4].map((i) => parseInt(parsed[1].slice(i, i + 2), 16) / 255);
  const linear = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));

  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SCHEMES: Scheme[] = ["light", "dark"];

/**
 * Text that must be readable, and what it sits on.
 *
 * `textSubtle` is included deliberately: it is the colour of every micro-label
 * and every piece of metadata, and it is the one most often waved through as
 * "it's only a label". A label nobody can read is a label that is not there.
 */
const TEXT_PAIRS: [keyof Palette, keyof Palette][] = [
  ["text", "surface"],
  ["text", "surfaceRaised"],
  ["text", "surfaceSunken"],
  ["textMuted", "surface"],
  ["textMuted", "surfaceRaised"],
  ["textSubtle", "surface"],
  ["textSubtle", "surfaceRaised"],
  ["primaryFg", "primary"],
  ["bannerText:text", "successSoft"],
  ["bannerText:text", "warningSoft"],
  ["bannerText:text", "dangerSoft"],
  ["bannerText:text", "infoSoft"],
].map(([fg, bg]) => [fg.replace("bannerText:", "") as keyof Palette, bg as keyof Palette]);

describe.each(SCHEMES)("the %s palette", (scheme) => {
  const palette = palettes[scheme];

  it.each(TEXT_PAIRS)("renders %s on %s at 4.5:1 or better", (fg, bg) => {
    expect(contrast(palette[fg], palette[bg])).toBeGreaterThanOrEqual(4.5);
  });

  /*
    A control's border is often the ONLY thing identifying it as a control, so
    WCAG 1.4.11 sets a 3:1 floor on it. `border` is exempt and must stay so: it
    is a divider, and a divider drawn at 3:1 turns a quiet list into a grid.
  */
  it("draws control boundaries at 3:1 or better", () => {
    expect(contrast(palette.borderStrong, palette.surfaceRaised)).toBeGreaterThanOrEqual(3);
    expect(contrast(palette.borderStrong, palette.surface)).toBeGreaterThanOrEqual(3);
  });

  /*
    DESIGN.md: "Nothing is pure. No #fff, no #000. Every neutral carries the
    slate hue." The palette this replaced had `#ffffff` for raised surfaces
    twice over, which is what made the app read as a different product from the
    web beside it — the tint is subtle individually and obvious side by side.
  */
  it("has no pure black or white anywhere", () => {
    for (const [token, value] of Object.entries(palette)) {
      expect(value.toLowerCase(), `${token} is a pure neutral`).not.toBe("#ffffff");
      expect(value.toLowerCase(), `${token} is a pure neutral`).not.toBe("#000000");
    }
  });

  it("declares every colour as six-digit hex", () => {
    for (const [token, value] of Object.entries(palette)) {
      // React Native accepts more formats; restricting to one keeps the
      // contrast maths above honest about what it is measuring.
      expect(value, `${token}`).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("the two palettes together", () => {
  it("define exactly the same tokens", () => {
    expect(Object.keys(palettes.dark).sort()).toEqual(Object.keys(palettes.light).sort());
  });

  /*
    The assertion that would catch a "dark theme" that is really the light one
    behind a flag. Every single token has to differ: a dark palette sharing so
    much as its surface colour with the light one is not a dark palette.
  */
  it("share no value at all", () => {
    /*
      Widened to `Palette` on purpose. `as const` gives every hex a literal
      type, so TypeScript can prove this comparison false today and reports the
      unwidened form as an unintentional comparison. That proof evaporates the
      moment somebody drops `as const` — which is an ordinary-looking tidy-up —
      and this assertion is what remains when it does.
    */
    const light: Palette = palettes.light;
    const dark: Palette = palettes.dark;

    const shared = Object.keys(light).filter(
      (k) => light[k as keyof Palette] === dark[k as keyof Palette],
    );
    expect(shared).toEqual([]);
  });

  /*
    Dark is dark and light is light, checked against the thing the eye actually
    reads — the page behind everything. Stated as an assertion because the two
    objects are otherwise interchangeable, and swapping them would produce an
    app that passes every check above while showing a white screen at night.
  */
  it("are the right way round", () => {
    expect(luminance(palettes.light.surface)).toBeGreaterThan(0.5);
    expect(luminance(palettes.dark.surface)).toBeLessThan(0.1);
  });
});
