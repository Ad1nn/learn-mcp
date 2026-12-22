import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using our wrangler config.
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node.js) and hand them to the tests, which apply
  // them to a fresh local D1 before they run (test/apply-migrations.ts).
  const migrations = await readD1Migrations("./migrations");
  // The tests use a real Postgres: the step-06-test branch, wiped and migrated by
  // scripts/reset-test-db.ts just before this runs. A mock can't catch wrong SQL.
  const { TEST_OWNER_URL, TEST_CONNECTOR_URL } = parseEnv(readFileSync(".env", "utf8"));
  if (!TEST_OWNER_URL || !TEST_CONNECTOR_URL) {
    throw new Error("TEST_OWNER_URL or TEST_CONNECTOR_URL is not set in .env. See .env.example.");
  }
  // The Worker under test signs in as sales_connector, as it does in production. This is the
  // variable that stands in for Hyperdrive, so no test can reach the dev branch.
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = TEST_CONNECTOR_URL;
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // For the tests' own set-up and checks. The Worker has no such binding.
            TEST_OWNER_URL,
            // Tests call the Worker at http://localhost, so that is its address here.
            BETTER_AUTH_URL: "http://localhost",
            // A fixed, throwaway value for tests only. The real secret is in .dev.vars
            // locally and in a Wrangler secret in production.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
          },
        },
      }),
    ],
    // Each tool call opens a real connection to Neon, which can be slow from far away or
    // when the branch is waking up, so allow far more than the default 5 seconds. One file at a time,
    // because tenant-isolation.test.ts briefly locks tables to plant a bug.
    test: { setupFiles: ["./test/apply-migrations.ts"], testTimeout: 90_000, fileParallelism: false },
  };
});
