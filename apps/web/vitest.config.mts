import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  resolve: {
    // The mobile workspace intentionally pins a different compatible React
    // patch release. With pnpm's required hoisted layout, Vite can otherwise
    // give the component and its test renderer different React singletons.
    dedupe: ["react", "react-dom"],
    alias: {
      react: new URL("./node_modules/react", import.meta.url).pathname,
      "react-dom": new URL("./node_modules/react-dom", import.meta.url).pathname,
      // Force the transformable ESM entry; the CJS entry is externalized and
      // resolves its peer React from a nested hoisted location.
      "@testing-library/react": new URL(
        "../../node_modules/@testing-library/react/dist/@testing-library/react.esm.js",
        import.meta.url,
      ).pathname,
      // See tests/stubs/server-only.ts for why.
      "server-only": new URL("./tests/stubs/server-only.ts", import.meta.url).pathname,
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    globals: true,
    // Unit/component tests only. Playwright owns everything under e2e/.
    include: ["src/**/*.{test,spec}.{ts,tsx}", "tests/unit/**/*.{test,spec}.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**", "e2e/**", "supabase/**"],
  },
});
