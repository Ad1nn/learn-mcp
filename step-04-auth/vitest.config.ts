import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using our wrangler config.
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node.js) and hand them to the tests, which apply
  // them to a fresh local D1 before they run (test/apply-migrations.ts).
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Tests call the Worker at http://localhost, so that is its address here.
            BETTER_AUTH_URL: "http://localhost",
            // A fixed, throwaway value for tests only. The real secret is in .dev.vars
            // locally and in a Wrangler secret in production.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
