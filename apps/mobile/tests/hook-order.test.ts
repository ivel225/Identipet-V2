import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import hooks from "eslint-plugin-react-hooks";
import { describe, expect, it } from "vitest";

/**
 * Hooks must run in the same order on every render.
 *
 * A screen that returned early (a household chosen offline) before two of its
 * hooks crashed the app with "Rendered fewer hooks than expected" — on a
 * phone, with no signal, mid-registration. Nothing in this package linted
 * React's rules, so nothing said so. This does, for every file the app ships.
 */
describe("the order of React hooks", () => {
  it("is the same on every render, in every phone screen and component", async () => {
    const eslint = new ESLint({
      cwd: new URL("..", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"),
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts", "**/*.tsx"],
          languageOptions: { parser: tseslint.parser },
          plugins: { "react-hooks": hooks as unknown as ESLint.Plugin },
          rules: { "react-hooks/rules-of-hooks": "error" },
          linterOptions: { reportUnusedDisableDirectives: "off" },
        },
      ],
    });
    const results = await eslint.lintFiles(["src/**/*.{ts,tsx}", "App.tsx"]);
    const problems = results.flatMap((r) =>
      r.messages.filter((m) => m.severity === 2).map((m) => `${r.filePath}:${m.line} ${m.message}`),
    );
    expect(results.length).toBeGreaterThan(50);
    expect(problems).toEqual([]);
  }, 120_000);
});
