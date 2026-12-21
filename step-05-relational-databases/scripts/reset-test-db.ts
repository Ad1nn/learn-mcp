// Empties the test branch and applies every migration to it. npm test runs this first, so
// each run starts from the same data and also proves the migrations work on an empty branch.
//
// Wiping the wrong branch would be a disaster, so there are two guards:
// 1. TEST_DATABASE_URL must not be the same database as DATABASE_URL.
// 2. The database must carry a marker, a schema with the name below. You add it once, on
//    purpose, with: npm run db:allow-test-wipe. A branch nobody marked is never wiped.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import pg from "pg";

const MARKER = "tests_may_wipe_this_database";

// The pooled and direct addresses are the same database, so compare them as one.
function directUrl(variable: string): URL {
  const given = process.env[variable];
  if (!given) throw new Error(`${variable} is not set. Add it to .dev.vars (never to a committed file).`);
  const url = new URL(given);
  url.hostname = url.hostname.replace("-pooler.", ".");
  url.searchParams.set("sslmode", "verify-full");
  return url;
}

const test = directUrl("TEST_DATABASE_URL");
if (process.env.DATABASE_URL) {
  const dev = directUrl("DATABASE_URL");
  if (dev.hostname === test.hostname && dev.pathname === test.pathname) {
    throw new Error("TEST_DATABASE_URL points at the same database as DATABASE_URL. Refusing to wipe it.");
  }
}

const db = new pg.Client({ connectionString: test.toString() });
db.on("error", (error) => console.error("Neon connection error:", error.message));
await db.connect();
try {
  if (process.argv[2] === "--allow") {
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${MARKER}`);
    console.log(`Marked ${test.hostname}: npm test may now wipe it.`);
    process.exit(0);
  }
  const { rows } = await db.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [MARKER]);
  if (rows.length === 0) {
    throw new Error(
      `${test.hostname} is not marked as a test branch, so it was not wiped. ` +
        "If it really is your step-05-test branch, run npm run db:allow-test-wipe once.",
    );
  }
  await db.query(`
    DROP SCHEMA IF EXISTS staging CASCADE;
    DROP TABLE IF EXISTS order_items, orders, products, categories, customers, schema_migrations CASCADE`);
} finally {
  await db.end();
}

const migrate = spawnSync(process.execPath, [join(import.meta.dirname, "migrate.ts"), "TEST_DATABASE_URL"], { stdio: "inherit" });
process.exitCode = migrate.status ?? 1;
