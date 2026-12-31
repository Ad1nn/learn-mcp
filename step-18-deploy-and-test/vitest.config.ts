import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";
import { localVariable, TENANT_DATABASES } from "./scripts/tenant-databases";

// Runs the tests inside the real Workers runtime (workerd), using our wrangler config.
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node.js) and hand them to the tests, which apply
  // them to a fresh local D1 before they run (test/apply-migrations.ts).
  const migrations = await readD1Migrations("./migrations");
  // The tests use two real Postgres databases, one shared and one dedicated, wiped and migrated
  // by scripts/reset-test-db.ts just before this runs. A mock can't catch wrong SQL.
  const file = parseEnv(readFileSync(".env", "utf8"));
  // The tests run on a Postgres on this computer. npm run test:neon runs a few of them on the
  // Neon test databases before a deploy, with the same variables, but named NEON_TEST_...
  const prefix = process.env.TEST_ON_NEON ? "NEON_" : "";
  const read = (name: string): string => {
    const variable = prefix + name;
    const value = file[variable];
    if (!value) throw new Error(`${variable} is not set in .env. See .env.example.`);
    return value;
  };
  // The Worker under test signs in as sales_connector, as it does in production. These are the
  // variables that stand in for Hyperdrive, so no test can reach a live database.
  for (const { binding, test } of TENANT_DATABASES) process.env[localVariable(binding)] = read(test.connector);
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // No calls to Cloudflare from a test: no login needed, and nothing used up.
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // For the tests' own set-up and checks. The Worker has no such binding.
            TEST_OWNER_URL: read("TEST_OWNER_URL"),
            ENTERPRISE_TEST_OWNER_URL: read("ENTERPRISE_TEST_OWNER_URL"),
            // The stand-in for the real embeddings model (src/embeddings.ts).
            EMBEDDINGS: "test",
            // Tests call the Worker at http://localhost, so that is its address here.
            BETTER_AUTH_URL: "http://localhost",
            // A fixed, throwaway value for tests only. The real secret is in .dev.vars
            // locally and in a Wrangler secret in production.
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
            CONFIRMATION_SECRET: "another-test-only-secret-for-confirmations-0123456789",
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
