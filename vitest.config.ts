import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";

// Vitest 4 removed `test.poolOptions`; the Workers test pool is now configured
// through the `cloudflareTest` Vite plugin (options previously passed under
// `test.poolOptions.workers`).
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./src/index.ts",
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
      miniflare: {
        // In-memory D1 instance bound to the `DB` binding for tests.
        d1Databases: {
          DB: "pgu-food-monitor-test",
        },
      },
    }),
  ],
  test: {
    globals: true,
    include: ["test/**/*.test.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
