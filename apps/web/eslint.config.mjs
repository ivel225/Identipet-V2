import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    /*
      Scoped to TypeScript source only.

      The type-aware rules below need the parser pointed at the tsconfig, and
      that parser then refuses any file the tsconfig does not include — the
      `.mjs` build scripts, postcss.config.mjs, public/sw.js and this file
      itself all became "not found by the project service" parse errors. They
      are JavaScript that no type-aware rule applies to, so the fix is to say
      where these rules apply rather than to widen the tsconfig.
    */
    files: ["**/*.ts", "**/*.tsx"],
    /*
      Type-aware linting, for one rule that has now caught two real bugs the
      compiler could not.

      `no-floating-promises` needs type information, which is why it is not on
      by default — the parser has to be pointed at the tsconfig. That cost is
      worth paying here because an unawaited promise in this codebase has twice
      been a security or integrity defect rather than a style issue:

        * 23 audit writes became fire-and-forget when `record()` was made
          async. A request could end before the entry landed, leaving a change
          in the register with nothing explaining it.
        * `canViewExactLocation` became async and one call site kept reading
          `if (aPromise)`, which is always truthy. Every caller was then
          entitled, and field personnel could attach a household point to any
          record in the register.

      TypeScript accepts both: an ignored promise is legal, and a condition
      takes any type. Only a type-aware lint sees them.
    */
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Every promise must be awaited, returned, or explicitly discarded with
      // `void`. The escape hatch is deliberate and greppable.
      "@typescript-eslint/no-floating-promises": "error",
      // The other half of the same mistake: a promise used where a value was
      // meant — in a condition, a template string, a comparison.
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksConditionals: true, checksVoidReturn: false },
      ],
      // Conventional escape hatch: a leading underscore marks a binding that
      // is deliberately unused. Used for parameters kept in a signature for a
      // contract that is not yet wired up, where deleting them would churn
      // every call site twice.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // MapLibre's worker bundle, copied out of node_modules by
    // scripts/copy-maplibre-worker.mjs. A build artefact, not source — linting
    // it produced ~1,090 warnings from minified vendor code and drowned out
    // anything real.
    "public/maplibre/**",
    // Playwright's own output. Generated, minified, and only present after a
    // run — so linting it turns a red build into a lottery decided by whether
    // anyone ran the E2E suite recently.
    "playwright-report/**",
    "test-results/**",
  ]),
]);

export default eslintConfig;
