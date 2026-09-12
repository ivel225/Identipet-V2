import { defineConfig } from "vitest/config";

/**
 * Unit tests for the parts of the app that are plain TypeScript.
 *
 * There is no React Native renderer here and no device. What is tested is the
 * logic that decides whether a captured household survives a bad connection —
 * the outbox and the photo queue — because that logic is where "a dropped
 * capture is a household that was visited and then lost" is actually enforced,
 * and it was previously enforced by nothing but reading.
 *
 * The screens are not covered. Nothing in this repository can drive them, and
 * pretending otherwise with a shallow render would be worse than the honest
 * gap recorded in HANDOFF.md.
 */
export default defineConfig({
  resolve: {
    alias: {
      /*
        `expo-constants` imports `react-native`, whose source is Flow and which
        this runner cannot parse. The stub keeps `src/api.ts` importable here —
        without it the failure is a parse error in a file no test names.
      */
      "expo-constants": new URL("./tests/stubs/expo-constants.ts", import.meta.url).pathname,
    },
  },
  test: {
    environment: "node",
    globals: true,
    include: ["tests/**/*.{test,spec}.ts"],
    exclude: ["node_modules/**"],
  },
});
