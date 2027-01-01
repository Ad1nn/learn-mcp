// Empties the two test databases, shared and enterprise, and applies every migration to each.
// npm test runs this first, so each run starts from the same data and also proves the
// migrations work on an empty database.
//
// Wiping the wrong database would be a disaster, so there are two guards for each one:
// 1. It must not be the same database as any live one, in staging or production.
// 2. It must carry a marker, a schema with the name below. You add it once, on purpose, with:
//    npm run db:allow-test-wipe. A database nobody marked is never wiped.
// Both are checked for both databases before anything is dropped.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import pg from "pg";
import { databaseUrl, ENVIRONMENTS, liveFile, sameDatabase } from "./database-url.ts";
import { LIVE_OWNERS, TEST_OWNERS } from "./tenant-databases.ts";

const MARKER = "tests_may_wipe_this_database";

async function withDatabase(variable: string, work: (db: pg.Client, host: string) => Promise<void>): Promise<void> {
  const url = databaseUrl(variable);
  const db = new pg.Client({ connectionString: url.toString() });
  db.on("error", (error) => console.error("Neon connection error:", error.message));
  await db.connect();
  try {
    await work(db, url.hostname);
  } finally {
    await db.end();
  }
}

for (const environment of ENVIRONMENTS) {
  // GitHub's test jobs have no such file, and no way to reach a live database.
  const file = join(import.meta.dirname, "..", liveFile(environment));
  const addresses = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  for (const live of LIVE_OWNERS) {
    if (!addresses[live]) continue;
    process.env[live] = addresses[live];
    for (const variable of TEST_OWNERS) {
      if (sameDatabase(databaseUrl(live), databaseUrl(variable))) throw new Error(`${variable} points at the ${environment} database ${live}. Refusing to wipe it.`);
    }
  }
}
const [first, second] = TEST_OWNERS;
if (sameDatabase(databaseUrl(first!), databaseUrl(second!))) {
  throw new Error("The shared and the enterprise test database are the same one, so the tests could prove nothing.");
}

if (process.argv[2] === "--allow") {
  for (const variable of TEST_OWNERS) {
    await withDatabase(variable, async (db, host) => {
      await db.query(`CREATE SCHEMA IF NOT EXISTS ${MARKER}`);
      console.log(`Marked ${host}: npm test may now wipe it.`);
    });
  }
  process.exit(0);
}

for (const variable of TEST_OWNERS) {
  await withDatabase(variable, async (db, host) => {
    const { rows } = await db.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [MARKER]);
    if (rows.length === 0) {
      throw new Error(`${host} (${variable}) is not marked as a test database, so nothing was wiped. ` +
        "If it really is one, run npm run db:allow-test-wipe once.");
    }
  });
}

for (const variable of TEST_OWNERS) {
  await withDatabase(variable, async (db) => {
    await db.query(`
      DROP SCHEMA IF EXISTS staging CASCADE;
      DROP TABLE IF EXISTS audit_log, sales_events, policy_passages, policy_documents, order_items, orders, import_failures, imports, sales_reports, products, categories, customers, tenants, company_settings, company_playbooks, schema_migrations CASCADE`);
  });
  const migrate = spawnSync(process.execPath, [join(import.meta.dirname, "migrate.ts"), variable], { stdio: "inherit" });
  if (migrate.status !== 0) process.exit(migrate.status ?? 1);
}
