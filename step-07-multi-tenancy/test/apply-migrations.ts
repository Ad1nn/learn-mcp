import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Creates Better Auth's tables in the test D1 database before any test runs.
// Already-applied migrations are skipped, so running this for every test file is safe.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
