import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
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
