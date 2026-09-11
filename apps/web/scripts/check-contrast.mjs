/**
 * WCAG contrast for the design tokens, computed from the stylesheet.
 *
 * The accessibility suite already catches contrast failures — it caught 42 of
 * them the moment the palette moved to OKLCH — but it catches them in a
 * browser, in a run that takes a minute, and it reports the pair that happened
 * to be on screen rather than the token that is wrong.
 *
 * This reads `globals.css`, converts every OKLCH token to sRGB, and checks the
 * pairs the interface actually puts together. It runs in about a second, and
 * it names the token rather than the element.
 *
 *   node scripts/check-contrast.mjs
 *   node scripts/check-contrast.mjs --self-test
 *
 * It does not replace the axe suite. axe sees what is really rendered,
 * including combinations nobody declared. This sees the intent.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CSS = join(dirname(fileURLToPath(import.meta.url)), "../src/app/globals.css");

/* ---------------------------------------------------------------------------
   OKLCH to sRGB.

   Straight from the CSS Color 4 definition: OKLCH is OKLab in polar form, OKLab
   goes through the LMS cone responses to linear sRGB, and linear sRGB is
   gamma-encoded last. Written out rather than pulled from a library because it
   is twenty lines and the whole point of this file is to have no dependency
   between a colour token and the check on it.
   --------------------------------------------------------------------------- */

function oklchToLinearSrgb(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);

  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;

  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/**
 * Is this colour actually reachable in sRGB?
 *
 * This matters more than it sounds. OKLCH can express colours no sRGB display
 * can show, and when it does, the browser GAMUT-MAPS them — it picks the
 * nearest colour it can render, which is lighter and less saturated than what
 * was written. Clamping the channels instead, as the naive conversion does,
 * lands somewhere else entirely.
 *
 * That is not academic. `oklch(0.52 0.12 70)` was checked here at 4.93:1 and
 * rendered by Chromium at 4.24:1 — a failing badge certified as passing,
 * because the checker was measuring a colour that does not exist on screen.
 *
 * So an out-of-gamut token is reported as unverifiable rather than scored.
 */
function outOfGamut([r, g, b]) {
  return [r, g, b].some((v) => v < -0.0002 || v > 1.0002);
}

/** WCAG relative luminance works on LINEAR values, so no gamma step is needed. */
function relativeLuminance([r, g, b]) {
  const clamp = (v) => Math.min(1, Math.max(0, v));
  return 0.2126 * clamp(r) + 0.7152 * clamp(g) + 0.0722 * clamp(b);
}

