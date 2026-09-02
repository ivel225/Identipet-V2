import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Nothing that renders may read the static palette.
 *
 * `theme` in `src/theme.ts` carries the LIGHT colours and is exported for the
 * couple of places that run outside React. Import it into a component and the
 * app draws light cards on a phone set to dark — silently, because every colour
 * is still a valid colour and nothing throws.
 *
 * That is exactly how the app got into the state this replaced: one
 * `StyleSheet.create` at module scope, evaluated once, against one palette. The
 * mistake is invisible in review and invisible in a light-mode simulator, which
 * is why it is checked here rather than trusted to care.
 *
 * The source is read as text on purpose. A test that imported these modules
 * would prove they can be loaded, not that they resolve their colours through
 * the hook.
 */

const RENDERING = ["src/screens", "src/components"];

function sourcesIn(dir: string): { path: string; text: string }[] {
  return readdirSync(join(__dirname, "..", dir))
    .filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"))
    .map((f) => ({
      path: `${dir}/${f}`,
      text: readFileSync(join(__dirname, "..", dir, f), "utf8"),
    }));
}

const files = [
  ...RENDERING.flatMap(sourcesIn),
  { path: "App.tsx", text: readFileSync(join(__dirname, "..", "App.tsx"), "utf8") },
];

describe("rendering code and the palette", () => {
  it("has files to check at all", () => {
    // A glob that silently matches nothing is a green suite that tests nothing.
    expect(files.length).toBeGreaterThan(5);
  });

  it.each(files.map((f) => [f.path, f.text]))(
    "%s does not import the static theme",
    (path, text) => {
      /*
      Type-only imports are fine and are excluded: `import type { Theme }` is
      how a style factory declares what it takes, and it carries no colours.
      A value import of `theme` or `palettes` is the thing being caught.
    */
      const valueImports = [
        ...text.matchAll(/^import\s+(?!type\s)\{([^}]*)\}\s+from\s+"[^"]*(?:theme|palette)"/gm),
      ];

      for (const match of valueImports) {
        const named = match[1].split(",").map((n) => n.trim().replace(/^type\s+/, ""));
        const forbidden = named.filter((n) => n === "theme" || n === "palettes");
        expect(forbidden, `${path} imports ${forbidden.join(", ")}`).toEqual([]);
      }
    },
  );

  it.each(files.map((f) => [f.path, f.text]))(
    "%s builds any StyleSheet from a theme argument, not at module scope",
    (path, text) => {
      /*
        `StyleSheet.create` is fine inside a factory that takes the theme. At
        module scope it captures whichever palette was in scope when the module
        loaded, which is the defect this whole change exists to remove.

        Detected by indentation: a top-level call starts at column zero.
      */
      const atModuleScope = /^const\s+\w+\s*=\s*StyleSheet\.create\(/m.test(text);
      expect(atModuleScope, `${path} creates a StyleSheet at module scope`).toBe(false);
    },
  );
});
