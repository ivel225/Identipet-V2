import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The map page's two silent failure modes.
 *
 * `MapScreen` holds an HTML document as a template literal and hands it to a
 * WebView. Nothing type-checks it, nothing lints it, and both of the mistakes
 * below produce the SAME symptom — a blank rectangle where the map should be,
 * with an error visible only in a console nobody has attached to the phone.
 *
 * Both were shipped. They are checked here because the map's own behaviour
 * cannot be: it needs a WebView, which `react-native-web` does not have, so no
 * test in this suite can render it.
 *
 * ## 1. A script tag asking for a build that does not exist
 *
 * MapLibre 6 is ESM-only. `dist/maplibre-gl.js` — the UMD bundle every example
 * on the internet loads — returns 404, and a `<script src>` that 404s is not an
 * error the page can see: `maplibregl` is simply never defined.
 *
 * ## 2. A backtick inside the template literal
 *
 * The document IS a template literal, so one backtick in a comment ends the
 * HTML early. That one at least fails loudly, but two hundred lines from the
 * character responsible, which is its own kind of expensive.
 */

const source = readFileSync(join(__dirname, "..", "src", "screens", "MapScreen.tsx"), "utf8");

function embeddedPage(): string {
  const opening = "return `";
  const start = source.indexOf(opening + "<!doctype html>");
  expect(start, "the page literal has moved or been renamed").toBeGreaterThan(-1);

  const end = source.indexOf("</html>`;", start);
  expect(end, "the page literal is not closed as expected").toBeGreaterThan(start);

  // From AFTER the opening backtick, so the literal's own delimiter is not
  // counted by the backtick rule below.
  return source.slice(start + opening.length, end);
}

describe("the map page handed to the WebView", () => {
  it("imports MapLibre as a module rather than asking for the UMD build", () => {
    const page = embeddedPage();

    expect(page).toContain("maplibre-gl.mjs");
    expect(page).toContain('<script type="module">');

    /*
      The 404 that produced a blank map. Asserted as an absence, because the
      presence of the right import does not stop somebody adding the tag back
      alongside it — which is precisely how the mistake gets made, by copying a
      working example written for version 5.
    */
    expect(page).not.toMatch(/<script\s+src=[^>]*maplibre-gl\.js/);
  });

  it("names the library's exports rather than a global", () => {
    // 6 removed the default export; `maplibregl.Map` is a v5 idiom that would
    // throw here even once the module loads.
    expect(embeddedPage()).not.toContain("maplibregl.");
  });

  it("carries no backtick, which would end the literal early", () => {
    expect(embeddedPage()).not.toContain("`" + "");
  });

  it("tells the app when the library cannot be fetched at all", () => {
    /*
      Offline, or with the CDN unreachable, the import rejects. Without this
      the screen shows the same empty frame as a working map with no
      households in view — and those two states want completely different
      responses from whoever is holding the phone.
    */
    expect(embeddedPage()).toContain('type: "failed"');
    expect(source).toContain('message.type === "failed"');
  });

  it("asks React Native for data rather than fetching with a credential of its own", () => {
    const page = embeddedPage();

    /*
      The WebView renders third-party map tiles. It is handed no token, and it
      must not acquire the habit of calling the register itself — the bounds go
      out, GeoJSON comes back, and the session stays on the native side.
    */
    expect(page).not.toContain("Authorization");
    expect(page).not.toContain("/api/");
    expect(page).toContain('type: "bounds"');
  });
});