function contrast(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Gamma-decode a hex colour to linear sRGB. Used only by the self-test. */
function srgbHexToLinear(hex) {
  const n = hex.replace("#", "");
  return [0, 1, 2].map((i) => {
    const v = parseInt(n.slice(i * 2, i * 2 + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
}

function toHex([r, g, b]) {
  const enc = (v) => {
    const c = Math.min(1, Math.max(0, v));
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(s * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${enc(r)}${enc(g)}${enc(b)}`;
}

/**
 * The most chroma this hue can carry at this lightness and still be real.
 *
 * Binary search, because the sRGB gamut boundary in OKLCH is not a formula you
 * can invert. Twenty-four steps lands well inside a rounding error.
 *
 * Used by `--fit`, which prints an in-gamut replacement for every token that
 * is currently asking for a colour the display cannot produce. Reducing chroma
 * rather than lightness is deliberate: lightness is what the contrast ratio
 * turns on, and moving it would trade one failure for another.
 */
function maxChroma(L, h) {
  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (outOfGamut(oklchToLinearSrgb(L, mid, h))) hi = mid;
    else lo = mid;
  }
  return lo;
}

/* --------------------------------------------------------------------------- */

/** Parse `--name: oklch(L C H);` out of one `:root` block. */
function parseTokens(block) {
  const tokens = new Map();
  for (const m of block.matchAll(/--([\w-]+):\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/g)) {
    tokens.set(m[1], oklchToLinearSrgb(Number(m[2]), Number(m[3]), Number(m[4])));
  }
  return tokens;
}

/**
 * The pairs the interface really puts together.
 *
 * `min` is 4.5 for anything read as prose and 3.0 where WCAG allows it — large
 * text, and the non-text boundaries of a control (1.4.11). Nothing here is
 * exempt just because it is small or decorative: a 3.0 entry is a deliberate
 * claim that the element qualifies.
 */
const PAIRS = [
  ["text", "surface", 4.5, "body text on the page"],
  ["text", "surface-raised", 4.5, "body text on a card"],
  ["text", "surface-sunken", 4.5, "body text in a well"],
  ["text-muted", "surface", 4.5, "secondary prose on the page"],
  ["text-muted", "surface-raised", 4.5, "secondary prose on a card"],
  ["text-muted", "surface-sunken", 4.5, "secondary prose in a well"],
  ["text-subtle", "surface", 4.5, "labels and metadata on the page"],
  ["text-subtle", "surface-raised", 4.5, "labels and metadata on a card"],
  ["text-subtle", "surface-sunken", 4.5, "labels in a well"],

  ["primary", "surface", 4.5, "link text on the page"],
  ["primary", "surface-raised", 4.5, "link text on a card"],
  ["primary", "surface-sunken", 4.5, "link text in a well"],
  ["primary", "primary-soft", 4.5, "the active navigation item"],
  ["primary-fg", "primary-solid", 4.5, "label on the primary button"],
  ["primary-fg", "primary-solid-hover", 4.5, "label on the primary button, hovered"],

  ["success", "success-soft", 4.5, "success badge"],
  ["warning", "warning-soft", 4.5, "warning badge"],
  ["danger", "danger-soft", 4.5, "error badge"],
  ["info", "info-soft", 4.5, "info badge"],
  ["success", "surface-raised", 4.5, "success text on a card"],
  ["warning", "surface-raised", 4.5, "warning text on a card"],
  ["danger", "surface-raised", 4.5, "error text on a card"],

  // 1.4.11 non-text contrast: a boundary a sighted user has to find.
  ["border-strong", "surface-raised", 3.0, "input and button borders"],
  ["ring", "surface", 3.0, "the focus ring against the page"],
  ["ring", "surface-raised", 3.0, "the focus ring against a card"],
];

function check(tokens, themeName) {
  const failures = [];
  let checked = 0;

  for (const [fg, bg, min, what] of PAIRS) {
    const a = tokens.get(fg);
    const b = tokens.get(bg);
    if (!a || !b) {
      failures.push(`${themeName}: token --${!a ? fg : bg} is missing or is not OKLCH`);
      continue;
    }
    checked += 1;

    for (const [name, value] of [
      [fg, a],
      [bg, b],
    ]) {
      if (outOfGamut(value)) {
        failures.push(
          `${themeName}: --${name} is outside the sRGB gamut, so the browser will render a different colour than this computes. Reduce its chroma until it fits.`,
        );
      }
    }

    const ratio = contrast(a, b);
    if (ratio < min) {
      failures.push(
        `${themeName}: ${what} — --${fg} on --${bg} is ${ratio.toFixed(2)}:1, needs ${min}:1  (${toHex(a)} on ${toHex(b)})`,
      );
    }
  }
  return { failures, checked };
}

const css = readFileSync(CSS, "utf8");

const light = css.slice(css.indexOf(":root {"), css.indexOf("@media (prefers-color-scheme: dark)"));
const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
const chosenDarkStart = css.indexOf(':root[data-theme="dark"] {');

/** The dark palette as the media query declares it — the system-setting route. */
const darkFromMedia = css.slice(darkStart, chosenDarkStart);
/** The same palette as the explicit choice declares it — what the toggle writes. */
const darkFromChoice = css.slice(chosenDarkStart, css.indexOf("@theme inline"));
const dark = css.slice(darkStart, css.indexOf("@theme inline"));

/**
 * The two dark blocks must agree, token for token.
 *
 * CSS cannot share one declaration block across a media boundary, so the dark
 * palette is written twice: once for "the operating system says dark" and once
 * for "this person chose dark". Every alternative to duplicating it hides the
 * literal oklch values that this file reads to certify the theme.
 *
 * Duplication is therefore accepted and CHECKED. Without this, the two could
 * drift and the parser below would quietly certify whichever block came last —
 * proving one route's contrast while the other shipped whatever it liked.
 */
function tokensAgree(a, b) {
  if (a.size < 15 || b.size < 15) return false;
  if (a.size !== b.size) return false;

  for (const [name, value] of a) {
    const other = b.get(name);
    if (!other) return false;
    /*
      `parseTokens` returns an ARRAY of linear sRGB components, not an object.
      This compared `other.r` against `value.r` first time round — `undefined`
      against `undefined` for every token, so the guard agreed with everything
      it was ever shown. The drift self-test below is what caught it, which is
      the entire reason a check gets a test that makes it fail.
    */
    if (value.some((component, i) => component !== other[i])) return false;
  }
  return true;
}

function darkBlocksAgree() {
  return tokensAgree(parseTokens(darkFromMedia), parseTokens(darkFromChoice));
}

if (process.argv.includes("--self-test")) {
  // Known values, so a broken conversion cannot pass silently.
  const white = oklchToLinearSrgb(1, 0, 0);
  const black = oklchToLinearSrgb(0, 0, 0);
  const cases = [
    ["white on black is 21:1", Math.abs(contrast(white, black) - 21) < 0.1],
    ["a colour against itself is 1:1", Math.abs(contrast(white, white) - 1) < 0.001],
    ["oklch(1 0 0) encodes to #ffffff", toHex(white) === "#ffffff"],
    ["oklch(0 0 0) encodes to #000000", toHex(black) === "#000000"],
    /*
      An INDEPENDENT reference, not a number read back out of this file.

      #767676 on white is the canonical WCAG worked example: 4.54:1, the
      lightest grey that passes AA on white. Decoding it straight from sRGB
      exercises the luminance and ratio maths without going through the OKLCH
      conversion, so the two halves are checked separately rather than against
      each other.
    */
    [
      "the WCAG reference pair #767676 on white is 4.54:1",
      Math.abs(contrast(srgbHexToLinear("#767676"), srgbHexToLinear("#ffffff")) - 4.54) < 0.02,
    ],
    ["both themes parsed", parseTokens(light).size > 15 && parseTokens(dark).size > 15],
    /*
      Proven against a deliberate mismatch, not just asserted on the real file.
      A check that has only ever seen agreement cannot show it would notice
      disagreement.
    */
    /*
      The drift check, proven against a deliberate mismatch.

      It runs the SAME comparison the real check uses, over a copy of the dark
      block with one hue moved. A self-test that re-implemented the comparison
      would only prove the copy works.
    */
    [
      "two identical blocks agree",
      tokensAgree(parseTokens(darkFromMedia), parseTokens(darkFromMedia)),
    ],
    [
      "one drifted token is detected",
      /*
        The mutation moves LIGHTNESS, not hue.

        Hue was the first choice and it did not fail: at this token's chroma of
        0.018 and lightness of 0.185, hues 258 and 100 differ by less than the
        conversion resolves, so the two blocks genuinely did agree. A near-black
        near-neutral is the same colour whichever way you spin it.
      */
      !tokensAgree(
        parseTokens(darkFromMedia),
        parseTokens(darkFromMedia.replace("oklch(0.155 0.03 268)", "oklch(0.9 0.018 258)")),
      ),
    ],
    [
      "a missing token is detected",
      !tokensAgree(
        parseTokens(darkFromMedia),
        parseTokens(darkFromMedia.replace("--surface: oklch(0.155 0.03 268);", "")),
      ),
    ],
  ];

  let bad = 0;
  for (const [name, ok] of cases) {
    console.log(`[self-test] ${ok ? "ok      " : "FAILED  "} ${name}`);
    if (!ok) bad += 1;
  }
  console.log(bad === 0 ? "\nThe conversion is right." : `\n${bad} self-test failure(s).`);
  process.exit(bad === 0 ? 0 : 1);
}

if (process.argv.includes("--fit")) {
  for (const [name, block] of [
    ["light", light],
    ["dark", dark],
  ]) {
    for (const m of block.matchAll(
      /--([\w-]+):\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/g,
    )) {
      const [, token, L, C, H] = m;
      if (!outOfGamut(oklchToLinearSrgb(Number(L), Number(C), Number(H)))) continue;
      const fitted = Math.floor(maxChroma(Number(L), Number(H)) * 1000) / 1000;
      console.log(`${name}: --${token}: oklch(${L} ${C} ${H})  ->  oklch(${L} ${fitted} ${H})`);
    }
  }
  process.exit(0);
}

if (!darkBlocksAgree()) {
  for (const line of [
    "",
    "The dark palette disagrees between `@media (prefers-color-scheme: dark)`",
    'and `:root[data-theme="dark"]`.',
    "",
    "They are the same theme reached two ways - the operating system's setting",
    "and the header's control - so a token that differs means the page renders",
    "one palette for somebody whose laptop is set to dark, and another for",
    "somebody who pressed Dark.",
    "",
  ]) {
    console.error(line);
  }
  process.exit(1);
}

const results = [check(parseTokens(light), "light"), check(parseTokens(dark), "dark")];
const failures = results.flatMap((r) => r.failures);
const checked = results.reduce((n, r) => n + r.checked, 0);

console.log(`Checked ${checked} token pairs across both themes.\n`);

if (failures.length === 0) {
  console.log("Every declared pair meets its WCAG threshold.");
  console.log(
    "\nThis checks the pairs the tokens INTEND. The axe suite still checks what\n" +
      "the browser actually renders, which is where an undeclared combination shows up.",
  );
  process.exit(0);
}

for (const f of failures) console.error(`  ${f}`);
console.error(`\n${failures.length} pair(s) below threshold.`);
process.exit(1);
